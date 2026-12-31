#!/usr/bin/env bash
# Puts the code of an earlier Lambda version back, as a new version. Run it as
# `npm run site -- <staging|prod> rollback <version>`, which sources env.sh and
# holds the deploy lock, so no deploy starts in between.
set -euo pipefail
version="$1"
fn="$REGION_NAME-$REGION_ENV"
[ "${REGION_LOCK_HELD:-}" = "$fn" ] || { echo "Run it with: npm run site -- $REGION_ENV rollback $version" >&2; exit 1; }
was="$(aws lambda get-function-configuration --function-name "$fn" --qualifier "$version" --query Description --output text)"
echo "Going back to version $version: $was"
if [ "$REGION_ENV" = prod ]; then
  [ -t 0 ] || { echo "A person must run this. Nothing was changed." >&2; exit 1; }
  read -r -p "Type $fn to confirm: " answer
  [ "$answer" = "$fn" ] || { echo "Not confirmed. Nothing was changed." >&2; exit 1; }
fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# The address is signed, so it is never printed.
curl -sSf -o "$tmp/code.zip" "$(aws lambda get-function --function-name "$fn" --qualifier "$version" --query Code.Location --output text)"
aws lambda update-function-code --function-name "$fn" --zip-file "fileb://$tmp/code.zip" --query LastUpdateStatus --output text
aws lambda wait function-updated --function-name "$fn"
# Keeps the commit and config pin, which name what is live.
new="$(aws lambda publish-version --function-name "$fn" --description "${was%% (rollback*} (rollback to $version)" --query Version --output text)"
echo "Live as version $new."
health="$(curl -s --max-time 30 "https://$REGION_DOMAIN/api/health" || true)"
echo "health: ${health:-no answer}"
case "$health" in *'"database":true'*) ;; *) echo "The site is not healthy on version $new." >&2; exit 1 ;; esac
