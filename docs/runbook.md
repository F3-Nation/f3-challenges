# Runbook

`npm run site -- <staging|prod> <command>` runs the common jobs: status, logs, site text, cache, rollback, restart, flags, region files and deploys. Run it with no command for the list. This file has the reasons, and the jobs a person does by hand.

Steps for the people who run a region's challenge. This file holds no secrets and no PAX data, and no region's names: commands use the shell variables below, so they paste once you have set them. A region keeps its own calendar and real names in private notes (`config/<env>/notes/` in its bucket, never bundled). The first-time setup is in `docs/new-region.md`, and every region file is in `docs/region-files.md`.

Set these in the shell before any command here. They come from your `stack.tfvars.json`. `scripts/region/env.sh` sets the first four for the deploy scripts, and these commands need them in your own shell:

```bash
export AWS_PROFILE=<your profile> AWS_REGION=us-east-1
export REGION_CONFIG=s3://<your state bucket>/config
export REGION_NAME=<name> REGION_ENV=prod REGION_ACCOUNT=<12-digit account id> REGION_DOMAIN=<domain>
APP="$REGION_NAME-$REGION_ENV"
```

Keep them in a file outside the repo, such as `~/.config/f3-challenges/deploy.sh`. For staging, set `REGION_ENV=staging`. Connection strings live in another file outside the repo. The database connection strings are in `~/.config/f3-challenges/prod-db.sh` (mode 600, two `export` lines: `DATABASE_URL` and `DATABASE_URL_UNPOOLED`), never here.

What the scripts are for:

| File | Used by |
|---|---|
| `ops/backup/backup.sh`, `check-dump.sh`, `totals.sql`, `counts.sql` | `nightly.sh`, and the season close |
| `ops/backup/nightly.sh` | The CodeBuild project `$APP-backup`, every night (`infra/stack/backup.tf`) |
| `ops/backup/reader-role.sql`, `reader-grants.sql` | Once, by the database owner, to make the read-only `backup_reader` (see "Making the backup role" below). `reader-grants.sql` runs again after a recovery |
| `ops/backup/recover.sh`, `swap.sql` | A person, with the steps below |
| `/api/health` | `.github/workflows/health.yml`, which reads the repository variable `HEALTH_URL` and does nothing while it is empty (every 6 hours: the site and its database answer; a manual run also checks the backup), and anyone checking the site |
| `/api/cron/attendance` | The EventBridge schedule `$APP-attendance`, with `CRON_SECRET` (see "The attendance sync" below) |

## Restore after data loss

The database owner does this. Nothing live changes until a person types the confirmation in step 5. The connection string stays the same, so nothing in SSM changes.

1. Post the form link in Slack and ask PAX to use it. The swap refuses to run if anyone logs in between.
2. Download the newest good backup from S3. Folders are named by UTC time. If the newest one was taken after the damage, take the one before. `season.dump` and that night's `result.txt` must sit directly in `~/recovery`:

```
mkdir -p ~/recovery
aws s3 ls s3://$REGION_NAME-backups-$REGION_ENV-$REGION_ACCOUNT/nightly/
aws s3 cp --recursive s3://$REGION_NAME-backups-$REGION_ENV-$REGION_ACCOUNT/nightly/<folder>/ ~/recovery
ls ~/recovery    # must show result.txt and season.dump
```

3. From the repo root, in a terminal:

```
(
  . ~/.config/f3-challenges/prod-db.sh
  export LIVE_URL="$DATABASE_URL_UNPOOLED"
  export RESTORE_URL="$(sed -E 's#/[^/?]+(\?|$)#/restore_check\1#' <<<"$LIVE_URL")"
  docker run --rm -e LIVE_URL postgres:18 \
    sh -c 'psql "$LIVE_URL" -c "create database restore_check"' &&
  docker run --rm -it -e LIVE_URL -e RESTORE_URL \
    -v "$PWD/ops/backup:/ops:ro" -v "$HOME/recovery:/work" \
    postgres:18 bash /ops/recover.sh /work
)
```

The scripts run inside the container, which sees `~/recovery` as `/work`. So when it prints `Saved /work/damaged-20300105-013000.dump`, the file is `~/recovery/damaged-20300105-013000.dump` on this computer.

4. The script saves the damaged database beside the dump and checks that copy can be read. Then it restores `season.dump` into the new, empty `restore_check` database. The per-PAX totals and the row count of every table there must equal the ones in `result.txt`, and an UPDATE and a TRUNCATE on `ledger_entry` must be refused.
5. Read the host and database it prints. Type `replace <name>` to go on. Anything else stops with the live database untouched.
6. It replaces the live data in one transaction: check that no log arrived since the save, drop the old schemas, load the dump, and grant the backup role its access. If any statement fails, all of it rolls back and the old data is still there. It can do this because `pg_restore --file` turns the dump into SQL, and `psql --single-transaction` runs every file as one transaction.
7. It checks the live totals against `result.txt`. If the connection drops during step 6, check the totals yourself before anything else: the swap either happened in full or not at all. `totals.sql` needs the cutoff line from `result.txt`, so run it like this, from the repo root:

```
(
  . ~/.config/f3-challenges/prod-db.sh
  export DATABASE_URL_UNPOOLED
  export cutoff="$(sed -n 's/^cutoff: //p' ~/recovery/result.txt)"
  docker run --rm -e DATABASE_URL_UNPOOLED -e cutoff -v "$PWD/ops/backup:/ops:ro" postgres:18 \
    sh -c 'psql "$DATABASE_URL_UNPOOLED" -XAt -v cutoff="$cutoff" -f /ops/totals.sql'
  sed -n 's/^live: //p' ~/recovery/result.txt
)
```

   The two lines it prints must be the same. If they differ, the swap rolled back and the damaged data is still live: drop `restore_check` (below) and start again at step 3.
8. Find the rows logged after the backup in the saved damaged copy, and add them back on the organizer pages. This restores the damaged copy into a throwaway local database and lists every ledger row from 5 minutes before the backup on. The first few may already be back, because the backup holds those 5 minutes too, so check the PAX's page before adding one. Put the name of the damaged file from step 3 in the second line:

```
(
  damaged=damaged-20300105-013000.dump
  docker run -d --name damaged-copy -e POSTGRES_PASSWORD=postgres \
    -v "$HOME/recovery:/work:ro" postgres:18
  until docker exec damaged-copy pg_isready -U postgres -q; do sleep 1; done; sleep 2
  docker exec damaged-copy pg_restore -U postgres --no-owner --no-privileges -d postgres "/work/$damaged"
  docker exec -i damaged-copy psql -U postgres -X \
    -v cutoff="$(sed -n 's/^cutoff: //p' ~/recovery/result.txt)" <<'SQL'
SELECT e.created_at, p.name AS pax, coalesce(a.name, '(adjustment)') AS activity,
       e.activity_date, e.kind, e.points, e.source, e.note
FROM ledger_entry e
JOIN pax p ON p.id = e.pax_id
LEFT JOIN activity a ON a.id = e.activity_id
WHERE e.created_at > :'cutoff'::timestamptz
ORDER BY e.created_at;
SQL
)
```

   When you are done, remove the throwaway database with `docker rm -f damaged-copy`. The damaged file itself stays in `~/recovery`. Then import the form rows (see below). A link or sign-in made after the backup is gone, so send those PAX a new link.
9. If a migration shipped after that backup was taken, run `npm run db:migrate` with the production URLs loaded. Then run the nightly backup by hand. When it passes, drop `restore_check` (below). Keep the damaged copy until the season closes.

Three tables come back empty on purpose: `session` (organizer sign-ins), `verification` (emailed codes) and `rate_limit`. The dump leaves their rows out, so the row counts skip them. Organizers sign in again with a new code. PAX stay signed in, because their sign-ins are in `pax_token`, which is dumped.

To run it again, drop `restore_check` first. The script refuses a check database that is not empty, and step 3 stops with `database "restore_check" already exists`. Drop it with:

```
(
  . ~/.config/f3-challenges/prod-db.sh
  export DATABASE_URL_UNPOOLED
  docker run --rm -e DATABASE_URL_UNPOOLED postgres:18 \
    sh -c 'psql "$DATABASE_URL_UNPOOLED" -X -c "drop database restore_check"'
)
```

The other way: point `/$REGION_NAME/$REGION_ENV/DATABASE_URL` and `/$REGION_NAME/$REGION_ENV/DATABASE_URL_UNPOOLED` at `restore_check` after step 4 passes (see "Secrets"), then run `bash scripts/lambda/restart.sh prod`. It never touches the old data, but it needs a person who can write SSM. The backup job's `BACKUP_DATABASE_URL` must change too, and `reader-grants.sql` must be run there. Use it if the swap keeps failing and they are around.

### Recovery cases

`tests/backup.test.ts` runs every case below on every CI run, against local databases it makes, with Postgres 18 tools and a database owner who is not a superuser. It is never skipped.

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

## Making the backup role

The database owner does this once, before the nightly backup first runs. From the repo root:

```
(
  . ~/.config/f3-challenges/prod-db.sh
  export DATABASE_URL_UNPOOLED
  docker run --rm -it -e DATABASE_URL_UNPOOLED -v "$PWD/ops/backup:/ops:ro" postgres:18 \
    sh -c 'psql "$DATABASE_URL_UNPOOLED" -X -v ON_ERROR_STOP=1 -f /ops/reader-role.sql'
)
```

It asks for the new role's password and does not save it. The role running it needs CREATEROLE, or it stops with `permission denied to create role`. Neon's owner role has it. On a database you made yourself, a superuser grants it first with `ALTER ROLE <owner> CREATEROLE;`. Then put `backup_reader`'s direct URL in SSM as `/$REGION_NAME/$REGION_ENV/BACKUP_DATABASE_URL` (see "Secrets").

To check it by hand, run `backup.sh` as `backup_reader` into an empty folder, with `RESTORE_URL` set to a new, empty database. It must end with "Backup restores and matches". `backup.sh` counts only ledger rows more than 5 minutes old, so right after `npm run seed:fake` its `live:` line shows 0 entries. Wait 5 minutes and run it again to see them.

## The nightly backup and the health check

- The CodeBuild project `$APP-backup` runs `nightly.sh` at 08:30 UTC (`infra/stack/backup.tf`). It dumps through the read-only role, restores into an empty database, compares every PAX's total and every table's row count, saves the files to the private bucket `$REGION_NAME-backups-$REGION_ENV-$REGION_ACCOUNT`, and only then tells the app through `/api/ops/heartbeat`. Copies under `nightly/` are kept for 180 days.
- Neon also keeps its own daily backup for 35 days, and can restore the `production` branch to any moment in the last 7 days (Neon console, Backup & restore). That is the quickest fix for a recent mistake. The S3 copies cover losing the Neon account.
- Every organizer page shows "Last tested backup: 5 hours ago, 214 entries". It goes red after 26 hours. Red means look at the backup job before anything else.
- `/api/health` returns `{ ok, database, backupAgeHours }` and nothing about PAX. `ok` is false when the database does not answer or the last backup is more than 26 hours old.
- A failed backup emails everyone subscribed to the alerts (see "Alerts").
- GitHub turns off schedules in public repos after 60 quiet days. Check scheduled workflows still run at least every 60 days.
- To run it by hand: `aws codebuild start-build --project-name $APP-backup`, then `aws logs tail /aws/codebuild/$APP-backup --follow`. "Backup restores and matches" is the line that proves it.

## Clearing the test roster

Once, after testing and before the real season is loaded. It deletes every PAX on prod with their log entries, attendance, links, pins and sign-ins. AOs, organizers, activities, rules and seasons stay. It refuses once any public season is loaded, without a tested backup from the last 2 hours, or without a person at a terminal. One person runs all of this, from a clean checkout of `origin/main` after `npm ci`. Add the new roster only after this is done:

1. Tell the test PAX to stop logging. Then make a fresh backup and wait for its last line, "The app knows". "Backup restores and matches" comes earlier and is not enough:

   ```bash
   aws sso login
   aws codebuild start-build --project-name $APP-backup --query build.id --output text
   aws logs tail /aws/codebuild/$APP-backup --since 5m --follow
   ```

2. Load the database address, without showing it, and look at the counts. This changes nothing. The first line must name the prod database, and the list must show only your test PAX. If anyone else is counted, stop and find out who they are:

   ```bash
   export DATABASE_URL="$(aws ssm get-parameter --name /$REGION_NAME/$REGION_ENV/DATABASE_URL --with-decryption --query Parameter.Value --output text)"
   npx tsx scripts/reset-pax.ts
   ```

3. Clear them. It asks for the database host, then for a phrase with the number of PAX. It is all or nothing, and stops if anything changed since the counts:

   ```bash
   npx tsx scripts/reset-pax.ts --clear
   ```

4. In the same terminal, load the season (next section). Then close that terminal, which forgets the address.

To undo it, restore the backup from step 1 (see "Restore after data loss"). That also takes away everything done since: the season, new PAX, their links and Gauntlet ticks. Load and add those again. Once the season is running, delete `scripts/reset-pax.ts`, `db/reset-pax.ts` and its test, so no one can run them against live data.

## Loading the season

The dates, tiers, lines and awards come from the region's `season.json` in S3 (see "The region's files"). `--pin` takes the config pin named in the newest version description of the Lambda, so the file is the one that was deployed. From a clean checkout of `origin/main` after `npm ci`, with `DATABASE_URL`, `AWS_PROFILE` and `REGION_CONFIG` set. The folder must not exist yet:

```bash
npx tsx scripts/region/config.ts pull prod ~/region-prod --pin <pin id>
npm run seed:scorecard -- --file ~/region-prod/season.json
```

It prints the database, the season, the number of lines and which awards are paid automatically, then waits for you to type the host back. If it says DATABASE_URL is empty, sign in to AWS again and load the address. Nothing was changed.

It only adds. A season or line that is already there stays as it is, and the script prints each place where it is not what the file says. So a second run ends with "Added 0 lines" and "0 differences". To change a live line, an organizer edits it on the Specials page.

## Building the roster

Before a season, the roster comes from F3 Nation: everyone with 2 or more posts in the region in the last 90 days. A person reviews the list before anyone is added. Both files hold PAX names, and the second holds sign-in links, so keep them outside this repo, off Slack, and delete them after.

Run it from a worktree that holds the region's files (see "Scripts that need the region's files").

1. Make the list. It reads BigQuery and changes nothing:

   ```bash
   umask 077 && mkdir -p ~/roster
   ATTENDANCE_SOURCE=bigquery GOOGLE_SA_JSON="$(aws ssm get-parameter --name /$REGION_NAME/$REGION_ENV/GOOGLE_SA_JSON --with-decryption --query Parameter.Value --output text)" \
     npx tsx scripts/roster.ts list ~/roster/roster.csv
   ```

2. Open it, delete the rows you do not want and fix names. Keep `f3_user_id` as it is. The `check` column marks names to look at.
3. With the season loaded, add them. It prints the database and checks the whole file, then waits for you to type the host back. If it says DATABASE_URL is empty, run `aws sso login` and start this step again:

   ```bash
   DATABASE_URL="$(aws ssm get-parameter --name /$REGION_NAME/$REGION_ENV/DATABASE_URL --with-decryption --query Parameter.Value --output text)" \
     npx tsx scripts/roster.ts add ~/roster/roster.csv ~/roster/messages.txt https://$REGION_DOMAIN
   ```

4. Send each PAX his own message from `messages.txt` in a Slack DM, then delete the folder.

Anyone already on the roster is skipped and keeps the link he has. If a message is lost, press New link on that PAX. After the season starts, organizers add newcomers with "Find F3 names" on the Attendance page.

## Importing form rows

If logging moves to the Google Form (the app is down, or the fallback is used), the rows are imported later so no points are lost.

To send PAX to the form, set `logging.mode` to `"form"` in the region file, with the form's link in `logging.formUrl` (see "The region's files"), then deploy. No code changes.

1. Download the form's Sheet as CSV to a folder outside this repo. The script refuses a path inside it.
2. With the right database URL loaded, run `npm run import:form -- /path/to/rows.csv`. A host other than localhost is printed and must be typed back.
3. It credits each row as source `form`, matching the PAX by exact name. Running the same file twice adds nothing.
4. Rows it could not match or that the ledger refused are printed to the terminal with their line number. Fix the name in the Sheet or add the points by hand on the organizer pages.
5. Delete the CSV when done.

## The attendance sync

It ships switched off. In shadow mode it records who F3 Nation's backblasts say was at each workout, for PAX on the roster only, and changes no points. In on mode it also credits from those rows (see "Attendance credits").

- The EventBridge schedule `$APP-attendance` calls `/api/cron/attendance` once a day at 02:00 UTC (`infra/stack/main.tf`): about 8 pm Central, 9 pm in daylight time. The route refuses every call while `CRON_SECRET` is unset, and does nothing while the season's mode is off.
- It reads F3 Nation with GET only, to the workout list and each workout's attendance. A region needs either its own F3 Nation API key (`F3_NATION_API_KEY` in SSM) or read access to F3 Nation's BigQuery (`GOOGLE_SA_JSON`), set by `attendance_source` in its `stack.tfvars.json`.
- With BigQuery, which is read-only, `"attendance_source": "bigquery"` in the stack file sets `ATTENDANCE_SOURCE` and loads `GOOGLE_SA_JSON`. It never falls back from one to the other. After a deploy that changes this, press "Run key test" on the Attendance page. To go to the API, a region admin makes a key at admin.f3nation.com and saves it in SSM as `/$REGION_NAME/$REGION_ENV/F3_NATION_API_KEY`. Then set `"attendance_source": "api"` in the stack file (see "The region's files"), and deploy.
- With BigQuery, each run first links PAX to their F3 accounts (`app/lib/f3-match.ts`). It links a name only when one PAX and one account tied to the region have it, so a name two of them share links nobody. An account called "FNG" is left for an organizer. After an organizer presses Unlink, the run leaves that PAX alone until an organizer links them.
- "Find F3 names" is for the rest. It suggests a PAX when that name is typed on the backblasts of nearly all of an account's workouts, and an organizer decides.
- Some PAX have no F3 account and never will, such as a PAX's kid with no Slack or email. Send their personal link to the parent. With BigQuery, a workout counts for them when the Q types their roster name on the backblast's `PAX:` line. A misspelled name counts for nobody, so they log that one. It never counts when someone else recorded there has the same name.
- BigQuery leaves out workouts with no PAX count, so a run counts fewer workouts than the API does. A run also fails if no F3 workout anywhere has changed for a day, because that means F3 Nation's copy has stopped.
- If F3 Nation lists no workouts, a call fails, a response changes shape, or more than 10 rows would be removed in one run, the run changes nothing and answers 502. The attendance page shows when the last run failed and why, in plain words. The path and status F3 Nation answered with go to the server log only.
- More than 10 removals usually means a workout with many PAX was deleted on F3 Nation after a backblast was filed on it. The attendance page lists the workouts by AO and day under "Removals waiting". Check them on F3 Nation, then press "Accept these removals". The next run, daily or by "Run it now", removes exactly that set, once. If the set has changed by then, it is refused again and the new set is shown for a new accept. The limit stays for everything else.
- The nightly run and each piece of Credit back read different days, so more than one list can wait. Accept each one. A list from days older than the last 14 is removed by Credit back, not by the nightly run. Accept it, then press Preview credits or Credit back again.
- Organizer Home shows "Attendance sync stopped", and the line on the Attendance page turns red, when the mode is shadow or on and no run has worked for 26 hours, counted from the last good run or from when the mode was switched, whichever is later. So both also show when no run has ever worked, for example while `CRON_SECRET` is missing. When the mode is off, Home says nothing and the line is grey. Home also says nothing once the last day to log has passed.
- On the organizer Attendance page: "Run it now" (the nightly sync, without the awards), "Run key test" (30 days, totals only), "Find F3 names" to link PAX one confirmed pair at a time or add someone new with their link, Unlink for a mistake, the mode switch, "Preview credits" and "Credit back", and the comparison with self-logged posts.
- To stop it, set the mode to off. If the key leaks, the key's owner revokes it at admin.f3nation.com, then set the mode to off.

## Attendance credits

With the mode on, each good run ends by crediting the last 14 days, one PAX at a time (`app/lib/attendance-credit.ts`), as source `f3nation` and actor `system:attendance`. The cron answer adds `credited`, `voided` and `failed`; a PAX who failed is untouched, the next run tries again, and the cron answers 500.

- What it credits: a post, or the Outpost line at an Outpost. A Q or co-Q at a regular AO also gets the line with the slug `q`. A Q at a Black Ops AO, DR posts, pre-parties and FNGs stay taps. An Outpost pays its own line only, Q or not.
- One post per PAX, AO and day. It adds nothing where a PAX, an organizer or an import already has a live credit, and nothing where a person was the last to undo or void one. The PAX can still log that one by hand.
- It takes back only its own credits, only in the last 14 days, when the backblast no longer has the PAX at that AO and day. After that a credit is final; an organizer can void it by hand. The 6 Pack and Gauntlet settle with every credit and take-back.
- It does not know that a tap at the wrong AO or day is the same workout. The PAX then has both, until someone undoes the wrong one.

To turn it on, all of these must be true. The page refuses On until the first is:

1. The season is in Shadow, and the latest run is good and under 26 hours old. A run from the season before counts, so On can be set before the first day. Days before the season never earn a credit.
2. At least 90% of the posts linked PAX logged themselves, at workouts with a filed backblast, have a matching attendance row. Ask 8 to 10 PAX, across at least 3 AOs, about every mismatch.
3. PAX were told that backblasts will credit posts.

For a new season nobody has logged posts yet, so check the second one on the season before, or on a replay of recent backblasts in a local database.

Then, on the Attendance page: press "Preview credits", which changes no points, and compare it with the shadow numbers. Set the mode to On, preview again, press "Credit back", and check three PAX's histories with them. Both go through the season in pieces of about 14 days, and a second press adds nothing.

To stop, set the mode to Off or Shadow. Credits stay. To start again, set it to Shadow, then On. PAX and organizers can still log by hand until logging closes.

To undo a bad run, set the mode to Off or Shadow, then, in a person's own terminal with the right database URL loaded:

```bash
npm run void:run -- --actor system:attendance --since 2027-01-08T20:00:00-06:00
```

It prints the database, the credits, PAX and points it would take back, asks for the host and the count to be typed, then voids them with the awards they completed. Taps are never touched. If it stops halfway, run it again. A later good run credits the same posts again.

## Add an organizer

An organizer can sign in to the organizer pages and gets the Google Sheet comments by email. At a terminal, with `DATABASE_URL` set for one command: `npm run organizer:add`.

To approve it on a phone instead, put this script in `~/.claude/cf/manual/queue/` with the values filled in. From a clean checkout of `main`, request it with `approval_console.rb request --type run-script --script <path> --title "Add an organizer" --account <account id> --profile <profile>`. After the tap, run `approval_console.rb record <request id>`, then `cf_run_approved.rb <path>`, all within 15 minutes. Sign in to AWS first: a run that fails uses up the approval. The database, name and email are read from the approved text, so check them on the phone. Use plain ASCII text only.

```bash
#!/usr/bin/env bash
# database: <the database's host>
# name: <name>
# email: <address>
set -euo pipefail
DATABASE_URL="$(aws ssm get-parameter --name /<region name>/prod/DATABASE_URL --with-decryption --query Parameter.Value --output text --region us-east-1)"
export DATABASE_URL
npm run -s organizer:add
```

After an emailed code, an organizer with no passkey is asked to set one up, and can skip it. It can also be added under More, within a day of signing in. A device where a passkey has worked is asked for it as soon as the sign-in page opens, except right after Sign out. The emailed code keeps working. For a lost phone, sign in with a code and remove its passkey under More, which also signs out every other device. With no passkey saved, add one and remove it. A phone that still opens the organizer's email can ask for a new code, so lock that too.

## Rename a PAX

On the PAX's organizer page, or for several at once at a terminal: `npm run site -- prod rename`. It finds each PAX by the name they have now, and renames all of them or none. Links, points and sign-ins stay as they are. The Sheet follows at its next run.

To approve it on a phone instead, follow "Add an organizer" with these two lines and this last command:

```bash
# database: <the database's host>
# rename: <old name> -> <new name>; <old name> -> <new name>
npx --no-install tsx scripts/rename-pax.ts
```

## The Google Sheet

With `sheet_id` in `stack.tfvars.json`, production copies the ledger to that Google Sheet every 30 minutes: one tab per active PAX, and Standings. New comments and replies are emailed to every organizer (`npm run organizer:add`), at most once an hour. The app never reads points back from the Sheet.

- Share the Sheet with the service account in `GOOGLE_SA_JSON` as an editor, and with "Anyone with the link" as a commenter. In the account's Google Cloud project, turn on the Sheets and Drive APIs. Share nothing else with that account.
- Anyone with the link can read every active PAX's F3 name, posts, AOs and points, from the day the season is loaded. Notes, correction reasons and the details of undone entries are never copied. Only a signed-in PAX is shown the link.
- An edit made by hand is overwritten at that tab's next change, or the next day. Fix points on the organizer pages.
- Hiding a PAX deletes their tab and its comments at the next run. If it is urgent, delete the tab by hand too. Tabs the app did not make are left alone.
- To look: `aws logs tail "/aws/lambda/$APP-cron" --since 2h`. Each run logs `sheet answered 200` with counts. The alarm `$APP-sheet-failed` goes off after 3 failed runs out of 4.
- To pause it, disable the `$APP-sheet` schedule. Any `deploy.sh prod` turns it on again. To stop it, turn off link sharing on the Sheet if PAX should no longer read it, take `sheet_id` out of `stack.tfvars.json`, push and deploy.

## 6 Pack and Gauntlet awards

They are worked out from live posts (post, Outpost and DR), with source `evaluator` and actor `system:awards`. They need no F3 Nation key.

- When: after a PAX logs or undoes, after an organizer logs or voids, and for everyone at the end of the daily cron, whatever the sync mode, off included. The cron answer adds `awards` with counts only. If the awards fail, the sync's own answer and heartbeat stay, and the cron answers 500.
- 6 Pack: a post on each of Monday to Saturday, dated the Saturday, two a season. Gauntlet: a post at every AO on that month's locked list in one calendar month, dated the day the last one was covered. Modified Gauntlet: a post at every AO on the latest locked list, at any time in the season. Only the best of the two pays: a Gauntlet replaces a Modified the evaluator paid.
- The evaluator takes back its own award only when an undo or void took away a post the award used. It never voids an award given by hand, and never pays on top of one for the same week or season. An award an organizer voids is never paid again by the evaluator; to fix a mistake, add a correction. Another award the PAX's live posts earn can pay in its place, such as the Modified Gauntlet after a voided Gauntlet, or a third full week after a voided 6 Pack. The Void sheet on the PAX's page, on an award the evaluator paid or a post one of them used, says before you void what would be taken back and what would pay instead, and the saved message says what was. It shows only when an award would change. To stop it, void that award too, or void the posts it uses.
- If a Modified Gauntlet was given by hand and the PAX later finishes a Gauntlet month, the Gauntlet waits. The PAX's organizer page says so. Void the hand-made Modified there and the Gauntlet pays on its own.
- The Gauntlet list changes on the 1st of a month only, the whole day in Central time, or any day before the season opens. The AO page refuses a change on any other day and puts the box back. Changes on the 1st apply to that month; the list locks at the end of the 1st. A list set before the season counts for its first month.
- The lock: table `gauntlet_month` holds each season month's AO ids, AOs marked and turned on at the lock. A row is written the first time it is needed on or after the 2nd: by a log, an undo or void, the daily cron, or any save on the AO page, which writes it before it changes anything, so it is right even if nothing else ran. A trigger refuses any change to a written row. The AO page lists the locked months. A month with no list, or an empty one, pays no Gauntlet. Saving the list pays nothing by itself.
- A paid Gauntlet or Modified keeps the AO ids it was judged against in `ledger_entry.gauntlet_aos`. A takeback checks only those, so a list change never takes a paid award back. The Modified uses the latest locked month's list when it pays.

## Grace after the season

PAX can log any day of the season until `ends_on + grace_days`, and undo their own taps until the same day. With the last day to count on March 31 and 6 days of grace, April 6 is the last day to log and April 7 the final board. After that a PAX is told that logging has closed and to ask an organizer. Organizers, imports and the sync are not held to it.

To read and change it, in a person's own terminal with the production settings loaded:

```sql
select id, starts_on, ends_on, grace_days, ends_on + grace_days as last_day_to_log
from season order by starts_on;
-- Only if organizers agree to move the last day to log:
update season set grace_days = 6 where id = '<season id>';
```

Expect one row per season you loaded, with the grace and last day your `season.json` set. No rows means production has no season yet: run it again after the load. Run it after each deploy that changes seasons, and again after the load.

`backfill_days` is a legacy column. Nothing reads it.

Price note: a catch-up log earns the price in force on the day it is for, not the day it is logged. A late post can also complete an earlier 6 Pack or Gauntlet, and undoing an old post can take an award back.

## Season close

1. The dates come from the season row: `ends_on` is the last day that counts, `ends_on + grace_days` the last day to log it, and the next day the final board.
2. The day the board is final: run the backup by hand. Copy its `season.dump` and `result.txt` to `final/` in the same bucket, which never expires, and to a second private place outside AWS. Copies under `nightly/` expire after 180 days.
3. The same day, run `check-dump.sh` on each saved copy, each into its own new, empty database. Both must match `result.txt`, and that must match the totals on the live database. Until both pass, they do not count as copies. Write the date and the totals line in the organizers' channel, which holds no PAX data.
4. Then turn off the nightly backup (disable the `$APP-backup` schedule in `backup.tf`) and the `health.yml` schedule.
5. When your access to F3 Nation's BigQuery ends (ask F3 Nation when). Keep this order, because the app requires everything in `ssm_required` at a cold start:
   1. Set the attendance mode to off. In `infra/stack/main.tf`, disable the schedule (`state = "DISABLED"` on `aws_scheduler_schedule.attendance`).
   2. In the same reviewed change, take `CRON_SECRET` out of `ssm_required`. In prod's `stack.tfvars.json`, set `"attendance_source": ""`, which drops `GOOGLE_SA_JSON`, and take out `sheet_id`, which needs that key. The Sheet keeps its last copy.
   3. Merge, run `bash scripts/deploy.sh prod`, then `bash scripts/lambda/restart.sh prod`. Confirm `/api/health` answers from the app, with a `backupAgeHours` key, which shows a cold start succeeded. A 503 is expected once backups are off.
   4. Only then delete `/$REGION_NAME/$REGION_ENV/GOOGLE_SA_JSON` and `/$REGION_NAME/$REGION_ENV/CRON_SECRET`, and delete the service account's keys in Google Cloud.
6. Revoke every personal link.

## Deploy

Name one person who owns prod deploys and one backup. One person operates a deploy from start to the final health line, and tells the other before and after.

```bash
aws sso login
bash scripts/deploy.sh staging                       # this checkout's committed HEAD, to staging
bash scripts/deploy.sh prod                          # full: new code and infrastructure
bash scripts/deploy.sh prod infra                    # infra: terraform apply only, no new code
```

The deploy scripts need `AWS_PROFILE` and `REGION_CONFIG`, and neither has a default.

For prod it deploys only the merged `origin/main`, from a clean worktree pinned to that commit, so nothing uncommitted reaches prod. It holds the lock `locks/$APP` from start to the health check, so two deploys, or a deploy and a restart, cannot overlap. If someone else holds it, it says who and runs nothing. In order, it:

1. Takes the lock, and checks you are signed in to the account in the region's `stack.tfvars.json`.
2. Pulls the region files from `config/prod/`, once. Terraform and the build both use that folder. In full mode it refuses while prod has pending migrations (see "Migrations"), then builds.
3. Copies the Terraform state object to `<key>.before-<UTC time>-<commit>` beside it, saves a plan, stops if the plan deletes or replaces anything, and waits for a typed yes. Read the plan before typing. `--yes` skips the question, for an agent that has checked the plan. Then it applies that saved plan.
4. Full mode: uploads static files, then the code, publishes a Lambda version described by the commit and the config pin, and invalidates CloudFront.
5. Prints the URL, waits for `/api/health` to reach the database, and prints the deployed commit.

What reached prod is deploy.sh's last line and the version list, where each version's description is its commit and config pin:

```bash
npm run site -- prod status
```

A branch goes only to staging, built with the files in `config/staging/`:

```bash
bash scripts/region/lock.sh "$REGION_NAME" staging \
  bash -c 'bash scripts/lambda/build-commit.sh staging && bash scripts/lambda/ship.sh staging'
```

That skips Terraform. If the branch changes `infra/stack` or the stack file, use `bash scripts/deploy.sh staging`. Migrate staging's database first if the branch adds a migration.

Both environments are the same Terraform folder, `infra/stack`, with the values of each in its `stack.tfvars.json`. Both states are in the state bucket, at `<name>-<env>/terraform.tfstate`. To see a plan and change nothing, pull the files, then:

```bash
. scripts/region/env.sh ~/region-prod prod
terraform -chdir=infra/stack init -reconfigure -backend-config="bucket=$REGION_STATE_BUCKET" -backend-config="key=$REGION_NAME-prod/terraform.tfstate" -backend-config="region=$AWS_REGION"
terraform -chdir=infra/stack plan -lock=false -var-file="$REGION_STACK"
```

Run that in a subshell or a new terminal, because `env.sh` closes the shell when a check fails.

## The region's files

Names, words, pictures, F3 ids and the backup form link are not in this repo. `region/` and `public/region/` here are a made-up example. The real files are in S3 under `config/staging/` and `config/prod/`, and a deploy builds them in. To change one, pull, edit, push to staging, deploy staging and look, then do the same for prod:

```bash
npm run site -- prod files pull ~/region-prod     # a new folder outside the repo
npm run site -- prod files push ~/region-prod     # checks it and shows each change
```

Nothing changes on the site until the next deploy.

### Scripts that need the region's files

`scripts/roster.ts` and `npm run import:aos` stop in a plain checkout, because it holds the example. Run them from a throwaway worktree with the region's files over it:

```bash
git fetch origin
w="$(mktemp -d)" && git worktree add --detach "$w/src" origin/main && cd "$w/src" && npm ci --silent
npx tsx scripts/region/config.ts pull prod "$w/region" && bash scripts/region/overlay.sh "$w/region"
# run the script here, then:
cd - && git worktree remove --force "$w/src"
```

## Feature flags

A flag hides unfinished work, so it can merge and reach prod switched off. Every flag is off until something turns it on.

1. Add its name to `app/lib/flag-rules.ts`, such as `"new-board": { link: true }`.
2. Ask in a page, a server action or a route: `if (await flagOn("new-board")) ...`. A hidden button is not a guard, so the action asks too.
3. Merge and deploy as usual. Nothing changes for PAX.
4. Try it, then turn it on for more people:

| Who sees it | How |
|---|---|
| One device | Open any page with `?flag=new-board`. `?flag=-new-board` turns it off there, and `?flag=none` stops. A bar shows while it lasts, up to 30 days |
| Organizers | `npm run site -- prod flags set "new-board:organizers"` |
| Some PAX | `npm run site -- prod flags set "new-board:<PAX id>,<PAX id>"`. The id is in the address of the PAX's organizer page |
| Everyone | `npm run site -- prod flags set "new-board"` |
| Nobody | Leave it out, or `npm run site -- prod flags set none` |

- `set` replaces the whole list, so name every flag that should stay on. `npm run site -- prod flags` shows it. It takes effect in about a minute, with no deploy. For staging, say `staging`.
- The installed app keeps its own cookies, so `?flag=` in a browser does not reach it. Use a PAX id for that.
- Anyone can read flag names in this public repo and try them. Use `link: false` for anything that writes points or shows what a stranger should not see.
- The nightly jobs are nobody's device, so for them only "Everyone" counts.
- Once a flag is on for everyone and settled, delete the flag and the old code.

## Site copy

The opening page, and the headings and help text on /log, /me and /scorecard, can change without a deploy. The app reads one JSON file, `content/site-copy.json` in its own environment's assets bucket, at most once a minute. `app/lib/site-copy.ts` lists the strings, their limits and their built-in text. The region file's `copy` replaces the built-in text for the strings it names. Points, rules and tiers are not among them.

- A string the file leaves out shows its built-in text. A published string wins over the code.
- If the file is missing, slow or invalid, pages keep the last good copy, or the built-in text. `Site copy not refreshed` in the app log says why. Before the first publish it says 403, which is expected.
- Deploys never touch the file. The bucket keeps earlier versions; the script refuses to write until Terraform has turned that on.
- The file is public text: no PAX data.

Publish to staging, look at it, then publish the same file to prod. Each publish shows every change, and for prod a person types the bucket name back.

```bash
npm run site -- prod text get ~/site-copy.json          # what shows now; it never replaces a file
npm run site -- staging text publish ~/site-copy.json   # after editing it
npm run site -- prod text publish ~/site-copy.json
npm run site -- prod text rollback [version id]         # the version before this one, or one it lists
```

- The first line of a saved file, `savedFrom`, names the version it came from. If someone has published there since, publishing the file stops and writes nothing: get the text again and redo the change.
- A rollback publishes the earlier text as a new version, so running it twice returns to the version you just left.
- To return to the built-in text, save it with `npm run site -- prod text defaults ~/defaults.json` and publish that file.

## Migrations

A person runs prod migrations by hand before a deploy, from a clean worktree of the merged `origin/main`. deploy.sh refuses while any are pending.

```bash
git fetch origin main
w="$(mktemp -d)/src" && git worktree add --detach "$w" origin/main && cd "$w" && npm ci --silent
url="$(aws ssm get-parameter --name /$REGION_NAME/$REGION_ENV/DATABASE_URL_UNPOOLED --with-decryption --query Parameter.Value --output text)"
DATABASE_URL_UNPOOLED="$url" npm run db:pending    # lists what will apply
DATABASE_URL_UNPOOLED="$url" npm run db:migrate
DATABASE_URL_UNPOOLED="$url" npm run db:pending    # "No pending migrations on <host>."
unset url
cd - && git worktree remove --force "$w"
```

## Secrets

Secrets live in SSM Parameter Store under `/$REGION_NAME/$REGION_ENV/`. A person writes them, and no value goes into chat, a PR, Slack, a log or this repo.

| Name | Loaded by the web Lambda |
|---|---|
| `DATABASE_URL`, `BETTER_AUTH_SECRET`, `CRON_SECRET`, `OPS_SECRET`, `SENDGRID_API_KEY`, `SENDGRID_FROM_EMAIL`, `GOOGLE_SA_JSON` | Yes. These are `ssm_required` in `infra/stack/main.tf`: without one, the app does not start |
| `FLAGS` | Yes, if it exists. Not a secret (see "Feature flags") |
| `DATABASE_URL_UNPOOLED`, `BACKUP_DATABASE_URL` | No |

The nightly backup reads `BACKUP_DATABASE_URL` and `OPS_SECRET` at each run. To change a parameter without the value reaching shell history, then make the app read it:

```bash
read -rs v    # paste the value; nothing echoes
aws ssm put-parameter --name /$REGION_NAME/$REGION_ENV/<NAME> --type SecureString --overwrite --value "$v" --query Version --output text
unset v
npm run site -- prod restart
```

## Alerts

Alarms and the budget notify the SNS topic `$APP-alerts`. Each person subscribes their own address by hand, so no address is in this repo:

```bash
topic="$(aws sns list-topics --query "Topics[?ends_with(TopicArn, ':$APP-alerts')].TopicArn | [0]" --output text)"
read -r addr     # your own email address
aws sns subscribe --topic-arn "$topic" --protocol email --notification-endpoint "$addr" --query SubscriptionArn --output text
unset addr       # click the confirmation link in the email, then:
aws sns publish --topic-arn "$topic" --subject "Alert test" --message "Test of the prod alert topic." --query MessageId --output text
```

- `$APP-sheet-failed` watches the Google Sheet copy (see "The Google Sheet").
- `$APP-lambda-trouble` watches app throttles and errors, cron caller throttles and errors, and Scheduler target errors and dropped invocations.
- The budget watches the whole account's monthly cost against the `budget` limit in `stack.tfvars.json`: 80% spent, or 100% forecast.

## Rollback

For a bad deploy, at any time. Both hostnames stay up. If the last good version is older than the Google Sheet copy, disable the `$APP-sheet` schedule too. Find the last good version with `status`, then:

```bash
npm run site -- prod rollback <version>
```

It holds the deploy lock, and on prod a person types the site's name back. Old static chunks and pictures are still in S3, and each version holds its own `public/`.

If only a region file is bad, deploy the earlier files with the same code: `npm run site -- prod deploy --config <pin id>`, with the pin from the version list. Then push the good files again, or the next deploy brings the bad one back.

After a bad code change, revert it on `main` by PR before the next deploy.

## An old address

`redirect_domains` in `stack.tfvars.json` lists addresses that answer 301 to `domain`, keeping the path. Their DNS records are yours: point them at the same CloudFront distribution by hand, and keep the change batch that undoes it. Terraform does not manage them.
