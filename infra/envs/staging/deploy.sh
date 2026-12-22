#!/usr/bin/env bash
# Builds the Lambda zip, applies staging, syncs static files, invalidates.
set -euo pipefail
cd "$(dirname "$0")/../../.."
export AWS_PROFILE=f3muletown AWS_REGION=us-east-1
npm run package:lambda
terraform -chdir=infra/envs/staging init -input=false >/dev/null
terraform -chdir=infra/envs/staging apply -input=false -auto-approve
bucket="$(terraform -chdir=infra/envs/staging output -raw assets_bucket)"
dist="$(terraform -chdir=infra/envs/staging output -raw distribution_id)"
# content/ holds the published site copy. Never upload to it, and never add --delete.
aws s3 sync out/assets/_next/static "s3://$bucket/_next/static" --cache-control 'public,max-age=31536000,immutable'
aws s3 sync out/assets "s3://$bucket" --exclude '_next/*' --exclude 'content/*' --cache-control 'public,max-age=3600'
aws cloudfront create-invalidation --distribution-id "$dist" --paths '/*' --query Invalidation.Id --output text
