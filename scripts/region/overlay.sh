#!/usr/bin/env bash
# Puts a region's pulled files over the repo's example, in this worktree:
#   npx tsx scripts/region/config.ts pull staging|prod <new dir>
#   bash scripts/region/overlay.sh <that dir>
# Works only in a clean linked worktree (git worktree add), which is thrown away
# after, so a region's files are never committed and no work is overwritten.
set -euo pipefail
[ $# -eq 1 ] && [ -d "$1" ] || { echo "usage: overlay.sh <pulled dir>" >&2; exit 2; }
from="$(cd "$1" && pwd)"
cd "$(dirname "$0")/../.."
if [ "$(git rev-parse --path-format=absolute --git-dir)" = "$(git rev-parse --path-format=absolute --git-common-dir)" ]; then
  echo "This is the main checkout. Make a worktree to throw away: git worktree add --detach <new folder> origin/main. Nothing was changed." >&2
  exit 1
fi
[ -z "$(git status --porcelain)" ] || { echo "This worktree has changes. Use a clean one. Nothing was changed." >&2; exit 1; }
for f in region.json season.json stack.tfvars.json versions.json public/favicon.ico; do
  [ -f "$from/$f" ] || { echo "$from/$f is missing. Pull the region's files into a new folder. Nothing was changed." >&2; exit 1; }
done

cp "$from/region.json" "$from/season.json" "$from/stack.tfvars.json" "$from/versions.json" region/
rm -rf public/region
cp -R "$from/public" public/region
cp "$from/public/favicon.ico" app/favicon.ico
echo "region/ and public/region/ now hold the files from $from"
