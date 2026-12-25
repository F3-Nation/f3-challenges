#!/usr/bin/env bash
# Builds the standalone Next server into out/lambda.zip, and the static files
# CloudFront serves from S3 into out/assets/.
set -euo pipefail
cd "$(dirname "$0")/../.."
# A deploy build must be made from a region's own files pulled from the bucket,
# never from the repo's example. The pin id says which versions went in.
pin_id=""
if [ "${REGION_BUILD:-}" = deploy ]; then
  pin_id="$(npx --no-install tsx scripts/region/config.ts pin region)" || {
    echo "Refusing to build for a deploy: region/ is not a pulled region." >&2; exit 1; }
fi
npm run build
rm -rf out/lambda out/assets out/lambda.zip out/config.txt
rm -f out/versions.json out/stack.tfvars.json
if [ -n "$pin_id" ]; then
  mkdir -p out
  echo "$pin_id" > out/config.txt
  cp region/versions.json region/stack.tfvars.json out/
fi
mkdir -p out/lambda out/assets/_next
cp -R .next/standalone/. out/lambda/
find out/lambda -maxdepth 1 -name '.env*' -delete
cp -R .next/static out/lambda/.next/static
cp -R public out/lambda/public
cp -R .next/static out/assets/_next/static
cp -R public/. out/assets/
# next/image needs sharp's linux-arm64 binaries, not the build machine's.
sharp_version="$(node -p 'require("./node_modules/sharp/package.json").version')"
rm -rf out/sharp && mkdir -p out/sharp
npm install --prefix out/sharp --no-save --no-package-lock --os=linux --cpu=arm64 --libc=glibc \
  "sharp@$sharp_version" --silent
rm -rf out/lambda/node_modules/@img
cp -R out/sharp/node_modules/@img out/lambda/node_modules/@img
cp scripts/lambda/run.sh out/lambda/run.sh
chmod +x out/lambda/run.sh
npx esbuild scripts/lambda/load-env.mjs --bundle --platform=node --target=node22 --format=esm \
  --banner:js="import{createRequire}from'module';const require=createRequire(import.meta.url);" \
  --outfile=out/lambda/load-env.mjs --log-level=warning
(cd out/lambda && zip -qr -y ../lambda.zip .)
echo "lambda.zip: $(du -h out/lambda.zip | cut -f1) zipped, $(du -sh out/lambda | cut -f1) unzipped"
