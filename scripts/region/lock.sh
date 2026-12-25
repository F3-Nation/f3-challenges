#!/usr/bin/env bash
# The one lock helper: scripts/region/lock.sh <name> <env> <command...>
# Takes locks/<name>-<env> in the state bucket, runs the command, then releases
# it, also after a failure or Ctrl-C. A lock held by someone else stops it with
# who holds it and the command that removes it. There is no expiry: a person
# decides a lock is stale. A command started inside sees REGION_LOCK_HELD and
# does not take the lock again.
set -uo pipefail
if [ "$#" -lt 3 ]; then echo "usage: lock.sh <name> <env> <command...>" >&2; exit 2; fi
name="$1"; env="$2"; shift 2
held="$name-$env"
if [ "${REGION_LOCK_HELD:-}" = "$held" ]; then exec "$@"; fi

[ -n "${AWS_PROFILE:-}" ] || { echo "Set AWS_PROFILE to the region's AWS profile, such as: export AWS_PROFILE=f3muletown" >&2; exit 2; }
case "${REGION_CONFIG:-}" in
  s3://*/*) bucket="${REGION_CONFIG#s3://}"; bucket="${bucket%%/*}" ;;
  *) echo "Set REGION_CONFIG to where the region files live, such as: export REGION_CONFIG=s3://<state bucket>/config" >&2; exit 2 ;;
esac
export AWS_REGION=us-east-1 AWS_DEFAULT_REGION=us-east-1
key="locks/$held"
tmp="$(mktemp -d)"
version=""

who="$(aws sts get-caller-identity --query Arn --output text 2>/dev/null)" || {
  echo "Not signed in to AWS. Run: aws sso login --profile $AWS_PROFILE" >&2; rm -rf "$tmp"; exit 1; }
commit="$(git -C "$(dirname "$0")" rev-parse HEAD 2>/dev/null || echo unknown)"
printf 'who: %s\nwhen: %s\ncommit: %s\n' "$who" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$commit" > "$tmp/lock"

# shellcheck disable=SC2329  # runs from the EXIT trap
release() {
  if [ -n "$version" ]; then
    aws s3api delete-object --bucket "$bucket" --key "$key" --version-id "$version" >/dev/null 2>&1 || {
      echo "Could not release the lock. Remove it by hand:" >&2
      echo "  aws s3api delete-object --bucket $bucket --key $key --version-id $version" >&2; }
  fi
  rm -rf "$tmp"
}
trap release EXIT
trap 'exit 130' INT TERM

if ! version="$(aws s3api put-object --bucket "$bucket" --key "$key" --body "$tmp/lock" --if-none-match '*' --query VersionId --output text 2>"$tmp/err")"; then
  version=""
  if grep -qE 'PreconditionFailed|ConditionalRequestConflict|412' "$tmp/err"; then
    echo "$held is locked. Nothing was run. The lock says:" >&2
    if aws s3api get-object --bucket "$bucket" --key "$key" "$tmp/held" >/dev/null 2>&1; then sed 's/^/  /' "$tmp/held" >&2; fi
    other="$(aws s3api head-object --bucket "$bucket" --key "$key" --query VersionId --output text 2>/dev/null || echo "<version>")"
    echo "If that work is over, remove the lock:" >&2
    echo "  aws s3api delete-object --bucket $bucket --key $key --version-id $other" >&2
    exit 1
  fi
  echo "Could not take the lock:" >&2; sed 's/^/  /' "$tmp/err" >&2
  exit 1
fi

REGION_LOCK_HELD="$held" "$@"
status=$?
exit "$status"
