# F3 Challenges

A points tracker for an F3 region's challenge, which any region can run on its own AWS account with no code changes. To run one, start with `docs/new-region.md`; every file a region writes is in `docs/region-files.md`.

Start with `AGENTS.md` (principles and what enforces them), `DESIGN.md` (look and behavior) and `docs/runbook.md` (operating procedures).

PAX log a workout or a special, and every point is a row in an append-only Postgres ledger. Undo and corrections add rows. Nothing is rewritten or deleted.

PAX log from a personal link, organizers have their own sign-in, and anyone without a link sees only the front page, the scorecard and the pages to sign in.

## Setup

Needs Node 22 with npm 10 or later, and Docker. `tests/backup.test.ts` runs the backup and recovery scripts with Postgres 18 tools: the machine's own if they are version 18 (CI installs `postgresql-client-18`), otherwise the `postgres:18` image beside the `f3-challenges-db` container. Backups and recovery are in `docs/runbook.md`.

```bash
npm ci
npm run db:local:up      # Postgres 18 on localhost:5432, from docker-compose.yml
npm run db:migrate       # apply db/migrations
npm run seed:scorecard   # the example season, scorecard lines and rules
npm run dev
```

The checkout shows a made-up region, F3 Trailhead, from `region/` and `public/region/`. A region keeps its own files in a private S3 bucket in its own AWS account, and a deploy builds them in (`docs/new-region.md`, `docs/runbook.md`, The region's files). Fork or clone a release tag to run your own; `CHANGE.md` names who approves changes to this repo, so a fork replaces it.

Local work needs no settings file: `db/url.ts` falls back to the Docker database whenever `NODE_ENV` is not production. `.env.example` lists every variable the app will use. Real values live in SSM Parameter Store (see `docs/runbook.md`, Secrets), never in this repo.

## Fake data

`f3_challenges` holds the example season, and seasons may not overlap, so fake data lives in its own database, `f3_challenges_fake`, in the same container. `seed:fake` refuses any database that holds a season it did not make, and writes nothing.

```bash
npm run db:fake:setup    # create f3_challenges_fake in f3-challenges-db and migrate it (safe to rerun)
FAKE=postgresql://postgres:postgres@localhost:5432/f3_challenges_fake
DATABASE_URL=$FAKE npm run seed:fake                          # a season around today
DATABASE_URL=$FAKE npm run seed:fake -- --starts 2026-12-28   # or one that opens that day
DATABASE_URL=$FAKE npm run dev
```

## Scripts

| Script | What it does |
|---|---|
| `npm run check` | Type check, lint, tests, PAX data guard and build. Needs `npm run db:local:up` first. This is what CI runs. |
| `npm run test:e2e` | Browser tests in Chromium and WebKit at 390 px, on a production build. Run `npx playwright install chromium webkit` once. Each run makes its own fake databases, drops them at the end, and starts `next start` on a free port (`E2E_PORT` to pick one). One run at a time in a checkout, because runs share `.next`. |
| `npm test` | Vitest. Each run builds its own database from the real migrations and drops it at the end, so checkouts can test at the same time; only the backup tests wait their turn. `TEST_DATABASE_URL` names one to rebuild and keep instead, and it must be local and named `*_test`. |
| `npm run db:generate` | Write a migration from `db/schema.ts`. Migrations only add. |
| `npm run db:migrate` | Apply migrations to `DATABASE_URL_UNPOOLED`, or `DATABASE_URL`, or the local database. It does not ask for the host. Prod migrations are run by a person before a deploy; see `docs/runbook.md`, Migrations. |
| `npm run seed:scorecard` | Load the example season into the local database. `-- --file season.json` loads a region's own, into the database `DATABASE_URL` names. It only adds: what is already there stays, and any difference from the file is printed. `-- --season pilot --from 2026-12-27 --to 2026-12-30` loads the same lines as a hidden pilot season. |
| `npm run import:aos` | Needs the region's own files (`docs/runbook.md`, Scripts that need the region's files). Add AOs from the public workout list, then fill each AO's meeting days from the public event list, only where none are set. No key is needed, but private AOs are found only when `F3_NATION_API_KEY` is set, and an organizer sets their days. An AO added by hand under the same name gets its F3 id, so its attendance counts. Run it again any time: it never changes days an organizer set. |
| `npm run organizer:add` | Add an organizer to the sign-in list. It asks for a name and an email on the keyboard, so the address stays out of shell history. A person runs it, and it asks for the host before writing to anything but localhost. |
| `npm run import:form -- /path/to/rows.csv` | Credit the rows of a Google Form export as source `form`. The file must be outside the repo. A second run adds nothing, and rows it cannot match are printed. See `docs/runbook.md`. |
| `npm run void:run -- --actor system:attendance --since <time>` | Take back what the attendance sync credited since a time with an offset, such as `2027-01-08T20:00:00-06:00`. A person runs it, with the attendance mode off or shadow, and types the count to confirm. See `docs/runbook.md`, Attendance credits. |
| `npm run seed:fake` | 12 invented PAX with recent logs, in a fake-only database (see Fake data). `-- --starts 2026-12-28` makes a fake season that opens that day. `--file season.json` uses another scorecard than the example's. |
| `npm run db:fake:setup` | Create and migrate the local `f3_challenges_fake` database. |
| `npm run db:local:up` / `db:local:down` | Start or stop the local database. |

The seed and import scripts stop on an unknown flag or a bad date with one line. A seed or import that writes to a database other than localhost prints the host and asks for it to be typed back. Only a person runs those, in their own terminal.

## Release checks and screenshots

`CHANGE.md` sets up two [Change Fabric](https://github.com/change-fabric) tools that run on your machine, not in CI. They need its toolkit (v0.78.0 or later), Docker and `npm run db:local:up`.

```bash
ruby ~/.claude/cf/bin/change_run.rb all                     # accessibility, layout, light load and a passive ZAP scan
ruby ~/.claude/cf/bin/change_screenshot.rb --no-upload      # before and after pictures, in cf-screenshots/
```

Both start the app with `scripts/cf-boot.ts`: a production build on port 3231, with its own fake database, `f3_challenges_cf_3231`. It refuses to start in a checkout that holds settings files, so run them from a worktree. A commit that changes `boot.up` or `boot.down` needs a phone approval first: `ruby ~/.claude/cf/bin/change_approve.rb <sha> --remote`.

`change_screenshot.rb` starts the older commit the same way. If that commit has no `scripts/cf-boot.ts`, copy the file into a worktree of it, start it there on another port, and point the tool at it:

```bash
CF_BOOT_PORT=3241 npx tsx scripts/cf-boot.ts up             # in the older worktree, after npm ci
ruby ~/.claude/cf/bin/change_screenshot.rb --no-upload --base-url http://host.docker.internal:3241
CF_BOOT_PORT=3241 npx tsx scripts/cf-boot.ts down           # in the older worktree
```

## Organizers

Organizers sign in at `/organizer/sign-in` with an emailed code. A row in the `user` table is the allowlist: an address that is not there gets the same "a code is on its way" answer and no email. The code is emailed only when `SEND_EMAIL=1` (prod); anywhere else it is printed in the server log, so local work needs no mail account.

```bash
npm run organizer:add        # type a name, then an address such as you@example.com
npm run dev                  # sign in at http://localhost:3000/organizer/sign-in, read the code in this terminal
```

Every organizer page and every organizer action calls `requireOrganizer()` itself. Add PAX (`/organizer/pax/new`) imports names and shows each personal link once. "Make a new link" on a PAX's page, or "New link" in the signed-out list, ends the old link and signs out every phone that used it.

## The ledger

- `ledger_entry` and `activity_rule` refuse UPDATE, DELETE and TRUNCATE in the database itself.
- Points are copied onto each row when it is written, so a later rule change cannot move them.
- Undo is a `void` row that the database builds from the original, so it cancels exactly one row, once.
- A PAX's total is `sum(points)`. No total is stored.

## PAX data

This repo is public. Never commit or paste a PAX name, note, email, personal link, export or roster, and never put a secret in a file. Seeds and tests use invented names. `scripts/check-no-pax-data.sh` runs in `npm run check` and in CI, and fails on data files and on text that looks like a key, link or personal email. It scans tracked files only and knows a few email domains, so it is a backstop: each PR still needs a read for PAX data. `scripts/check-generic.sh` fails if the example region's files or the MIT license are replaced, or a picture is tracked outside the example's folder: a region's own values live only in its bucket.

## License

The code is under the [MIT License](LICENSE). The F3 name and marks are not covered by it, and neither is any region's own name, logos or artwork: each region brings its own.
