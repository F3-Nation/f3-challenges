#!/usr/bin/env bash
# Builds out/ from the committed HEAD and an environment's region files, in a
# clean worktree, so no local .env file, uncommitted change or local database URL
# reaches a deploy. Usage: build-commit.sh staging|prod
# For staging code with no Terraform. Build and ship are one command under the
# lock, so no file changes in between:
#   bash scripts/region/lock.sh <name> staging \
#     bash -c 'bash scripts/lambda/build-commit.sh staging && bash scripts/lambda/ship.sh staging'
# scripts/deploy.sh does not use this: it builds its own pinned commit.
set -euo pipefail
env="${1:-}"
case "$env" in staging|prod) ;; *) echo "usage: build-commit.sh staging|prod" >&2; exit 2 ;; esac
cd "$(dirname "$0")/../.."
root="$PWD"
sha="$(git rev-parse HEAD)"
work="$(mktemp -d)"
trap 'git -C "$root" worktree remove --force "$work/src" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
git worktree add --detach -q "$work/src" "$sha"
(
  cd "$work/src"
  npm ci --silent
  npx --no-install tsx scripts/region/config.ts pull "$env" "$work/region"
  bash scripts/region/overlay.sh "$work/region"
  env -u DATABASE_URL -u DATABASE_URL_UNPOOLED REGION_BUILD=deploy npm run package:lambda
)
rm -rf out && mkdir -p out
(cd "$work/src/out" && cp -R lambda.zip assets config.txt versions.json stack.tfvars.json "$root/out/")
echo "$sha" > out/commit.txt
echo "built $sha with config $(cat out/config.txt)"
