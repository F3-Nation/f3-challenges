# AGENTS.md

Principles for anyone, person or agent, changing this repo. Each one names what enforces it. If a rule has no check, add the check or drop the rule.

## Principles

1. **No PAX data, no secrets.** The repo is public. Invented names only. Enforced by `scripts/check-no-pax-data.sh` in `npm run check` and CI, plus a read of every PR.
2. **Write for any region.** This is a public, MIT-licensed app that any F3 region can run. A region's own names, domains, ids and art live in its private bucket (`docs/region-files.md`), and the tree holds only the made-up F3 Trailhead. `scripts/check-generic.sh` checks the structure and the license. For words and pictures, whoever reviews a PR asks: would this be right for another region?
3. **The ledger only grows.** Points are rows; undo and corrections add rows. Enforced by database triggers on `ledger_entry` and `activity_rule`, and `tests/`.
4. **Migrations only add.** Generate from `db/schema.ts` with `npm run db:generate`. Enforced by `drizzle-kit check` in CI.
5. **A person writes to shared databases.** Seeds and imports aimed past localhost ask for the host to be typed back at a terminal. Adding an organizer and renaming a PAX also take a phone approval from an approver in `CHANGE.md`, and write only what the approved text says. Enforced by `db/non-prod-guard.ts` and `db/phone-approval.ts`. Do not script around it.
6. **Colors come from tokens.** See `DESIGN.md`. Enforced by `scripts/check-no-raw-colors.sh`.
7. **Green before merge.** `npm run check` and `npm run test:e2e` are what CI runs. Run them locally first.
8. **Change policy lives in `CHANGE.md`.** Phone approvals verify against its pins on `main`.
9. **Docs state principles, not history.** Keep `README.md` (setup), `DESIGN.md` (look), `docs/runbook.md` (procedures), `docs/new-region.md` (the guide) and `docs/region-files.md` (the files) short and current. Dated notes and incident stories go in PRs, not files.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes: APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev`; verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
