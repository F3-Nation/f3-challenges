#!/usr/bin/env bash
# Deploys the merged origin/main to prod from a person's Mac. Owner: Conner.
# Backup: Patrick. One operator per deploy, from start to the final health line.
#   bash infra/envs/prod/deploy.sh         migration check, build, terraform apply, ship
#   bash infra/envs/prod/deploy.sh infra   terraform apply only, for changes with no new code
#   add --config <pin id> to build an earlier set of region files (docs/runbook.md, Rollback)
#   add --yes to skip the typed yes (an agent that has checked the gates)
# Every step runs from one clean worktree pinned to the origin/main commit, so
# nothing uncommitted in this checkout reaches prod. The state object is copied
# first, the plan is saved, and the deploy stops if the plan deletes or replaces
# anything. Then it asks you to type yes (or takes --yes) and applies that saved
# plan, so what you read is what runs. All of it holds the prod lock, from before
# the region files are pulled until the health check passes. Never run it with set -x: a secret would print.
set -euo pipefail
mode=full
yes=0
pin=""
usage() { echo "usage: deploy.sh [infra] [--config <pin id>] [--yes]" >&2; exit 2; }
args=("$@")
while [ $# -gt 0 ]; do
  case "$1" in
    full|infra) mode="$1" ;;
    --yes) yes=1 ;;
    --config) pin="${2:-}"; [[ "$pin" =~ ^[0-9a-f]{12}$ ]] || usage; shift ;;
    *) usage ;;
  esac
  shift
done
[ "$mode" = full ] || [ -z "$pin" ] || { echo "infra builds nothing, so --config has no effect with it." >&2; usage; }
[ -n "${AWS_PROFILE:-}" ] || { echo "Set AWS_PROFILE to the region's AWS profile, such as: export AWS_PROFILE=f3muletown" >&2; exit 2; }
export AWS_REGION=us-east-1

# Launcher: pin origin/main in a clean worktree and run this script from there, under the lock.
if [ -z "${DEPLOY_PINNED:-}" ]; then
  cd "$(dirname "$0")/../../.."
  git fetch -q origin main
  sha="$(git rev-parse origin/main)"
  work="$(mktemp -d)"
  git worktree add --detach -q "$work/src" "$sha"
  status=0
  DEPLOY_PINNED="$sha" bash "$work/src/scripts/region/lock.sh" ironclad prod \
    bash "$work/src/infra/envs/prod/deploy.sh" ${args[@]+"${args[@]}"} || status=$?
  git worktree remove --force "$work/src" >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
fi

cd "$(dirname "$0")/../../.."
[ "${REGION_LOCK_HELD:-}" = ironclad-prod ] || { echo "The prod lock is not held. Run deploy.sh without DEPLOY_PINNED set." >&2; exit 1; }
sha="$DEPLOY_PINNED"
echo "deploying $sha ($mode)"

account="$(aws sts get-caller-identity --query Account --output text)" || {
  echo "Not signed in. Run: aws sso login --profile $AWS_PROFILE" >&2; exit 1; }
[ "$account" = "141147250900" ] || { echo "Signed in to $account, not 141147250900." >&2; exit 1; }

if [ "$mode" = full ]; then
  npm ci --silent

  # The region's files, over the example in this throwaway worktree.
  files="$(dirname "$PWD")/region"
  npx --no-install tsx scripts/region/config.ts pull prod "$files" ${pin:+--pin "$pin"}
  bash scripts/region/overlay.sh "$files"

  url="$(aws ssm get-parameter --name /ironclad/prod/DATABASE_URL_UNPOOLED --with-decryption --query Parameter.Value --output text)"
  status=0
  DATABASE_URL_UNPOOLED="$url" npx --no-install tsx scripts/pending-migrations.ts || status=$?
  unset url
  if [ "$status" -eq 1 ]; then
    echo "Prod has pending migrations. A person applies them first (docs/runbook.md, Migrations), then deploys again." >&2
    exit 1
  elif [ "$status" -ne 0 ]; then
    echo "Could not check prod migrations. Not deploying." >&2
    exit 1
  fi

  env -u DATABASE_URL -u DATABASE_URL_UNPOOLED REGION_BUILD=deploy npm run package:lambda
  echo "$sha" > out/commit.txt
fi

tf=(terraform -chdir=infra/envs/prod)
"${tf[@]}" init -input=false

# Keep a copy of the state object, so a bad apply can be put back.
state_bucket="$(sed -n 's/^[[:space:]]*bucket[[:space:]]*=[[:space:]]*"\(.*\)".*/\1/p' infra/envs/prod/backend.tf)"
state_key="$(sed -n 's/^[[:space:]]*key[[:space:]]*=[[:space:]]*"\(.*\)".*/\1/p' infra/envs/prod/backend.tf)"
[ -n "$state_bucket" ] && [ -n "$state_key" ] || { echo "Could not read the state bucket and key from backend.tf." >&2; exit 1; }
aws s3api copy-object --bucket "$state_bucket" --key "$state_key.before-$sha" \
  --copy-source "$state_bucket/$state_key" --output text --query CopyObjectResult.ETag >/dev/null
echo "state copied to s3://$state_bucket/$state_key.before-$sha"

# Save the plan. A replace contains a delete, so one test covers both.
mkdir -p out
plan="$PWD/out/prod.tfplan"
rm -f "$plan"
"${tf[@]}" plan -input=false -out="$plan"
if ! "${tf[@]}" show -json "$plan" | jq -e '[.resource_changes[]? | select(.change.actions | index("delete"))] | length == 0' >/dev/null; then
  echo "The plan deletes or replaces something in AWS. Not applying. Read the plan above, then ask Patrick." >&2
  exit 1
fi
if [ "$yes" -ne 1 ]; then
  [ -r /dev/tty ] || { echo "No terminal to ask on. Run it from a terminal, or pass --yes." >&2; exit 1; }
  read -r -p "Apply this saved plan to prod? Type yes: " answer </dev/tty
  [ "$answer" = yes ] || { echo "Not applied." >&2; exit 1; }
fi
"${tf[@]}" apply -input=false "$plan"
[ "$mode" = infra ] || bash scripts/lambda/ship.sh prod

base="$(terraform -chdir=infra/envs/prod output -raw url)"
echo "url: $base"
# A cold start takes a few seconds. The lock is held until the site answers from its database.
for try in 1 2 3 4 5 6; do
  health="$(curl -s --max-time 30 "$base/api/health" || true)"
  if jq -e '.database == true' >/dev/null 2>&1 <<<"$health"; then break; fi
  [ "$try" -lt 6 ] || { echo "The site is not healthy after the deploy: ${health:-no answer}. Roll back: docs/runbook.md, Rollback." >&2; exit 1; }
  sleep 10
done
echo "health: $health"
echo "deployed $sha to prod ($mode) at $(date -u +%Y-%m-%dT%H:%MZ)"
