#!/usr/bin/env bash
# Founder-run only. Takes the Sentry DSN at a hidden prompt and stores it as the
# SENTRY_DSN Worker secret on aim-bot-worker. The DSN is never printed, echoed or
# written to disk by this script. Re-run to replace it.
set -euo pipefail

read -r -s -p "Sentry DSN (hidden, press Enter): " dsn
echo
if [ -z "$dsn" ]; then
  echo "No DSN entered; nothing stored." >&2
  exit 78
fi

cd "$(dirname "$0")/../apps/bot"
printf '%s' "$dsn" | pnpm exec wrangler secret put SENTRY_DSN
unset dsn
echo "SENTRY_DSN stored on aim-bot-worker. Value not shown."
