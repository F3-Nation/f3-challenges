#!/usr/bin/env bash
# Ships out/ to a stack that exists: static files first, then the Lambda code,
# then a published version whose description is the commit and the config pin,
# then a CloudFront invalidation. The pin names the exact region files, saved
# under config/<env>/pins/ for a later deploy.sh --config. Needs no Terraform
# state. Usage: ship.sh staging|prod
# (prod: only through scripts/deploy.sh; staging: that, or after build-commit.sh)
set -euo pipefail
cd "$(dirname "$0")/../.."
env="${1:-}"
case "$env" in staging|prod) ;; *) echo "usage: ship.sh staging|prod" >&2; exit 2 ;; esac
for f in lambda.zip assets commit.txt config.txt versions.json stack.tfvars.json; do
  [ -e "out/$f" ] || { echo "out/$f is missing. Build first: scripts/lambda/build-commit.sh $env" >&2; exit 1; }
done
# out/ holds the pulled files this build was made from.
. scripts/region/env.sh out "$env"
fn="$REGION_NAME-$env"
[ "${REGION_LOCK_HELD:-}" = "$fn" ] || exec bash scripts/region/lock.sh "$REGION_NAME" "$env" bash scripts/lambda/ship.sh "$env"
commit="$(cat out/commit.txt)"
pin="$(cat out/config.txt)"

bucket="$REGION_NAME-assets-$env-$REGION_ACCOUNT"
dist="$(aws cloudfront list-distributions \
  --query "DistributionList.Items[?Aliases.Items && contains(Aliases.Items, '$REGION_DOMAIN')].Id | [0]" --output text)"
[ -n "$dist" ] && [ "$dist" != "None" ] || { echo "No distribution for $REGION_DOMAIN." >&2; exit 1; }

# The pin goes up before the code, so a version never names one that is not there.
config="${REGION_CONFIG#s3://}"
config="${config%/}"
aws s3api put-object --bucket "${config%%/*}" --key "${config#*/}/$env/pins/$pin.json" --body out/versions.json \
  --content-type application/json --query ETag --output text >/dev/null

# content/ holds the published site copy. Never upload to it, and never add --delete.
aws s3 sync out/assets/_next/static "s3://$bucket/_next/static" --cache-control 'public,max-age=31536000,immutable'
aws s3 sync out/assets "s3://$bucket" --exclude '_next/*' --exclude 'content/*' --cache-control 'public,max-age=3600'
aws lambda update-function-code --function-name "$fn" --zip-file fileb://out/lambda.zip --query LastUpdateStatus --output text
aws lambda wait function-updated --function-name "$fn"
version="$(aws lambda publish-version --function-name "$fn" --description "$commit config:$pin" --query Version --output text)"
aws cloudfront create-invalidation --distribution-id "$dist" --paths '/*' --query Invalidation.Id --output text
echo "shipped $commit with config $pin to $env as version $version"
