#!/usr/bin/env bash
# Dump the live database into FOLDER, then prove the dump with check-dump.sh.
# Needs SOURCE_URL (read-only role) and RESTORE_URL (empty database).
set -euo pipefail
export here dir
here="$(cd "$(dirname "$0")" && pwd)"
dir="${1:?usage: backup.sh FOLDER}"
mkdir -p "$dir"

# The dump, the totals and the row counts all read one snapshot, so they agree
# even while PAX are logging. The cutoff is for comparing with the live
# database later: five minutes back, so no open transaction can add an older row.
psql "$SOURCE_URL" -XAtq -v ON_ERROR_STOP=1 >"$dir/result.txt" <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT pg_export_snapshot() AS snapshot, now() - interval '5 minutes' AS cutoff \gset
\setenv snapshot :snapshot
\getenv here here
\! pg_dump "$SOURCE_URL" --snapshot="$snapshot" --format=custom --no-owner --no-privileges --exclude-table-data=session --exclude-table-data=verification --exclude-table-data=rate_limit --file="$dir/season.dump" || rm -f "$dir/season.dump"
\echo cutoff: :cutoff
\echo -n 'live: '
\i :here/totals.sql
\i :here/counts.sql
COMMIT;
SQL
cat "$dir/result.txt"

"$here/check-dump.sh" "$dir"
