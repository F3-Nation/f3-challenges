#!/usr/bin/env bash
# Ships out/ to a stack that exists: static files first, then the Lambda code,
# then a published version whose description is the commit, then a CloudFront
# invalidation. Needs no Terraform state. Usage: ship.sh staging|prod
# (prod: only through infra/envs/prod/deploy.sh; staging: after build-commit.sh)
set -euo pipefail
cd "$(dirname "$0")/../.."
env="${1:-}"
case "$env" in staging|prod) ;; *) echo "usage: ship.sh staging|prod" >&2; exit 2 ;; esac
export AWS_PROFILE="${AWS_PROFILE:-f3muletown}" AWS_REGION=us-east-1
[ -f out/lambda.zip ] && [ -d out/assets ] && [ -f out/commit.txt ] || { echo "Nothing built in out/." >&2; exit 1; }
commit="$(cat out/commit.txt)"

account="$(aws sts get-caller-identity --query Account --output text)"
fn="ironclad-$env"
bucket="ironclad-assets-$env-$account"
dist="$(aws cloudfront list-distributions \
  --query "DistributionList.Items[?Comment=='Iron Clad $env (Next on Lambda)'].Id | [0]" --output text)"
[ -n "$dist" ] && [ "$dist" != "None" ] || { echo "No distribution for $env." >&2; exit 1; }

# content/ holds the published site copy. Never upload to it, and never add --delete.
aws s3 sync out/assets/_next/static "s3://$bucket/_next/static" --cache-control 'public,max-age=31536000,immutable'
aws s3 sync out/assets "s3://$bucket" --exclude '_next/*' --exclude 'content/*' --cache-control 'public,max-age=3600'
aws lambda update-function-code --function-name "$fn" --zip-file fileb://out/lambda.zip --query LastUpdateStatus --output text
aws lambda wait function-updated --function-name "$fn"
version="$(aws lambda publish-version --function-name "$fn" --description "$commit" --query Version --output text)"
aws cloudfront create-invalidation --distribution-id "$dist" --paths '/*' --query Invalidation.Id --output text
echo "shipped $commit to $env as version $version"
