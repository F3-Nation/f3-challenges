#!/usr/bin/env bash
# Builds HEAD with the staging region files, applies staging, ships. For whoever
# holds the staging Terraform state, which is a local file in this folder. For a
# change with no Terraform, build-commit.sh and ship.sh are enough.
set -euo pipefail
cd "$(dirname "$0")/../../.."
[ "${REGION_LOCK_HELD:-}" = ironclad-staging ] || exec bash scripts/region/lock.sh ironclad staging bash infra/envs/staging/deploy.sh
export AWS_REGION=us-east-1
bash scripts/lambda/build-commit.sh staging
tf=(terraform -chdir=infra/envs/staging)
"${tf[@]}" init -input=false >/dev/null
plan="$PWD/out/staging.tfplan"
"${tf[@]}" plan -input=false -out="$plan"
if ! "${tf[@]}" show -json "$plan" | jq -e '[.resource_changes[]? | select(.change.actions | index("delete"))] | length == 0' >/dev/null; then
  echo "The plan deletes or replaces something in AWS. Not applying." >&2
  exit 1
fi
"${tf[@]}" apply -input=false "$plan"
bash scripts/lambda/ship.sh staging
