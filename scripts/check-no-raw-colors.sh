#!/usr/bin/env bash
# Colors come from the theme tokens in app/theme.css. Fail if a tracked app
# file uses a raw Tailwind palette class. Prints file:line only.
# app/dashboard.tsx and app/profile/ are dead code the 2027 Phase 7 deletes;
# it deletes these two allowlist lines with them.
set -euo pipefail
hue='slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|mist|mauve|olive|taupe'
util='bg|text|border(-[trblxyse])?|divide|ring(-offset)?|inset-ring|inset-shadow|text-shadow|drop-shadow|outline|fill|stroke|from|via|to|decoration|placeholder|caret|accent|shadow'
pattern="(^|[^A-Za-z0-9-])($util)-(white|black|($hue)-[0-9]{2,3})([^A-Za-z0-9-]|$)"
hits="$(git grep -nIE "$pattern" -- 'app/*.ts' 'app/*.tsx' 'app/*.css' \
  ':!app/dashboard.tsx' \
  ':!app/profile/' || true)"
if [ -n "$hits" ]; then
  echo "Raw palette classes found. Use a theme token from app/theme.css:"
  echo "$hits" | cut -d: -f1,2
  exit 1
fi
