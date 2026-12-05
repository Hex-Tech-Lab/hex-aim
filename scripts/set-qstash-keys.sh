#!/usr/bin/env bash
# Sets the two QStash signing keys as Worker secrets. The values are typed at hidden prompts, never echoed,
# and piped straight to wrangler. Only the secret NAMES are printed, at the end.
#
# Where the values come from: Upstash console, QStash page, "Signing Keys" section.
#   https://console.upstash.com/qstash  ->  Current Signing Key, Next Signing Key  (copy each one)
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../apps/bot" && pwd)"
cd "$APP_DIR"

for NAME in QSTASH_CURRENT_SIGNING_KEY QSTASH_NEXT_SIGNING_KEY; do
  read -rsp "Paste the value for ${NAME} (input hidden), then press Enter: " VALUE
  echo
  if [ -z "$VALUE" ]; then
    echo "Empty value for ${NAME}. Nothing was set. Re-run the script." >&2
    exit 1
  fi
  printf '%s' "$VALUE" | pnpm exec wrangler secret put "$NAME" >/dev/null
  unset VALUE
  echo "Set ${NAME}."
done

echo "Worker secret names now:"
pnpm exec wrangler secret list --format json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).map(x=>x.name).sort().join("\n")))'
