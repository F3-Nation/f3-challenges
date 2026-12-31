#!/usr/bin/env bash
# This repo is for any region. Fail if the tree holds more than the made-up
# example, or stops being MIT. It checks structure only: whether words and
# pictures suit any region is for the PR's reviewer (AGENTS.md).
set -euo pipefail
bad=0
fail() { echo "$1"; bad=1; }

for f in region/region.json region/season.json; do
  jq -e '.example == true' "$f" >/dev/null 2>&1 || fail "$f is not the example: it needs \"example\": true. A region's own files live in its bucket."
done
jq -e '.account_id == "000000000000"' region/stack.tfvars.json >/dev/null 2>&1 ||
  fail "region/stack.tfvars.json is not the example: its account_id must be 000000000000."

media="$(git -c core.quotePath=false ls-files | grep -iE '\.(png|jpe?g|gif|webp|avif|heic|svg|ico|mp4|webm|mov|woff2?|ttf|otf|pdf)$' |
  grep -vE '^(public/region/|app/fonts/|app/favicon\.ico$)' || true)"
[ -z "$media" ] || fail "Pictures, video and fonts go in public/region/ or app/fonts/:
$media"

[ "$(head -n 1 LICENSE 2>/dev/null)" = "MIT License" ] || fail "LICENSE is not the MIT License."
jq -e '.license == "MIT"' package.json >/dev/null 2>&1 || fail 'package.json must say "license": "MIT".'
exit "$bad"
