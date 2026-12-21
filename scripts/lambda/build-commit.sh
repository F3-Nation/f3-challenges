#!/usr/bin/env bash
# Builds out/lambda.zip and out/assets from the committed HEAD in a clean
# worktree, so no local .env file, uncommitted change or local database URL
# reaches a staging deploy. Writes out/commit.txt with the commit it built.
# Prod does not use this: infra/envs/prod/deploy.sh builds origin/main itself.
set -euo pipefail
cd "$(dirname "$0")/../.."
root="$PWD"
sha="$(git rev-parse HEAD)"
work="$(mktemp -d)"
trap 'git -C "$root" worktree remove --force "$work/src" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
git worktree add --detach -q "$work/src" "$sha"
(cd "$work/src" && npm ci --silent && env -u DATABASE_URL -u DATABASE_URL_UNPOOLED npm run package:lambda)
rm -rf out && mkdir -p out
cp -R "$work/src/out/lambda.zip" "$work/src/out/assets" out/
echo "$sha" > out/commit.txt
echo "built $sha"
