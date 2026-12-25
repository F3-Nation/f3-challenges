#!/usr/bin/env bash
# Starts fresh Lambda instances so they read SSM again, after a person changes
# a parameter. Adds RESTARTED_AT to the function's environment (which holds no
# secrets); the next terraform apply removes it, one more harmless restart.
# Usage: restart.sh staging|prod
set -euo pipefail
cd "$(dirname "$0")/../.."
env="${1:-}"
case "$env" in staging|prod) ;; *) echo "usage: restart.sh staging|prod" >&2; exit 2 ;; esac
# Pull the region's files first, unless the caller already has (REGION_FILES).
if [ -z "${REGION_FILES:-}" ]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  export REGION_FILES="$tmp/region"
  npx --no-install tsx scripts/region/config.ts pull "$env" "$REGION_FILES" >/dev/null
fi
. scripts/region/env.sh "$REGION_FILES" "$env"
fn="$REGION_NAME-$env"
# Never during a deploy: this takes the same lock, unless the caller holds it.
if [ "${REGION_LOCK_HELD:-}" != "$fn" ]; then
  bash scripts/region/lock.sh "$REGION_NAME" "$env" bash scripts/lambda/restart.sh "$env"
  exit
fi
vars="$(aws lambda get-function-configuration --function-name "$fn" --query Environment.Variables --output json)"
aws lambda update-function-configuration --function-name "$fn" \
  --environment "$(jq -c --arg t "$(date +%s)" '{Variables: (. + {RESTARTED_AT: $t})}' <<<"$vars")" \
  --query LastUpdateStatus --output text
aws lambda wait function-updated --function-name "$fn"
echo "restarted $fn"
