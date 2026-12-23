# DESIGN.md

How Iron Clad looks and behaves. Phone first: every screen works at 390 px. Values live in `tokens.css`.

## Problem and users

PAX log a workout with one hand, before dawn, in a parking lot. Two or three volunteer organizers keep the season running between other jobs. Both need the one thing they came for, first.

## Principles

1. One solid button on a screen at most, for the action that matters. Selection is never solid. [evidence: docs/creative/0001-ui-storyboards.md#production-plan]
2. One tap to log, one tap to undo. Nothing gets in front of the log button. [evidence: docs/creative/0001-ui-storyboards.md#context]
3. Undo is never where the finger just tapped, and nothing moves when a tap lands. [evidence: docs/creative/0001-ui-storyboards.md#decision]
4. The button says the place, the day and the points. [proposal]
5. Plain words. Say what happened and what to do next. No jargon, no blame. [evidence: docs/creative/0001-ui-storyboards.md#context]
6. Gaps are facts: "2 ahead", "1 back". Nobody is called last, chased or passed. [evidence: docs/creative/0001-ui-storyboards.md#decision]
7. Tokens, not colors. Components use role names; `scripts/check-no-raw-colors.sh` fails on raw palette classes. [evidence: scripts/check-no-raw-colors.sh#colors]
8. Checked in real browsers. `npm run test:e2e` runs Chromium and WebKit at 390 px. [evidence: README.md#scripts]

## Tokens

| Role | Token | Light | Dark |
|---|---|---|---|
| Page and text | `--page`, `--ink`, `--ink-muted` | white, near-black | near-black, steel [proposal] |
| Rules and control edges | `--line`, `--line-strong` | pale, mid steel | dark, mid steel [proposal] |
| Surfaces | `--raised`, `--sunken`, `--chip`, `--on-chip` | sheets, info boxes, selected or disabled | same uses [proposal] |
| The one action | `--accent`, `--on-accent` | near-black | pale steel [proposal] |
| States | `--ok-*`, `--warn-*`, `--danger-*` | surface, ink, line | surface, ink, line [evidence: app/theme.css#root] |
| Plate | `--plate`, `--on-plate`, `--plate-muted`, `--plate-line` | black | black [evidence: public/iron-clad-2027.jpg#crest] |
| Tiers | `--tier-bronze`, `--tier-silver`, `--tier-gold` | on the plate only | on the plate only [proposal] |

```css
--plate: #121416;
--tier-bronze: #b87440;
--tier-silver: #d5dadd;
--tier-gold: #d9a820;
--radius: 4px;
--target: 44px;
```

Off the plate a tier is its name in ink, with no tier color and no climb. [proposal]
Links are underlined ink. Outline buttons are ink with a `--line-strong` edge. These replace `accent-ink`, `accent-surface`, `accent-line`, `gold` and `idle`. [proposal]
Red banners use the three `--danger-*` roles together, never `--on-accent` on red. [evidence: app/organizer/(signed-in)/backup-banner.tsx#shown.red]
Awards such as the 6 Pack are named in words with a steel mark, never in a tier color. [proposal]

## Typography

Saira, self-hosted, one variable file. Numbers and headings use its condensed width at 700 to 800; the rest is normal width at 400 to 600. [proposal]
Sizes step by 1.25 from 16 px: 14, 16, 20, 25, 31. The total on the plate is 88 px, the one exception. [proposal]
The name Iron Clad is crest art or plain text, never set as a wordmark. [evidence: public/iron-clad-2027.jpg#wordmark]

## Spacing and layout

Base unit 4 px, steps 4, 8, 12, 16, 24, 32. Corners 4 px. Hairlines between rows, not a card around each thing. [proposal]
Phone: a bottom bar with Log, Board and Me. From 1024 px it is a left rail. The main column is 560 px; a second column starts at 1200 px. [proposal]
Organizers have the same frame with Home, PAX, Specials and More. [evidence: docs/creative/0001-ui-storyboards.md#production-plan]

## Themes

System, Light and Dark share one set of roles, set before paint. The dark values are written twice; `tests/theme.test.ts` keeps them equal. The plate is black in all of them, with a hairline edge in Dark. [evidence: app/theme.css#theme-dark]

## Accessibility commitments

WCAG 2.2 AA. Targets are 44 px; strip days are 44 px tall and at least 34 px wide so a week fits 320 px. [evidence: cf:wcag#checkable-at-design-time]
Focus is a 2 px ink ring with a 2 px offset, and never sits behind the bottom bar. On a menu tab it is drawn inside, where an outside ring would be cut off. [proposal]
Every state has a word or a mark besides color. Buttons are named in full: "Log Pre-party, 1 point". Saves and undos are read out. [evidence: cf:wcag#indicative-on-frames]

```
light ink on page 18.46, ink-muted on page 7.35, line-strong on page 4.24
dark ink on page 16.21, ink-muted on page 8.43, line-strong on page 6.13
on-accent on accent 18.46 light, 16.21 dark; on-chip on chip 10.32 light, 8.91 dark
danger-ink on danger-surface 9.16 light, 8.51 dark
plate text 15.29, muted 9.41, line 4.00, bronze 4.93, silver 13.10, gold 8.42
```

## Components

- **Plate**: full width, black, cut lower right corner. Tops Log, Me, Board and another PAX's page, where it shows their points and wing. Holds one number, one line about it and the crest. On Board the number is everyone's points together, never your rank. Never holds a control. [proposal]
- **Climb**: the crest's right wing. Three hollow bars that fill from the bottom: Bronze, Silver, Gold. Always beside words. [evidence: public/iron-clad-2027.jpg#wing]
- **Strip**: Monday to Saturday, then Sunday set apart. The selected day has a 2 px ink edge on `--chip`; Today and the check stay visible on it. Later days are disabled. A full week says 6 Pack. [proposal]
- **Row**: name, one short detail, then a value or one control at the right. [proposal]
- **Button**: solid, outline, or a text link. The solid one keeps its height while it says Saving and Logged. Undo sits on its own line below, its space always reserved, and ignores taps for 1 s after a save or an undo. On a row, Undo sits left of where the control was. [proposal]
- **Sheet**: rises from the bottom on a phone, sits centered on a desktop. Always has a close button. [proposal]
- **Notice**: only when something needs saying, such as a save that failed or a tier reached. It floats above the bottom bar and moves nothing. [proposal]

## Do and do not

Do show an option even when it is folded: name it on the closed row. [proposal]
Do not add a color. Bronze, silver and gold mean tiers; the state colors mean states. [proposal]
Do not show another PAX's notes, undone entries or correction reasons. [evidence: docs/creative/0001-ui-storyboards.md#production-plan]

## Open questions

None. Goals fold on the Log; the leaderboard and head-to-head share one Board tab.
