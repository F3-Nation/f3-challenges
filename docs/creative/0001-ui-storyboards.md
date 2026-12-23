---
status: accepted
date: 2026-12-23
applies_to: [ui]
working_dir: ~/.claude/cf/imagine/f3-challenges/ui-storyboards
options: 3
rounds: 2
design_md: promote
design_md_reason: New palette, type, tier mark, menu and modules replace the current look
---
# 0001 - Iron Clad becomes three tabs in crest steel

## Status
accepted

## Context
Iron Clad was built fast. The log is 18 equal rows, about 2,500 px tall on a phone, with an accent button on most of them. My page is thin. Organizers have five tabs and no home. PAX use it one-handed before dawn; two or three volunteers run it. Read: AGENTS.md, DESIGN.md, app/theme.css, db/scorecard-2027.ts, the log, My page, organizer and board code, the running app at 390 and 1280 px, and the 2027 crest.

Decided by Conner on 12.23.26: signed-in PAX can see each other's full activity. This replaces the older rule that a PAX sees only their own history and is never compared with others. The public board still shows name, points and tier only.

## Options considered
- **Three Tabs.** One screen per question, with Log, Board and Me in a bottom bar. Not a dashboard of cards, and nothing behind a hamburger.
- **Logbook.** Each day is a page that holds logging, history and undo. Not cream paper with a serif, and not a calendar app.
- **One Screen.** Your place on the board with a docked log button, no menu, panels that slide up. Not neon on black, and not a podium.

## Decision
Structure from Three Tabs. Week strip from Logbook. Look from One Screen. The organizer home opens on what needs attention.

The critic rounds changed this much: Undo left the spot just tapped; the tier bars became the crest's own wing, joined to the crest; the plate stays black in both themes; comparison lives on Board only; states were added for no AO yet, a failed save, 0 points, and a day already logged elsewhere.

## Rejected
- Logbook structure: the page idea helps organizers and the board least.
- One Screen structure: it hides options and opens on rank, which is hard on PAX who are behind.
- Slate and burnt orange: generic, and unrelated to the crest.
- A Mark done date step and Change day: the ledger only adds rows, and one tap plus Undo is enough.

## Production plan
- Menu: Log, Board, Me. Bottom bar on a phone, left rail from 1024 px. [proposal]
- At most one solid button on a screen. [evidence: DESIGN.md#principles]
- Palette: neutral steel, black plate in both themes. Bronze, silver and gold appear only on the plate and mean tiers. [proposal]
- Tier mark: the crest's head and right wing. The wing's three bars fill from the bottom, always beside words. [evidence: public/iron-clad-2027.jpg]
- Type: Saira, with its condensed width for numbers and headings, self-hosted. [proposal]
- Log: plate, week strip, AO row, "I was there", four common extras, the rest folded. [proposal]
- Outposts sit in the AO picker and the button shows 3 points. An Outpost is never the default. [evidence: db/scorecard-2027.ts]
- A Q at an Outpost earns no Q points, as today, so the Q row is not drawn there. [evidence: app/lib/ledger.ts]
- A special capped per season is a season goal. One capped per day, week or month is a log row. [proposal]
- Board: one tab. A plate with everyone's points together, then around you, pinned, everyone. Pins are private. [proposal]
- Season goals: folded at the bottom of the Log. The closed row shows how many are done and the next deadline. [proposal]
- One PAX page serves Me and other PAX. Other PAX never see notes or undone rows. [evidence: app/lib/log-view.ts]
- Organizer tabs: Home, PAX, Specials, More. [proposal]
- Links can be reported only as "has not signed in yet", since opening one is not recorded. [evidence: app/p/[token]/page.tsx]
- New data: one table for pins, and nothing else. [assumption]

## Consequences
Logging gets shorter, and every scorecard line has one place. The look now depends on one traced drawing of the crest. Older plans and comments that say a PAX is never compared with others need updating when this is built.

Correction, 12.23.26: Conner took out the board for people without a link. Names, points and tiers show only after a PAX opens a personal link, so the last sentence of Context and the public mock no longer apply.

## Open questions
None. Conner looked at three mocks of each on 12.23.26 and leaned to goals folded on the Log, and chose one Board tab with a header.

## Handoff
cf:design docs/creative/0001-ui-storyboards.md
