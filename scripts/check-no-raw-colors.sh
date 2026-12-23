#!/usr/bin/env bash
# Colors come from the theme tokens in app/theme.css. Fail if a tracked app
# file uses a raw Tailwind palette class or writes a color value outside the two
# theme files. Prints file:line only.
set -euo pipefail
hue='slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|mist|mauve|olive|taupe'
util='bg|text|border(-[trblxyse])?|divide|ring(-offset)?|inset-ring|inset-shadow|text-shadow|drop-shadow|outline|fill|stroke|from|via|to|decoration|placeholder|caret|accent|shadow'
pattern="(^|[^A-Za-z0-9-])($util)-(white|black|($hue)-[0-9]{2,3})([^A-Za-z0-9-]|$)"
hits="$(git grep -nIE "$pattern" -- 'app/*.ts' 'app/*.tsx' 'app/*.css' || true)"
if [ -n "$hits" ]; then
  echo "Raw palette classes found. Use a theme token from app/theme.css:"
  echo "$hits" | cut -d: -f1,2
  exit 1
fi

# Six or eight hex digits only: a link such as #add is not a color.
value='#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})([^0-9A-Za-z_-]|$)|(rgba?|hsla?|oklch)\('
hits="$(git grep -nIE "$value" -- 'app/*.ts' 'app/*.tsx' 'app/*.css' ':!app/theme.css' ':!app/theme-script.ts' || true)"
if [ -n "$hits" ]; then
  echo "Color values found. Add a token to app/theme.css and use it:"
  echo "$hits" | cut -d: -f1,2
  exit 1
fi
