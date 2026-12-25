#!/usr/bin/env bash
# Sets what a deploy script needs to know about a region, from one folder of
# files already pulled from the bucket. Source it; it never reads S3 itself, so a
# file changed there after the pull cannot reach this deploy:
#   . scripts/region/env.sh <pulled folder> <staging|prod>
# Checks the signed-in AWS account and exports REGION_NAME, REGION_ENV,
# REGION_ACCOUNT, REGION_DOMAIN, REGION_PRODUCTION, REGION_STACK (the file, for
# Terraform's -var-file), REGION_STATE_BUCKET and AWS_REGION.
[ $# -eq 2 ] && [ -f "$1/stack.tfvars.json" ] && [ -f "$1/versions.json" ] || {
  echo "env.sh needs a folder pulled with scripts/region/config.ts, and staging or prod." >&2; exit 2; }
[ -n "${AWS_PROFILE:-}" ] || { echo "Set AWS_PROFILE to the region's AWS profile." >&2; exit 2; }
case "${REGION_CONFIG:-}" in
  s3://*/*) REGION_STATE_BUCKET="${REGION_CONFIG#s3://}"; REGION_STATE_BUCKET="${REGION_STATE_BUCKET%%/*}" ;;
  *) echo "Set REGION_CONFIG to where the region files live, such as: export REGION_CONFIG=s3://<state bucket>/config" >&2; exit 2 ;;
esac
export AWS_REGION=us-east-1

REGION_STACK="$(cd "$1" && pwd)/stack.tfvars.json"
region_value() { jq -er "$1 | tostring" "$REGION_STACK" || { echo "$REGION_STACK has no $1." >&2; exit 1; }; }
REGION_NAME="$(region_value .name)" || exit 1
REGION_ENV="$(region_value '.["env"]')" || exit 1
REGION_ACCOUNT="$(region_value .account_id)" || exit 1
REGION_DOMAIN="$(region_value .domain)" || exit 1
REGION_PRODUCTION="$(region_value .production)" || exit 1
unset -f region_value

[ "$REGION_ENV" = "$2" ] || { echo "The files in $1 are for $REGION_ENV, not $2. Nothing was changed." >&2; exit 1; }
region_signed_in="$(aws sts get-caller-identity --query Account --output text)" || {
  echo "Not signed in. Run: aws sso login --profile $AWS_PROFILE" >&2; exit 1; }
[ "$region_signed_in" = "$REGION_ACCOUNT" ] || {
  echo "Signed in to AWS account $region_signed_in, but the region's files name $REGION_ACCOUNT. Nothing was changed." >&2; exit 1; }
unset region_signed_in
export REGION_NAME REGION_ENV REGION_ACCOUNT REGION_DOMAIN REGION_PRODUCTION REGION_STACK REGION_STATE_BUCKET
