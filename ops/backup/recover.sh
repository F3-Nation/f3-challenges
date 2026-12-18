#!/usr/bin/env bash
# Put a nightly dump back into the live database. A person runs this, with the
# steps in docs/runbook.md. Nothing live changes until step 4.
# Needs LIVE_URL (direct, owner role) and RESTORE_URL (a new, empty database).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dir="${1:?usage: recover.sh FOLDER}"
fail() { echo "STOPPED: $1. The live database was not changed."; exit 1; }
[ -t 0 ] || fail "a person must run this in a terminal"
[ "$LIVE_URL" != "$RESTORE_URL" ] || fail "LIVE_URL and RESTORE_URL are the same"

echo "1 of 4. Saving the live database as it is now"
saved="$dir/damaged-$(date +%Y%m%d-%H%M%S).dump"
rows="$(psql "$LIVE_URL" -XAtc 'select count(*) from public.ledger_entry' 2>/dev/null || echo missing)"
pg_dump "$LIVE_URL" --format=custom --no-owner --file="$saved" || fail "could not save it"
[ -s "$saved" ] && pg_restore --list "$saved" >/dev/null || fail "the saved copy is not readable"
echo "Saved $saved, ledger rows: $rows"

echo "2 of 4. Restoring the nightly dump into the empty database"
"$here/check-dump.sh" "$dir" || fail "the nightly dump did not pass"

echo "3 of 4. Ready to replace the live database"
name="$(psql "$LIVE_URL" -XAtc "select current_database()")"
echo "Host and database: $(sed -E 's#^[^@]*@##; s#\?.*##' <<<"$LIVE_URL")"
read -r -p "Type: replace $name   > " answer
[ "$answer" = "replace $name" ] || fail "not confirmed"

echo "4 of 4. Replacing it in one transaction"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
pg_restore --no-owner --no-privileges --file="$work/restore.sql" "$dir/season.dump"
psql "$LIVE_URL" -Xq --single-transaction -v ON_ERROR_STOP=1 -v rows="$rows" \
  -f "$here/swap.sql" -f "$work/restore.sql" -f "$here/reader-grants.sql" >/dev/null \
  || fail "the swap failed and rolled back"

cutoff="$(sed -n 's/^cutoff: //p' "$dir/result.txt")"
expected="$(sed -n 's/^live: //p' "$dir/result.txt")"
now="$(psql "$LIVE_URL" -XAt -v cutoff="$cutoff" -f "$here/totals.sql")"
echo "live now: $now"
[ "$now" = "$expected" ] || { echo "Totals differ after the swap. Keep $saved and get help."; exit 1; }
echo "Recovered. Keep $saved."
