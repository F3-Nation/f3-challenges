# The region's files

A region writes three files and some images. They hold everything that is yours: names, dates, ids, scorecard lines, AWS names. The repo tracks only a made-up example (F3 Trailhead) in `region/` and `public/region/`. Yours live in your private S3 bucket under `config/<env>/` and are built into each deploy (`docs/new-region.md`).

```
region.json         names, words, F3 ids, how PAX log
season.json         dates, tiers, scorecard lines, awards
stack.tfvars.json   AWS names, domain, switches
public/             images and videos
```

`<env>` is `staging` or `prod`. The files are strict: a misspelled key, a missing field or a wrong date stops with one line that names the file, the field and what to do. Check a folder at any time, with no AWS access:

```bash
npx tsx scripts/region/config.ts check ~/region-prod
```

The example files carry `"example": true`. A deploy refuses files that still have it. Remove the key from yours.

## region.json

| Field | What it is |
|---|---|
| `version` | `1` |
| `region` | Your region's name, as shown to PAX: `F3 Trailhead` |
| `challenge` | The challenge's name: `Winter Grind` |
| `shortName` | A short form for tight places, up to 30 characters |
| `title` | The page title: `F3 Winter Grind Challenge 2027` |
| `appName` | The name of the installed app on a phone, up to 60 characters |
| `description` | One line for link previews, up to 240 characters |
| `timezone` | An IANA time zone, such as `America/New_York`. Days roll over at midnight here |
| `logging.mode` | `app` (PAX log in the app) or `form` (PAX are sent to a form) |
| `logging.formUrl` | The form's `https://` link, or `null`. Needed for `form`, and kept ready as a fallback for `app` |
| `f3` | `null` to skip F3 Nation data, or the object below |
| `f3.regionOrgId` | Your region's id in F3 Nation's system, a whole number. Ask F3 Nation |
| `f3.client` | Lowercase words and dashes that name this app to F3 Nation, such as `winter-grind` |
| `f3.blackOpsNames`, `f3.outpostNames` | Names F3 Nation uses for black ops and outpost events, lowercase |
| `slackChannel` | `#` and the channel name, or `null` |
| `prize` | The prize, in a few words, or `null` |
| `logo` | The viewBox of `public/logo.svg`, and where the wing (the three Bronze, Silver and Gold bars) sits beside it. `withWing` has its own `viewBox`, an `x` and `y` for the wing, and a `scale` |
| `opening` | The pixel `width` and `height` of `public/opening.jpg` |
| `copy` | Optional. Text that replaces the app's built-in words, by name, such as `home.headline`. The names are in `app/lib/site-copy.ts`. A name the app does not have is refused. Each string is one line of plain text, up to 240 characters |

Example, from the repo's `region/region.json`:

```json
{
  "version": 1,
  "region": "F3 Trailhead",
  "challenge": "Winter Grind",
  "shortName": "Winter Grind",
  "title": "F3 Winter Grind Challenge 2027",
  "appName": "F3 Winter Grind Challenge",
  "description": "F3 Trailhead's Winter Grind challenge, January 4 to March 28. PAX log with a personal link.",
  "timezone": "America/New_York",
  "logging": { "mode": "app", "formUrl": null },
  "f3": { "regionOrgId": 99999999, "client": "winter-grind", "blackOpsNames": ["black ops"], "outpostNames": ["outpost"] },
  "slackChannel": "#winter_grind",
  "prize": "Winter Grind patch",
  "logo": { "viewBox": "0 0 200 300", "withWing": { "viewBox": "0 0 320 300", "x": 190, "y": 90, "scale": 0.6 } },
  "opening": { "width": 1024, "height": 1536 },
  "copy": { "home": { "headline": "Opens January 4" } }
}
```

## Images

All in `public/`, with these exact names. The check reads each one: the kind of file, and the size in pixels where one is fixed. `public/region/` has a made-up example of each, apart from the videos.

| File | What | Where it shows |
|---|---|---|
| `logo.svg` | The logo, matching `logo.viewBox` | On the app's pages, alone or beside the wing that fills with points |
| `opening.jpg` | The picture on the front page, `opening.width` by `opening.height` | On a dark page, up to 320 wide. It stands in for the title, so put the challenge's name in it |
| `og-image.jpg` | The link preview, 1200 by 630 | In a chat, when someone shares a link |
| `icon-192x192.png`, `icon-384x384.png`, `icon-512x512.png` | The installed app's icons, square | On Android, which may crop them to a circle. Keep the art in the middle 80% and fill the background |
| `apple-touch-icon.png` (180), `apple-touch-icon-120x120.png`, `apple-touch-icon-152x152.png`, `apple-touch-icon-167x167.png` | iPhone and iPad icons | On the home screen, with the corners rounded for you |
| `favicon.ico` | The browser tab icon | In a browser tab, very small |
| `install-ios.mp4` (720 by 1710), `install-android.mp4` (720 by 1744) | Optional short screen recordings, up to 5 MB each | On the install page, muted and on a loop. Leave one out and the page shows only the steps |

Use art you have the right to use. The F3 name and marks are not covered by this repo's license.

## season.json

| Field | What it is |
|---|---|
| `version` | `1` |
| `season.id` | Lowercase letters, digits and dashes: `winter-2027`. It is the season's key in the database |
| `season.name` | Shown to PAX |
| `season.startsOn`, `season.endsOn` | `YYYY-MM-DD`. The last day that counts is `endsOn` |
| `season.timezone` | An IANA time zone |
| `season.graceDays` | Days after `endsOn` that PAX can still log, 0 to 60 |
| `season.isPublic` | `true` shows the season to everyone. Seasons may not overlap |
| `season.tiers` | Exactly three, in rising points: a `name` and the `points` to reach it. The logo's wing has three bars |
| `rulesFrom` | The day the rules start, inside the season |
| `lines` | The scorecard, one object per line (below). At least one |

A line:

| Field | What it is |
|---|---|
| `slug` | Lowercase letters, digits, single dashes. Unique |
| `name` | Shown to PAX. Unique |
| `hint` | One line of help. Optional |
| `section` | `core` (on the main list) or `special` (the default) |
| `kind` | `claim` (a PAX taps it, the default), `counter` (a running total toward a target) or `award` (given by an organizer, or worked out from posts) |
| `status` | `published` (the default) or `draft` (organizers see it, PAX do not) |
| `aoKind` | `any_post` or `outpost` if PAX pick an AO for this line, else `null` |
| `isPost` | `true` if it counts as a post at an AO |
| `noteRequired` | `true` if the PAX must add a note |
| `unit` | A counter's unit, such as `steps`. Only on a counter. The most that counts each day is set on the Specials page, not here |
| `startsOn`, `endsOn` | Optional dates, both or neither, inside the season |
| `rule` | `points`, how many times (`capCount`) per `capPeriod` (`day`, `week`, `month` or `season`), `perAo` to count each AO on its own, `seasonCap` for a limit across the season, and `target` for a counter (required on a counter, refused on anything else). A published line needs a rule |
| `award` | Optional, on a `kind: "award"` line: what an automatic award looks for (below) |

Lines are loaded into the database once, by a person (`docs/new-region.md`, Load the season). Loading only adds. After that, an organizer edits a live line on the Specials page, and the file is not read again. Weight tracking on a one-tap line is set there too, under More options, not in this file.

Example, a line that is tapped once a day for 2 points:

```json
{ "slug": "second-f", "name": "2ndF coffee", "section": "core",
  "rule": { "points": 2, "capCount": 1, "capPeriod": "day" } }
```

With attendance credits on, backblasts credit the first core post line, the Outpost line and the claim with the slug `q` (`docs/runbook.md`, Attendance credits).

## Awards

An award line has `"kind": "award"`, a `rule` for its points, and optionally an `award` object that says how the app finds a PAX who earned it. Without `award`, an organizer gives it by hand. There are three patterns. All of them look at a PAX's posts, which are the lines marked `isPost`.

Today the app pays awards automatically only on the lines with the slugs `six-pack`, `gauntlet` and `gauntlet-modified`: a post on each of Monday to Saturday in a week, a post at every AO on the month's list, and the same at any time in the season. An `award` object on any other slug is checked and stored, but nothing reads it yet. The checks below already apply, so a file written now stays valid when the app starts to read them.

**Days.** A PAX posted on enough different days of a week, month or season. `weekdays` lists which days count (0 for Sunday to 6 for Saturday), and `need` is how many different ones.

```json
{ "slug": "early-bird", "name": "Early Bird, 5 weekday posts in a week", "kind": "award",
  "rule": { "points": 5, "capCount": 1, "capPeriod": "week", "seasonCap": 2 },
  "award": { "label": "Early Bird", "kind": "days", "period": "week", "weekdays": [1, 2, 3, 4, 5], "need": 5 } }
```

**AOs.** A PAX posted at every AO that counts, within a month or the season (`period` is `month` or `season`). `replaces` names a bigger award that is not paid on top of this one. Both must pay once a season, and a replaced award cannot itself replace another.

```json
{ "slug": "trail-tour", "name": "Trail Tour, every AO in 1 month", "kind": "award",
  "rule": { "points": 10, "capCount": 1, "capPeriod": "season" },
  "award": { "label": "Trail Tour", "kind": "aos", "period": "month", "replaces": "grand-tour" } }
```

**Count.** A PAX has enough credits on one claim line. `line` is the slug of that line, which must be a claim (not a counter or another award), and `need` is how many.

```json
{ "slug": "fng-five", "name": "Five first-timers", "kind": "award",
  "rule": { "points": 10, "capCount": 1, "capPeriod": "season" },
  "award": { "label": "Five first-timers", "kind": "count", "period": "season", "line": "fng", "need": 5 } }
```

## stack.tfvars.json

The AWS side. One file for each of staging and prod, and only this file may differ between them.

| Field | What it is |
|---|---|
| `name` | 3 to 20 lowercase letters, digits and dashes, starting with a letter. Names every AWS resource: `<name>-<env>` |
| `env` | `staging` or `prod` |
| `production` | `true` for the real site: it adds the backup, the daily attendance call, alarms and alerts. `false` for staging |
| `account_id` | The 12-digit AWS account. Every script compares it with the account you are signed in to |
| `domain` | The site's address, such as `challenges.example.com`. It must be the zone's name or under it |
| `zone_name` | The Route 53 zone that holds it, such as `example.com` |
| `redirect_domains` | Old addresses that answer 301 to `domain`. `[]` for none |
| `attendance_source` | `""` (no attendance data), `bigquery` or `api` |
| `send_email` | `true` to email organizer sign-in codes with SendGrid. `false` prints the code in the Lambda log |
| `budget` | `null`, or a `name` and a monthly `limit` in dollars as text, such as `"20"`. Alerts at 80% spent and 100% forecast |
| `sheet_id` | Optional. The long id in a Google Sheet's address. The Sheet then holds a read-only copy of the ledger (`docs/runbook.md`, The Google Sheet). It is here and not in `region.json` because that file is built into the public JavaScript |
| `disposable` | `true` lets the assets bucket be emptied and deleted on destroy. Keep `false` for a real site |

Example for a staging site:

```json
{
  "name": "trailhead", "env": "staging", "production": false, "account_id": "123456789012",
  "domain": "staging.challenges.example.com", "zone_name": "example.com",
  "redirect_domains": [], "attendance_source": "", "send_email": false,
  "budget": null, "disposable": true
}
```

## The secrets that go with it

The names the app reads from SSM Parameter Store are in `docs/runbook.md`, Secrets, and which ones your switches require is in `infra/stack/main.tf` (`ssm_required`). None of them is in a file.
