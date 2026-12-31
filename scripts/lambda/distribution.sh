#!/usr/bin/env bash
# Prints the id of the CloudFront distribution that serves REGION_DOMAIN, or
# stops. The caller has sourced scripts/region/env.sh.
set -euo pipefail
dist="$(aws cloudfront list-distributions \
  --query "DistributionList.Items[?Aliases.Items && contains(Aliases.Items, '$REGION_DOMAIN')].Id | [0]" --output text)"
[ -n "$dist" ] && [ "$dist" != "None" ] || { echo "No distribution for $REGION_DOMAIN." >&2; exit 1; }
echo "$dist"
