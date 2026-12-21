# DESIGN.md

How Iron Clad looks and behaves. Phone first: every screen works at 390 px.

## Principles

1. **Tokens, not colors.** Components use role names from `app/theme.css` (`bg-raised`, `text-ink`, `border-line`). Raw palette classes fail `scripts/check-no-raw-colors.sh`.
2. **Roles carry meaning.** `accent` is the one action that matters on a screen. `ok`, `warn` and `danger` are states, each with surface, ink and line. `gold` is for awards.
3. **Three themes, one set of roles.** System, Light and Dark. The dark values are written twice in `theme.css`; `tests/theme.test.ts` keeps them equal. The theme is set before paint, so it never flashes.
4. **Plain words.** Say what happened and what to do next. No jargon, no blame.
5. **One tap to log, one tap to undo.** Logging is the core path; nothing gets in front of it.
6. **Checked in real browsers.** `npm run test:e2e` runs Chromium and WebKit at 390 px.
