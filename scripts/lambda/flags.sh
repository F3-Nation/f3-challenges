#!/usr/bin/env bash
# Shows or sets which feature flags are on (docs/runbook.md, Feature flags).
#   npm run flags -- staging
#   npm run flags -- prod set "new-board:organizers flag-check"
#   npm run flags -- prod set none
# Setting restarts the app, which takes about a minute and drops no requests.
set -euo pipefail
cd "$(dirname "$0")/../.."
env="${1:-}"
usage() { echo 'usage: npm run flags -- staging|prod [set "flag flag:organizers flag:<PAX id>,<PAX id>" | set none]' >&2; exit 2; }
case "$env" in staging|prod) ;; *) usage ;; esac
[ -n "${AWS_PROFILE:-}" ] || { echo "Set AWS_PROFILE to the region's AWS profile, such as: export AWS_PROFILE=f3muletown" >&2; exit 2; }
export AWS_REGION=us-east-1
name="/ironclad/$env/FLAGS"
now="$(aws ssm get-parameters --names "$name" --query 'Parameters[0].Value' --output text)"
[ "$now" != None ] || now=none
echo "$env now: $now"
[ $# -gt 1 ] || exit 0
[ "$2" = set ] && [ $# -eq 3 ] && [ -n "$3" ] || usage

if [ "$3" != none ]; then
  for word in $3; do
    [[ "$word" =~ ^[a-z0-9-]+(:[A-Za-z0-9_,-]+)?$ ]] || { echo "Not a flag: $word" >&2; exit 1; }
    grep -q "^  \"${word%%:*}\": {" app/lib/flag-rules.ts || { echo "No flag named ${word%%:*} in app/lib/flag-rules.ts." >&2; exit 1; }
  done
fi
if [ "$env" = prod ]; then
  read -rp "Set prod to: $3. Type prod to confirm: " answer
  [ "$answer" = prod ] || { echo "Nothing changed."; exit 1; }
fi
# Setting ends in a restart, which takes the deploy lock. Without this it would stop half way.
case "${REGION_CONFIG:-}" in s3://*/*) ;; *) echo "Set REGION_CONFIG to where the region files live, such as: export REGION_CONFIG=s3://<state bucket>/config. Nothing changed." >&2; exit 2 ;; esac
aws ssm put-parameter --name "$name" --type String --overwrite --value "$3" --query Version --output text >/dev/null
bash scripts/lambda/restart.sh "$env"
echo "$env now: $3"
