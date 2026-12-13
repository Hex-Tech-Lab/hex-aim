## Wave 1, PR 1 of 3: fail closed on the acknowledgement route

Base: master (ac9205e). Branch: fix/ack-route-fail-closed (commit 05ec6f3).

Problem: POST /api/telegram/acknowledge posts through the bot to any chat named in the request, with no authentication. Live on production (master).

Change: requires the X-AGY-Ack-Secret header (constant-time compare via isValidSharedSecret). 401 when the header is missing or wrong, or AGY_ACK_SECRET is unset. 400 when no chat ID is given and AGY_ACK_CHAT_ID is unset. Each rejection is logged with console.error.

Decision record: hex-expan docs/decisions/DECISIONS_2026-12-12.md (D4).

Verification: apps/bot pnpm test 24 passed, 0 failed; tsc --noEmit exit 0. The Telegram webhook secret check from #5 is still present.

Founder action before merge: set AGY_ACK_SECRET and AGY_ACK_CHAT_ID on the Worker. Until set, the route stays closed, so the agent acknowledgement stops working; that is intended.

Not in this PR: QStash signature (PR 2), attribution (PR 3), feature branch (wave 2).

🤖 Generated with [Claude Code](https://claude.com/claude-code)
