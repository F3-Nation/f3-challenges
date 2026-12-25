#!/usr/bin/env bash
# Deploys one site from a person's computer. One operator per deploy, from start
# to the final health line.
#   bash scripts/deploy.sh prod            the merged origin/main: migration check, build, terraform apply, ship
#   bash scripts/deploy.sh staging         the same for this checkout's committed HEAD
#   bash scripts/deploy.sh prod infra      terraform apply only, for changes with no new code
#   add --config <pin id> to use an earlier set of region files (docs/runbook.md, Rollback)
#   add --yes to skip the typed yes (an agent that has checked the gates)
# Every step runs from one clean worktree pinned to the commit, so nothing
# uncommitted reaches a site. The region's files are pulled once, and the account
# check, Terraform, the build and the recorded pin all use that one folder. The
# state object is copied first, the plan is saved, and the deploy stops if the
# plan deletes or replaces anything. Then it asks you to type yes (or takes --yes)
# and applies that saved plan, so what you read is what runs. All of it holds the
# site's lock, from before the pull until the health check passes.
# Never run it with set -x: a secret would print.
set -euo pipefail
usage() { echo "usage: deploy.sh staging|prod [infra] [--config <pin id>] [--yes]" >&2; exit 2; }
args=("$@")
env="${1:-}"
case "$env" in staging|prod) shift ;; *) usage ;; esac
mode=full
yes=0
pin=""
while [ $# -gt 0 ]; do
  case "$1" in
    full|infra) mode="$1" ;;
    --yes) yes=1 ;;
    --config) pin="${2:-}"; [[ "$pin" =~ ^[0-9a-f]{12}$ ]] || usage; shift ;;
    *) usage ;;
  esac
  shift
done
[ -n "${AWS_PROFILE:-}" ] || { echo "Set AWS_PROFILE to the region's AWS profile." >&2; exit 2; }
case "${REGION_CONFIG:-}" in s3://*/*) ;; *) echo "Set REGION_CONFIG to where the region files live, such as: export REGION_CONFIG=s3://<state bucket>/config" >&2; exit 2 ;; esac
export AWS_REGION=us-east-1

# Launcher: pin the commit in a clean worktree and run this script from there, under the lock.
if [ -z "${DEPLOY_PINNED:-}" ]; then
  cd "$(dirname "$0")/.."
  if [ "$env" = prod ]; then
    git fetch -q origin main
    sha="$(git rev-parse origin/main)"
  else
    sha="$(git rev-parse HEAD)"
  fi
  # Only the lock's name comes from here. The pulled files must name the same one.
  name="$(aws s3 cp "${REGION_CONFIG%/}/$env/stack.tfvars.json" - | jq -er .name)" || {
    echo "Could not read ${REGION_CONFIG%/}/$env/stack.tfvars.json. Signed in? aws sso login --profile $AWS_PROFILE" >&2; exit 1; }
  work="$(mktemp -d)"
  git worktree add --detach -q "$work/src" "$sha"
  status=0
  DEPLOY_PINNED="$sha" bash "$work/src/scripts/region/lock.sh" "$name" "$env" \
    bash "$work/src/scripts/deploy.sh" "${args[@]}" || status=$?
  git worktree remove --force "$work/src" >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
fi

cd "$(dirname "$0")/.."
sha="$DEPLOY_PINNED"
echo "deploying $sha to $env ($mode)"
npm ci --silent

files="$(dirname "$PWD")/region"
npx --no-install tsx scripts/region/config.ts pull "$env" "$files" ${pin:+--pin "$pin"}
. scripts/region/env.sh "$files" "$env"
stack="$REGION_NAME-$env"
[ "${REGION_LOCK_HELD:-}" = "$stack" ] || {
  echo "This deploy holds the lock ${REGION_LOCK_HELD:-(none)}, but the region's files name $stack. Start again, without DEPLOY_PINNED set." >&2; exit 1; }

if [ "$mode" = full ]; then
  # The region's files, over the example in this throwaway worktree.
  bash scripts/region/overlay.sh "$files"

  if [ "$REGION_PRODUCTION" = true ]; then
    url="$(aws ssm get-parameter --name "/$REGION_NAME/$env/DATABASE_URL_UNPOOLED" --with-decryption --query Parameter.Value --output text)"
    status=0
    DATABASE_URL_UNPOOLED="$url" npx --no-install tsx scripts/pending-migrations.ts || status=$?
    unset url
    if [ "$status" -eq 1 ]; then
      echo "$stack has pending migrations. A person applies them first (docs/runbook.md, Migrations), then deploys again." >&2
      exit 1
    elif [ "$status" -ne 0 ]; then
      echo "Could not check the migrations on $stack. Not deploying." >&2
      exit 1
    fi
  fi

  env -u DATABASE_URL -u DATABASE_URL_UNPOOLED REGION_BUILD=deploy npm run package:lambda
  echo "$sha" > out/commit.txt
fi

state_key="$stack/terraform.tfstate"
tf=(terraform -chdir=infra/stack)
"${tf[@]}" init -input=false -backend-config="bucket=$REGION_STATE_BUCKET" \
  -backend-config="key=$state_key" -backend-config="region=$AWS_REGION"

# Keep a copy of the state object, so a bad apply can be put back. The time is in
# its name, so a second run at the same commit keeps the first copy. A new site
# has no state yet.
if [ "$(aws s3api list-objects-v2 --bucket "$REGION_STATE_BUCKET" --prefix "$state_key" --query "length(Contents[?Key=='$state_key'] || \`[]\`)" --output text)" = 0 ]; then
  echo "no state yet at s3://$REGION_STATE_BUCKET/$state_key: this makes a new site"
else
  copy="$state_key.before-$(date -u +%Y%m%dT%H%M%SZ)-$sha"
  aws s3api copy-object --bucket "$REGION_STATE_BUCKET" --key "$copy" \
    --copy-source "$REGION_STATE_BUCKET/$state_key" --output text --query CopyObjectResult.ETag >/dev/null
  echo "state copied to s3://$REGION_STATE_BUCKET/$copy"
fi

# Save the plan. A replace contains a delete, so one test covers both.
mkdir -p out
plan="$PWD/out/$env.tfplan"
rm -f "$plan"
"${tf[@]}" plan -input=false -var-file="$REGION_STACK" -out="$plan"
if ! "${tf[@]}" show -json "$plan" | jq -e '[.resource_changes[]? | select(.change.actions | index("delete"))] | length == 0' >/dev/null; then
  echo "The plan deletes or replaces something in AWS. Not applying. Read the plan above, then ask the site's owner." >&2
  exit 1
fi
if [ "$yes" -ne 1 ]; then
  [ -r /dev/tty ] || { echo "No terminal to ask on. Run it from a terminal, or pass --yes." >&2; exit 1; }
  read -r -p "Apply this saved plan to $stack? Type yes: " answer </dev/tty
  [ "$answer" = yes ] || { echo "Not applied." >&2; exit 1; }
fi
"${tf[@]}" apply -input=false "$plan"
[ "$mode" = infra ] || bash scripts/lambda/ship.sh "$env"

base="https://$REGION_DOMAIN"
echo "url: $base"
# A cold start takes a few seconds. The lock is held until the site answers from its database.
for try in 1 2 3 4 5 6; do
  health="$(curl -s --max-time 30 "$base/api/health" || true)"
  if jq -e '.database == true' >/dev/null 2>&1 <<<"$health"; then break; fi
  [ "$try" -lt 6 ] || { echo "The site is not healthy after the deploy: ${health:-no answer}. Roll back: docs/runbook.md, Rollback." >&2; exit 1; }
  sleep 10
done
echo "health: $health"
echo "deployed $sha to $env ($mode) at $(date -u +%Y-%m-%dT%H:%MZ)"
