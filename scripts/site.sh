#!/usr/bin/env bash
# The common jobs of one region's site, each one command. Needs AWS_PROFILE and
# REGION_CONFIG, as a deploy does. Anything not here is in docs/runbook.md.
set -euo pipefail
usage() {
  cat >&2 <<'USAGE'
usage: npm run site -- <staging|prod> <command>

Look, change nothing:
  status                    health, last backup, live version, errors, nightly jobs
  logs [minutes]            the app's and the nightly jobs' errors, 60 minutes by default

Site text, live in about a minute:
  text get <new file>       save what is live, to edit
  text defaults <new file>  save the text built into the code
  text publish <file>       show each change, then publish
  text rollback [version]   publish the version before this one, or the one named

The site:
  cache                     clear CloudFront. A browser may keep a picture for up to an hour
  rollback <version>        put the code of an earlier version back. status lists them
  restart                   read changed parameters
  flags [set "<flags>"]     show or set feature flags
  files pull|push <folder>  the region's files, live at the next deploy
  deploy [options]          options as in scripts/deploy.sh

PAX:
  rename                    asks for "Old Name -> New Name"; their link still works

On prod, text publish, text rollback and rollback ask a person to type a name back.
rename does on both. To approve one on a phone, see "Rename a PAX" in docs/runbook.md.
USAGE
  exit 2
}
here="$(cd "$(dirname "$0")/.." && pwd)"
from="${INIT_CWD:-$PWD}" # npm runs this from the repo, wherever it was typed
env="${1:-}"
case "$env" in staging|prod) ;; *) usage ;; esac
[ $# -ge 2 ] || usage
job="$2"
shift 2

path() { case "$1" in /*) echo "$1" ;; *) echo "$from/$1" ;; esac; }
none() { [ "$1" -eq 0 ] || usage; }

# Jobs that have a script of their own.
case "$job" in
  files)
    [ $# -eq 2 ] || usage
    case "$1" in pull|push) ;; *) usage ;; esac
    folder="$(path "$2")"
    cd "$here"
    exec npx --no-install tsx scripts/region/config.ts "$1" "$env" "$folder" ;;
  flags) exec bash "$here/scripts/lambda/flags.sh" "$env" "$@" ;;
  restart) none $#; exec bash "$here/scripts/lambda/restart.sh" "$env" ;;
  deploy) exec bash "$here/scripts/deploy.sh" "$env" "$@" ;;
  status|cache|rename) none $# ;;
  logs) [ $# -le 1 ] && [[ "${1:-60}" =~ ^[1-9][0-9]{0,4}$ ]] || usage ;;
  rollback) [ $# -eq 1 ] && [[ "$1" =~ ^[1-9][0-9]*$ ]] || usage ;;
  text)
    case "${1:-}:$#" in get:2|defaults:2|publish:2|rollback:1|rollback:2) ;; *) usage ;; esac ;;
  *) usage ;;
esac

# The rest need the region's files, and env.sh to check the account and the environment.
cd "$here"
tmp="$(mktemp -d)"
clean() {
  [ ! -d "$tmp/src" ] || git -C "$here" worktree remove --force "$tmp/src" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap clean EXIT
trap 'exit 130' INT TERM
npx --no-install tsx scripts/region/config.ts pull "$env" "$tmp/region" >/dev/null
# shellcheck source=/dev/null
. scripts/region/env.sh "$tmp/region" "$env"
fn="$REGION_NAME-$env"

versions() {
  aws lambda list-versions-by-function --function-name "$fn" --query "Versions[?Version!='\$LATEST'].[Version,LastModified,Description]" --output text | sort -n | tail -n 30
}
code() { aws lambda get-function-configuration --function-name "$fn" --qualifier "$1" --query CodeSha256 --output text; }
errors() { # log group, minutes
  aws logs filter-log-events --log-group-name "/aws/lambda/$1" --start-time "$((($(date +%s) - $2 * 60) * 1000))" \
    --filter-pattern '?ERROR ?Error ?"Task timed out"' --query 'events[].[message]' --output text | sed '/^None$/d;/^$/d'
}
# Only a production site has nightly jobs.
groups() { echo "$fn"; if [ "$REGION_PRODUCTION" = true ]; then echo "$fn-cron"; fi; }

case "$job" in
  status)
    echo "https://$REGION_DOMAIN"
    echo "health: $(curl -s --max-time 30 "https://$REGION_DOMAIN/api/health" || echo "no answer")"
    echo "versions, the last one is live:"
    list="$(versions)"
    echo "$list"
    last="$(tail -n 1 <<<"$list" | cut -f1)"
    [ "$(code "$last")" = "$(code '$LATEST')" ] ||
      echo "WARNING: what is live is not version $last. A deploy or rollback stopped halfway: run it again." >&2
    for g in $(groups); do
      found="$(errors "$g" 60)"
      echo "$g, error lines in the last hour: $(grep -c . <<<"$found" || true)"
    done
    if [ "$REGION_PRODUCTION" = true ]; then
      echo "nightly and hourly jobs:"
      aws scheduler list-schedules --name-prefix "$fn-" --query 'Schedules[].[Name,State]' --output text
    fi ;;
  logs)
    for g in $(groups); do echo "== $g"; errors "$g" "${1:-60}"; done ;;
  cache)
    dist="$(bash scripts/lambda/distribution.sh)"
    aws cloudfront create-invalidation --distribution-id "$dist" --paths '/*' --query Invalidation.Id --output text
    echo "Cleared CloudFront for $REGION_DOMAIN, done in a minute or two. A browser that already has a picture may keep it for up to an hour." ;;
  rollback)
    bash scripts/region/lock.sh "$REGION_NAME" "$env" bash scripts/lambda/rollback.sh "$1" ;;
  rename)
    DATABASE_URL="$(aws ssm get-parameter --name "/$REGION_NAME/$env/DATABASE_URL" --with-decryption --query Parameter.Value --output text)"
    export DATABASE_URL
    npx --no-install tsx scripts/rename-pax.ts ;;
  text)
    git fetch -q origin main
    git worktree add --detach -q "$tmp/src" origin/main
    (cd "$tmp/src" && npm ci --silent && bash scripts/region/overlay.sh "$tmp/region" >/dev/null)
    case "$1" in
      get) set -- get "$env" "$(path "$2")" ;;
      defaults) set -- get defaults "$(path "$2")" ;;
      publish) set -- publish "$env" "$(path "$2")" ;;
      rollback) set -- rollback "$env" ${2:+"$2"} ;;
    esac
    (cd "$tmp/src" && npx --no-install tsx scripts/site-copy.ts "$@") ;;
esac
