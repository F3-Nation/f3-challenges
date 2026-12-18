#!/usr/bin/env bash
# Prove that a saved dump is whole. Restores it into an EMPTY database and
# compares it with the log saved beside it. Never touches the live database.
# Needs RESTORE_URL and a folder holding season.dump and result.txt.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dir="${1:?usage: check-dump.sh FOLDER}"
dump="$dir/season.dump"
fail() { echo "FAILED: $1"; exit 1; }

[[ "$(pg_restore --version)" == *" 16."* ]] || fail "use the Postgres 16 tools"
cutoff="$(sed -n 's/^cutoff: //p' "$dir/result.txt")"
expected="$(sed -n 's/^live: //p' "$dir/result.txt")"
rows="$(grep '^rows: ' "$dir/result.txt" || true)"
[ -n "$cutoff" ] && [ -n "$expected" ] && [ -n "$rows" ] || fail "result.txt is not complete"
[ -s "$dump" ] || fail "the dump is missing or empty"
pg_restore --list "$dump" >/dev/null || fail "the dump cannot be read"

tables="$(psql "$RESTORE_URL" -XAtc "select count(*) from pg_tables where schemaname in ('public', 'drizzle')")"
[ "$tables" = "0" ] || fail "RESTORE_URL is not an empty database"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$RESTORE_URL" "$dump" \
  || fail "the dump does not restore"

copy="$(psql "$RESTORE_URL" -XAt -v cutoff="$cutoff" -f "$here/totals.sql")"
echo "copy: $copy"
[ "$copy" = "$expected" ] || fail "totals do not match: expected $expected"
copy_rows="$(psql "$RESTORE_URL" -XAtq -f "$here/counts.sql")"
if [ "$copy_rows" != "$rows" ]; then
  diff <(echo "$rows") <(echo "$copy_rows") || true # < saved, > restored
  fail "row counts do not match"
fi

# The copy must refuse edits for the right reason, not just fail.
refuses() {
  local said
  said="$(psql "$RESTORE_URL" -XAtq -c "begin; $1; rollback" 2>&1 || true)"
  [[ "$said" == *"append-only"* ]] || fail "the copy allowed: $1"
}
refuses "truncate ledger_entry cascade"
if [ "$(psql "$RESTORE_URL" -XAtc "select count(*) from ledger_entry")" != "0" ]; then
  refuses "update ledger_entry set note = note"
fi
echo "Backup restores and matches"
