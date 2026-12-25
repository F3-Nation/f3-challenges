# Run the challenge for your region

This is the guide for a region that wants its own site, on its own AWS account, with no code changes. You write three files and some images, put them in a private bucket, and deploy. The people who read this are an F3 region's techs. Every command is in this repo, and every file is explained in `docs/region-files.md`. Day-to-day procedures are in `docs/runbook.md`.

Nothing here is specific to one region. The names below (`trailhead`, `example.com`) are made up, and you replace them.

## What you need

| You need | Notes |
|---|---|
| An AWS account of your own | The site, the backups and your files live in it. Use the single sign-on profile you already have, or make one with `aws configure sso` |
| A domain whose zone is in Route 53, in that same account | The zone must be in the same account. A subdomain of a zone you already have, such as `challenges.example.com`, costs nothing more |
| A Postgres 18 database | Neon's free plan has been enough to try it. Check its limits for a real season. You need a pooled and a direct address |
| A GitHub account | Fork this repo, so your deploys build your own `main` |
| On your computer | Node 22 with npm 10 or later, Docker, git, the AWS CLI v2, Terraform 1.10 or later, `jq` |
| SendGrid (optional) | For emailing organizer sign-in codes. Check its current plans |
| F3 Nation data (optional) | Attendance from F3 Nation. Ask F3 Nation for your own access. See below |

Cost, as an estimate: about $3 to $8 a month for AWS, before the domain. The database, SendGrid and the domain are separate, so check their current plans yourself.

What is optional, and what happens without it:

- **Attendance data.** Without it (`attendance_source` is `""`), PAX log their own posts, and the app does not compare them with F3 Nation's records.
- **Email.** Without it (`send_email` is `false`), organizer sign-in codes print in the Lambda's log. That works for a small team and is awkward for a large one.
- **A staging site.** It costs little, and it is the right place to try a change. You can skip it at first. Everything below says `prod`; for staging, say `staging`.

A real season needs the backup. It runs on a production site only (`production` is `true`), every night, and the site reports unhealthy until one has finished.

## 1. Get the code

Fork the repo on GitHub and clone your fork at a release tag, so you start from a tested point:

```bash
git clone https://github.com/<you>/f3-challenges.git
cd f3-challenges
git checkout -B main v1.0.0     # or the newest release tag
git push --force origin main     # only on a fork you just made
```

`CHANGE.md` names the two people who approve changes to this repo. It is about the project, not a region. Replace it with your own policy, or delete it and `.github` rules you do not use.

Read every pull request you merge for PAX data (names, emails, links, exports). The repo is public, and `scripts/check-no-pax-data.sh` is only a backstop.

## 2. Try the example on your computer

```bash
npm ci
npm run db:local:up
npm run db:migrate
npm run seed:scorecard
npm run dev
```

You see a made-up region, F3 Trailhead. It needs no AWS account. Press on until the app runs here, because everything else changes only your files.

## 3. Write your files

Copy the example into a folder outside the repo, then edit each file (`docs/region-files.md` explains every field):

```bash
mkdir -p ~/region-prod/public
cp region/region.json region/season.json region/stack.tfvars.json ~/region-prod/
cp public/region/* ~/region-prod/public/
```

- `region.json`: your region, the challenge's name, time zone, how PAX log, your F3 Nation ids if you have them. Delete the `"example": true` line.
- `season.json`: the dates, the three tiers and the scorecard lines. Delete `"example": true`.
- `stack.tfvars.json`: your AWS account, domain and zone, and the switches. Set `env` to `prod` and `production` to `true`.
- `public/`: replace every image with your own art.

Check the folder as often as you like. It needs no AWS access:

```bash
npx tsx scripts/region/config.ts check ~/region-prod
```

To see your own files in the app on your computer, use a throwaway worktree (see `docs/runbook.md`, The region's files).

## 4. Make the bucket

One private bucket holds your files and Terraform's state. It is versioned, encrypted and closed to the public. Pick a globally unique name, and put your account number in it:

```bash
export AWS_PROFILE=<your profile>
aws sso login
bash scripts/region/bootstrap.sh <name>-tfstate-<account id>
```

Put these two lines in a file outside the repo, such as `~/.config/f3-challenges/deploy.sh`, and source it in every terminal. No script has a default for either:

```bash
export AWS_PROFILE=<your profile>
export REGION_CONFIG=s3://<name>-tfstate-<account id>/config
```

The AWS region is always us-east-1, because CloudFront's certificates must be there.

## 5. Push your files

```bash
npx tsx scripts/region/config.ts push prod ~/region-prod
```

It checks the files, compares the account you are signed in to with `stack.tfvars.json`, shows each change and uploads them. Nothing on a site changes until a deploy. To get them back later, `pull prod <new folder>`. An upload is refused if someone else changed a file since you pulled.

## 6. The Route 53 zone

The zone named in `zone_name` must already exist in this account. Terraform adds the certificate's validation records and the site's address to it. If your domain is registered elsewhere, create the zone in Route 53 and point the registrar's name servers at it. You can see its name servers with `aws route53 list-hosted-zones`.

## 7. The secrets

Secrets live in SSM Parameter Store under `/<name>/prod/`, written by a person. No value goes into chat, a pull request or a file in the repo. The names are in `docs/runbook.md`, Secrets. For each, paste the value when asked, so it stays out of your shell history:

```bash
read -rs v
aws ssm put-parameter --region us-east-1 --name /<name>/prod/<NAME> --type SecureString --value "$v"
unset v
```

The ones every production site needs: `DATABASE_URL` (pooled), `BETTER_AUTH_SECRET` (a long random string), `CRON_SECRET` and `OPS_SECRET` (long random strings), and `DATABASE_URL_UNPOOLED` (the direct address, used for migrations). Add `SENDGRID_API_KEY` and `SENDGRID_FROM_EMAIL` if `send_email` is `true`, and `GOOGLE_SA_JSON` or `F3_NATION_API_KEY` for attendance. Without one the app does not start, and the deploy tells you which.

## 8. Migrate the database

A person does this, and it is never scripted around. Use the direct address:

```bash
export DATABASE_URL_UNPOOLED="$(aws ssm get-parameter --region us-east-1 --name /<name>/prod/DATABASE_URL_UNPOOLED --with-decryption --query Parameter.Value --output text)"
npm run db:pending       # lists what will apply
npm run db:migrate
unset DATABASE_URL_UNPOOLED
```

## 9. Deploy

```bash
bash scripts/deploy.sh prod
```

It builds `origin/main` of your clone (so push your fork first), in a clean worktree, with your files over the example. It takes a lock, saves a copy of the Terraform state, saves a plan, stops if the plan would delete or replace anything, and asks you to type yes. On the first run the plan only adds. Then it uploads the site, publishes the code, and waits for `/api/health` to answer.

If the site says it is unhealthy right after, that is the backup: see "The backup role" below.

## 10. Load the season

The scorecard is loaded into the database once, by a person, from the same file that was deployed:

```bash
export DATABASE_URL="$(aws ssm get-parameter --region us-east-1 --name /<name>/prod/DATABASE_URL --with-decryption --query Parameter.Value --output text)"
npx tsx scripts/region/config.ts pull prod ~/region-load      # a new folder
npm run seed:scorecard -- --file ~/region-load/season.json
```

It prints the database and the lines, then asks you to type the host back. It only adds, so running it again adds nothing. An organizer edits a live line afterward on the page. `docs/runbook.md`, Loading the season, has the details.

## 11. Add an organizer

```bash
npm run organizer:add        # a name, then an address
```

Run it with `DATABASE_URL` set as above. It asks for the host before it writes. The address goes on the sign-in list. Organizers sign in at `/organizer/sign-in` with an emailed code. Without email, the code is in the Lambda's log (`/aws/lambda/<name>-prod`).

## 12. Add the AOs

Organizers add AOs on their pages. To fill them from F3 Nation's public workout list instead, run `npm run import:aos` from a throwaway worktree that holds your files (`docs/runbook.md`, Scripts that need the region's files). It sets each AO's meeting days. An organizer fixes anything it got wrong.

## 13. The roster

Organizers add PAX one at a time ("Add PAX"), and each gets a personal link shown once. To start a season with a roster from F3 Nation's attendance, see `docs/runbook.md`, Building the roster. Both files it makes hold PAX names, so keep them outside the repo and delete them after.

## 14. Alerts

Production sends alarms and budget notices to an SNS topic. Each person subscribes their own address by hand (`docs/runbook.md`, Alerts), so no address is in the repo.

## 15. The backup role

The nightly backup reads the database through a read-only role. The database owner makes it once, and saves its address in SSM as `BACKUP_DATABASE_URL` (`docs/runbook.md`, Making the backup role). Then start one by hand and wait for its last line, "The app knows":

```bash
aws codebuild start-build --project-name <name>-prod-backup --query build.id --output text
aws logs tail /aws/codebuild/<name>-prod-backup --since 5m --follow
```

Restoring from a backup is in `docs/runbook.md`, Restore after data loss.

## 16. Watch it

Set the repository variable `HEALTH_URL` on your fork (Settings, Secrets and variables, Actions, Variables) to `https://<your domain>/api/health`. `.github/workflows/health.yml` then checks the site every 6 hours. While the variable is empty, it does nothing.

## Taking updates

Add this repo as a remote, read what changed, and merge a release tag into your `main`:

```bash
git remote add upstream https://github.com/F3-Nation/f3-challenges.git
git fetch upstream --tags
git merge <release tag>
```

Your files are in your bucket, so a merge does not touch them. Run `npm run check`, then `bash scripts/deploy.sh staging` if you have a staging site, and `bash scripts/deploy.sh prod`. The release notes say when a Terraform plan is expected to be empty and when migrations are pending (`docs/runbook.md`, Migrations). Run those before the deploy.

## Rolling back

The deploy's last lines and the Lambda's version list show what is live. To go back to the earlier code, or to earlier files, follow `docs/runbook.md`, Rollback. Your bucket keeps every earlier version of your files.

## Taking the site down

Copy your last backup out of the backup bucket first, to somewhere outside AWS. Then, from the pulled files and the same pinned folder a deploy uses, run Terraform's destroy against `infra/stack`. Two things stop it on purpose: the backup bucket has `prevent_destroy`, and the assets bucket is emptied only when `disposable` is `true`. Edit them in your fork when you mean to. Delete the SSM parameters, the state bucket and the Route 53 records last. Deleting a database is your own decision, and this repo never does it for you.
