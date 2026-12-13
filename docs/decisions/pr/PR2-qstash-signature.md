## Wave 1, PR 2 of 3: verify QStash signatures on the job route

Base: fix/ack-route-fail-closed (PR 1). Retarget to master once PR 1 merges. Branch: fix/qstash-on-ack (commit 5b7245d, d05c748 on top of 05ec6f3).

Problem: POST /jobs/process-assessment accepts unsigned requests. Live on production (master).

Change: the official SDK verifier (@upstash/qstash Receiver) checks the Upstash-Signature header against the body and the destination URL, with the current and next signing keys. 401 on any failure; fail closed. Decision: hex-aim docs/decisions/ADR-qstash-signature.md.

Verification: apps/bot pnpm test 35 passed, 0 failed (5 files); tsc --noEmit exit 0 (after building types, core and adapters in the worktree).

Founder action before merge: set QSTASH_CURRENT_SIGNING_KEY, QSTASH_NEXT_SIGNING_KEY and AIM_WORKER_URL on the Worker. Until set, the job route returns 500 and QStash retries fail.

Not in this PR: attribution (PR 3), feature branch (wave 2).

🤖 Generated with [Claude Code](https://claude.com/claude-code)
