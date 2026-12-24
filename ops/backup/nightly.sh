#!/usr/bin/env bash
# The nightly job, run by CodeBuild in a throwaway postgres:18 container
# (infra/envs/prod/backup.tf). Proves a dump with backup.sh, saves it to S3, and
# only then tells the app. Needs SSM_PREFIX, BUCKET and APP_URL.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$(mktemp -d)"

secret() { aws ssm get-parameter --name "$SSM_PREFIX$1" --with-decryption --query Parameter.Value --output text; }
SOURCE_URL="$(secret BACKUP_DATABASE_URL)"
OPS_SECRET="$(secret OPS_SECRET)"
export SOURCE_URL

# A second, empty Postgres beside us, reachable only from this container.
export PGDATA=/tmp/restore
install -d -o postgres -g postgres "$PGDATA"
gosu postgres initdb --auth=trust >/dev/null
gosu postgres pg_ctl -w -o "-c listen_addresses='' -c unix_socket_directories=/tmp" -l /tmp/restore.log start >/dev/null
export RESTORE_URL="postgresql:///postgres?host=/tmp&user=postgres"

"$here/backup.sh" "$out"

# The CLI sends a checksum, and S3 refuses a file that does not match it.
folder="nightly/$(date -u +%Y-%m-%dT%H%M%SZ)"
for file in result.txt season.dump; do
  aws s3 cp --only-show-errors "$out/$file" "s3://$BUCKET/$folder/$file"
done
echo "Saved to $folder"

# The secret goes in on stdin, so it is not in the process list.
printf 'header = "Authorization: Bearer %s"\n' "$OPS_SECRET" |
  curl --config - --fail --silent --show-error --max-time 60 --retry 3 -X POST "$APP_URL/api/ops/heartbeat" \
    -H "Content-Type: application/json" \
    -d "{\"job\":\"backup\",\"detail\":\"$(grep '^live:' "$out/result.txt")\"}"
echo "The app knows"
