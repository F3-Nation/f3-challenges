---
name: site
description: Runs the common jobs of a region's live site - status, logs, changing the site text, clearing the cache, rolling back a bad deploy, restarting, feature flags, the region's files, deploying, renaming a PAX. Use when asked to change wording or pictures on the site, check whether it is up, fix a PAX's name, or undo a change.
---

# Site

Every job is `npm run site -- <staging|prod> <command>`. Run it with no command for the list. It needs `AWS_PROFILE` and `REGION_CONFIG`; if either is unset, ask for it, and never guess one from another project.

1. Run `status` first, and again after any change.
2. Change staging before prod, when the region has a staging site. Show the person what will change.
3. Prod text and rollbacks refuse to run without a person at a terminal. Give the person the exact command to run, and do not work around the question.
4. Deploy to prod only when the person asked for that deploy.
5. Never print or read a secret, and never put a PAX's name in site text or in this repo.

To change text on prod: `prod text get <new file outside the repo>`, edit it, then publish that same file to staging, and to prod after a look. A file saved from staging gets no check against prod. If it says the text changed after you saved, get it again into a new file and redo the edit.

To rename a PAX, a person runs `prod rename` and types the names. Or request a phone approval of the exact names and run that: "Rename a PAX" in `docs/runbook.md`.

To change a picture or the region's names: `files pull <new folder outside the repo>`, edit, `files push <folder>`, then `deploy`. `docs/region-files.md` has every file and size.

Migrations, the roster, seasons, organizers, secrets and restores are not here: follow `docs/runbook.md`.
