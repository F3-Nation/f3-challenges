#!/usr/bin/env bash
# Deploys the merged origin/main to prod from a person's Mac. Owner: Conner.
# Backup: Patrick. One operator per deploy, from start to the final health line.
#   bash infra/envs/prod/deploy.sh         migration check, build, terraform apply, ship
#   bash infra/envs/prod/deploy.sh infra   terraform apply only, for changes with no new code
# Every step runs from one clean worktree pinned to the origin/main commit, so
# nothing uncommitted in this checkout reaches prod. terraform apply prints the
# plan and waits for you to type yes. Never run it with set -x: a secret would print.
set -euo pipefail
mode="${1:-full}"
case "$mode" in full|infra) ;; *) echo "usage: deploy.sh [infra]" >&2; exit 2 ;; esac
export AWS_PROFILE="${AWS_PROFILE:-f3muletown}" AWS_REGION=us-east-1

# Launcher: pin origin/main in a clean worktree and run this script from there.
if [ -z "${DEPLOY_PINNED:-}" ]; then
  cd "$(dirname "$0")/../../.."
  git fetch -q origin main
  sha="$(git rev-parse origin/main)"
  work="$(mktemp -d)"
  git worktree add --detach -q "$work/src" "$sha"
  status=0
  DEPLOY_PINNED="$sha" bash "$work/src/infra/envs/prod/deploy.sh" "$mode" || status=$?
  git worktree remove --force "$work/src" >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
fi

cd "$(dirname "$0")/../../.."
sha="$DEPLOY_PINNED"
echo "deploying $sha ($mode)"

account="$(aws sts get-caller-identity --query Account --output text)" || {
  echo "Not signed in. Run: aws sso login --profile $AWS_PROFILE" >&2; exit 1; }
[ "$account" = "141147250900" ] || { echo "Signed in to $account, not 141147250900." >&2; exit 1; }

if [ "$mode" = full ]; then
  if [ -z "${NEXT_PUBLIC_FALLBACK_FORM_URL+x}" ]; then
    echo "Set NEXT_PUBLIC_FALLBACK_FORM_URL to the fallback form's link. Export it empty only before launch." >&2
    exit 1
  fi
  [ -n "$NEXT_PUBLIC_FALLBACK_FORM_URL" ] || echo "warning: NEXT_PUBLIC_FALLBACK_FORM_URL is empty, so the error page has no form link." >&2
  npm ci --silent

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

  env -u DATABASE_URL -u DATABASE_URL_UNPOOLED npm run package:lambda
  echo "$sha" > out/commit.txt
fi

terraform -chdir=infra/envs/prod init -input=false
terraform -chdir=infra/envs/prod apply
[ "$mode" = infra ] || bash scripts/lambda/ship.sh prod

base="$(terraform -chdir=infra/envs/prod output -raw url)"
echo "url: $base"
echo "health: $(curl -s "$base/api/health")"
echo "deployed $sha to prod ($mode) at $(date -u +%Y-%m-%dT%H:%MZ)"
