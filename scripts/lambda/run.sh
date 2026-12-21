#!/bin/bash
# Lambda Web Adapter entry point: load secrets from SSM, then start Next.
set -euo pipefail
env_lines="$(node /var/task/load-env.mjs)"
eval "$env_lines"
export HOSTNAME=0.0.0.0 PORT=8080
exec node /var/task/server.js
