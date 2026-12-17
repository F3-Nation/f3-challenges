#!/usr/bin/env bash
# This repo is public. Fail if a tracked file looks like PAX data or a secret.
# Prints file names only, never the matching text.
set -euo pipefail
bad=0
files="$(git ls-files -- '*.csv' '*.tsv' '*.xlsx' '*.dump' '*.sql.gz' 'exports/*' 'data/*' '*roster*.txt' '*roster*.json')"
if [ -n "$files" ]; then echo "Data files are tracked:"; echo "$files"; bad=1; fi

check() { # name, pattern
  local hits
  hits="$(git grep -lIE "$2" -- . ':!package-lock.json' ':!scripts/check-no-pax-data.sh' || true)"
  if [ -n "$hits" ]; then echo "$1 found in:"; echo "$hits"; bad=1; fi
}
check "F3 Nation key" 'f3_[0-9a-f]{40,}'
check "SendGrid key" 'SG\.[A-Za-z0-9_-]{16,}\.'
check "Personal link" '/p/[A-Za-z0-9_-]{22}([^A-Za-z0-9_-]|$)'
check "Database password" 'postgres(ql)?://[^:/ ]+:[^@ ]+@[^/ ]*neon\.tech'
check "Email address" '[A-Za-z0-9._%+-]+@(gmail|yahoo|outlook|hotmail|icloud|me|shirepathsolutions)\.(com|net)'
exit "$bad"
