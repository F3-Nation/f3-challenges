#!/usr/bin/env bash
# Shows or sets which feature flags are on (docs/runbook.md, Feature flags).
#   npm run site -- staging flags
#   npm run site -- prod flags set "new-board:organizers flag-check"
#   npm run site -- prod flags set none
# Setting restarts the app, which takes about a minute and drops no requests.
set -euo pipefail
cd "$(dirname "$0")/../.."
env="${1:-}"
usage() { echo 'usage: npm run site -- staging|prod flags [set "flag flag:organizers flag:<PAX id>,<PAX id>" | set none]' >&2; exit 2; }
case "$env" in staging|prod) ;; *) usage ;; esac
# The restart at the end uses the same pulled files.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export REGION_FILES="$tmp/region"
npx --no-install tsx scripts/region/config.ts pull "$env" "$REGION_FILES" >/dev/null
. scripts/region/env.sh "$REGION_FILES" "$env"
name="/$REGION_NAME/$env/FLAGS"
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
aws ssm put-parameter --name "$name" --type String --overwrite --value "$3" --query Version --output text >/dev/null
bash scripts/lambda/restart.sh "$env"
echo "$env now: $3"
