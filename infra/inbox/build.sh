#!/usr/bin/env bash
# Stages the Lambda package into build/package (what lambda.tf zips): the
# handler, the vendored signer, server and store from lambda/shared, and the
# gems from lambda/Gemfile installed in a linux/arm64 Lambda build container
# so the package matches the runtime. Re-runnable: it rebuilds the directory
# from scratch every time. Needs Docker and network for the gems; no AWS access.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out="$here/build/package"
# The SAM ruby3.4 arm64 build image (tag latest-arm64), pinned by digest so
# a rebuild of the same commit installs the gems in the same image.
image="${CF_LAMBDA_BUILD_IMAGE:-public.ecr.aws/sam/build-ruby3.4@sha256:6d7c6222fadf4cd6e77c98b6b89e73243c4418a1e2bdb62417e2e360b3500601}"

[ -f "$here/lambda/Gemfile.lock" ] || { echo "build.sh: refusing: lambda/Gemfile.lock is missing; run bundle lock --add-platform aarch64-linux in lambda/" >&2; exit 1; }

rm -rf "$out"
mkdir -p "$out/shared"
cp "$here"/lambda/*.rb "$out/"
cp "$here"/lambda/shared/*.rb "$out/shared/"

if [ "${CF_SKIP_GEMS:-0}" = "1" ]; then
  echo "CF_SKIP_GEMS=1: gems not installed (the package will not run)"
else
  cp "$here/lambda/Gemfile" "$here/lambda/Gemfile.lock" "$out/"
  docker run --rm --platform linux/arm64 -v "$out:/var/task" -w /var/task "$image" \
    bash -c 'bundle config set --local path vendor/bundle && bundle config set --local deployment true && bundle config set --local without development:test && bundle install --quiet && rm -rf vendor/bundle/ruby/*/cache .bundle'
  # The runtime resolves gems from vendor/bundle without Bundler.
  rm -f "$out/Gemfile" "$out/Gemfile.lock"
fi

echo "staged $(find "$out" -type f | wc -l | tr -d ' ') files in $out"
