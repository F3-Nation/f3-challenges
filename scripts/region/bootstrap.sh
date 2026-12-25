#!/usr/bin/env bash
# Creates the private bucket a region keeps its files and Terraform state in:
#   scripts/region/bootstrap.sh <bucket>
# Versioned, encrypted, all public access blocked, in us-east-1 (CloudFront
# certificates must be there). Safe to run again. Refuses a bucket that
# belongs to another AWS account.
set -euo pipefail
if [ "$#" -ne 1 ]; then echo "usage: bootstrap.sh <bucket>" >&2; exit 2; fi
bucket="$1"
[ -n "${AWS_PROFILE:-}" ] || { echo "Set AWS_PROFILE to the region's AWS profile, such as: export AWS_PROFILE=f3muletown" >&2; exit 2; }
export AWS_REGION=us-east-1 AWS_DEFAULT_REGION=us-east-1

account="$(aws sts get-caller-identity --query Account --output text)" || {
  echo "Not signed in. Run: aws sso login --profile $AWS_PROFILE" >&2; exit 1; }

err="$(mktemp)"; trap 'rm -f "$err"' EXIT
if aws s3api head-bucket --bucket "$bucket" 2>"$err"; then
  aws s3api head-bucket --bucket "$bucket" --expected-bucket-owner "$account" 2>/dev/null || {
    echo "Bucket $bucket exists but belongs to another AWS account. Pick another name. Nothing was changed." >&2; exit 1; }
  echo "Bucket $bucket exists in account $account. Checking its settings."
elif grep -q '404\|Not Found\|NoSuchBucket' "$err"; then
  aws s3api create-bucket --bucket "$bucket" --object-ownership BucketOwnerEnforced >/dev/null
  echo "Created $bucket."
else
  echo "Cannot use bucket $bucket: it exists in another account, or you may not use it. Nothing was changed." >&2
  exit 1
fi

b() { aws s3api "$1" --bucket "$bucket" --expected-bucket-owner "$account" "${@:2}"; }
b put-public-access-block --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
b put-bucket-versioning --versioning-configuration Status=Enabled
b put-bucket-encryption --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"},"BucketKeyEnabled":true}]}'
b put-bucket-ownership-controls --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
echo "$bucket is private, versioned and encrypted. Set: export REGION_CONFIG=s3://$bucket/config"
