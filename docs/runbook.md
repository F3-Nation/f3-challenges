# Runbook

Steps for the people who run Iron Clad 2027. This file holds no secrets and no PAX data. Connection strings live in a file outside the repo (`~/.config/ironclad/prod.sh`, mode 600, two `export` lines), never here.

What the scripts are for:

| File | Used by |
|---|---|
| `ops/backup/backup.sh`, `check-dump.sh`, `totals.sql`, `counts.sql` | The nightly job in the private `ironclad-backups` repo (copies of these), and the season close |
| `ops/backup/backup.yml` | A template for that private repo. It must never sit under this repo's `.github/workflows` |
| `ops/backup/reader-role.sql`, `reader-grants.sql` | Once, by the database owner, to make the read-only `backup_reader`. `reader-grants.sql` runs again after a recovery |
| `ops/backup/recover.sh`, `swap.sql` | A person, with the steps below |
| `/api/health` | `.github/workflows/health.yml` (manual runs until Phase 7 adds a schedule), and anyone checking the site |

## Restore after data loss

The database owner does this. Nothing live changes until a person types the confirmation in step 5. The connection string stays the same, so the Vercel account owner is not needed.

1. Post the form link in Slack and ask PAX to use it. The swap refuses to run if anyone logs in between.
2. Download the newest good backup from `ironclad-backups` into `~/ironclad-recovery`. The folder must hold `season.dump` and that night's `result.txt`. If the newest one was taken after the damage, take the one before.
3. From the repo root, in a terminal:

```
(
  . ~/.config/ironclad/prod.sh
  export LIVE_URL="$DATABASE_URL_UNPOOLED"
  export RESTORE_URL="$(sed -E 's#/[^/?]+(\?|$)#/ironclad_check\1#' <<<"$LIVE_URL")"
  docker run --rm -e LIVE_URL postgres:16 \
    sh -c 'psql "$LIVE_URL" -c "create database ironclad_check"' &&
  docker run --rm -it -e LIVE_URL -e RESTORE_URL \
    -v "$PWD/ops/backup:/ops:ro" -v "$HOME/ironclad-recovery:/work" \
    postgres:16 bash /ops/recover.sh /work
)
```

4. The script saves the damaged database beside the dump and checks that copy can be read. Then it restores `season.dump` into the new, empty `ironclad_check` database. The per-PAX totals and the row count of every table there must equal the ones in `result.txt`, and an UPDATE and a TRUNCATE on `ledger_entry` must be refused.
5. Read the host and database it prints. Type `replace <name>` to go on. Anything else stops with the live database untouched.
6. It replaces the live data in one transaction: check that no log arrived since the save, drop the old schemas, load the dump, and grant the backup role its access. If any statement fails, all of it rolls back and the old data is still there. It can do this because `pg_restore --file` turns the dump into SQL, and `psql --single-transaction` runs every file as one transaction.
7. It checks the live totals against `result.txt`. If the connection drops during step 6, run `ops/backup/totals.sql` before anything else: the swap either happened in full or not at all.
8. Compare with the saved damaged copy for rows logged after the backup, and add them back on the organizer pages. Import the form rows (see below). A link or sign-in made after the backup is gone, so send those PAX a new link.
9. If a migration shipped after that backup was taken, run `npm run db:migrate` with the production URLs loaded. Then run the nightly backup by hand. When it passes, drop `ironclad_check`. Keep the damaged copy until the season closes.

Three tables come back empty on purpose: `session` (organizer sign-ins), `verification` (emailed codes) and `rate_limit`. The dump leaves their rows out, so the row counts skip them. Organizers sign in again with a new code. PAX stay signed in, because their sign-ins are in `pax_token`, which is dumped.

To run it again, drop `ironclad_check` first. The script refuses a check database that is not empty.

The other way: point `DATABASE_URL` and `DATABASE_URL_UNPOOLED` at `ironclad_check` after step 4 passes, and redeploy. It never touches the old data, but it needs the Vercel account owner, because only they can change Vercel settings. The backup job's `BACKUP_DATABASE_URL` must change too, and `reader-grants.sql` must be run there. Use it if the swap keeps failing and they are around.

### Recovery cases

`tests/backup.test.ts` runs every case below on every CI run, against local databases it makes, with Postgres 16 tools and a database owner who is not a superuser. It is never skipped. The same scripts were first run on 12.15.26 with the saved output in the plan's `reference/recovery-test/`. They have not yet run on Neon: the rehearsal on the preview project is the first time.

| Case | Result |
|---|---|
| `backup.sh` as the read-only role | Totals and the row counts of every table matched |
| A dump missing one organizer row, ledger complete | Totals matched, then refused: `public.user` 2 saved, 1 restored |
| Ten backups while new PAX, organizers and points kept arriving | All ten matched |
| `pg_dump` fails partway | Refused: the dump is missing or empty |
| Wrong confirmation typed | Stopped, live unchanged |
| No terminal, as when an agent runs it | Refused, live unchanged |
| Dump cut off partway | Stopped at step 2, live unchanged |
| An error in the last file of the swap | Rolled back, damaged rows all still there |
| Someone logged between the save and the swap | Rolled back, their row still there |
| Correct run | Every row back, totals matched, edits refused |
| `ledger_entry` dropped entirely, then a correct run | Every row back, totals matched |
| `check-dump.sh` pointed at the live database | Refused, live unchanged |

A nightly backup and `npm run db:migrate` also pass on the database after recovery.

## The nightly backup and the health check

- The private repo `ironclad-backups` runs `backup.sh` at 2:30 am Central (3:30 am from 3.14). It dumps through the read-only role, restores into an empty database, compares every PAX's total and every table's row count, and only then tells the app through `/api/ops/heartbeat`.
- Every organizer page shows "Last tested backup: 5 hours ago, 214 entries". It goes red after 26 hours. Red means look at the backup job before anything else.
- `/api/health` returns `{ ok, database, backupAgeHours }` and nothing about PAX. `ok` is false when the database does not answer or the last backup is more than 26 hours old.
- GitHub emails a failed scheduled run to whoever last edited the schedule, so the named owner of backups makes that commit.
- GitHub turns off schedules in public repos after 60 quiet days. Check `health.yml` on 2.15 and 3.15 once Phase 7 has added its schedule.
- If a backup fails, run the workflow by hand from the Actions tab and read the log. "Backup restores and matches" is the line that proves it.

## Importing form rows

If logging moves to the Google Form (the app is down, or the fallback is used), the rows are imported later so no points are lost.

1. Download the form's private Sheet as CSV to a folder outside this repo. The script refuses a path inside it.
2. With the right database URL loaded, run `npm run import:form -- /path/to/rows.csv`. A host other than localhost is printed and must be typed back.
3. It credits each row as source `form`, matching the PAX by exact name. Running the same file twice adds nothing.
4. Rows it could not match or that the ledger refused are printed to the terminal with their line number. Fix the name in the Sheet or add the points by hand on the organizer pages.
5. Delete the CSV when done.

## Holiday cover, 12.30 to 1.2

The user watches the organizer banner and Slack. They can merge a fix or a revert. They cannot change Vercel settings. The Vercel account owner's times away go here once known.

## Season close

1. 3.31: last day that counts. 4.6: last day to log it. 4.7: final board.
2. 4.7, after the board is final: run the backup by hand. Save its `season.dump` and `result.txt` to the second private place, and to a third place that is not GitHub. The artifact from that run expires on 7.6.27, 90 days later, so GitHub is not a lasting copy.
3. The same day, run `check-dump.sh` on each saved copy, each into its own new, empty database. Both must match `result.txt`, and that must match the totals on the live database. Until both pass, they do not count as copies. Write the date and the totals line in the organizers' channel, which holds no PAX data.
4. Then turn off the nightly backup and the `health.yml` schedule.
5. 4.30: the F3 Nation key expires. Remove it and `CRON_SECRET` from Vercel, and set the mode to `off`.
6. Revoke every personal link.
