#!/usr/bin/env bash
# Starts fresh Lambda instances so they read SSM again, after a person changes
# a parameter. Adds RESTARTED_AT to the function's environment (which holds no
# secrets); the next terraform apply removes it, one more harmless restart.
# Usage: restart.sh staging|prod
set -euo pipefail
env="${1:-}"
case "$env" in staging|prod) ;; *) echo "usage: restart.sh staging|prod" >&2; exit 2 ;; esac
export AWS_REGION=us-east-1
# Never during a deploy: this takes the same lock, unless the caller holds it.
[ "${REGION_LOCK_HELD:-}" = "ironclad-$env" ] || exec bash "$(dirname "$0")/../region/lock.sh" ironclad "$env" bash "$0" "$env"
fn="ironclad-$env"
vars="$(aws lambda get-function-configuration --function-name "$fn" --query Environment.Variables --output json)"
aws lambda update-function-configuration --function-name "$fn" \
  --environment "$(jq -c --arg t "$(date +%s)" '{Variables: (. + {RESTARTED_AT: $t})}' <<<"$vars")" \
  --query LastUpdateStatus --output text
aws lambda wait function-updated --function-name "$fn"
echo "restarted $fn"
