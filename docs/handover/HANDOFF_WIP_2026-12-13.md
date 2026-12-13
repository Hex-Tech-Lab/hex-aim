# Handoff: hex-aim WIP, 13 Dec 2026

Purpose: let a cloud task resume after the local quota runs out. Everything here is committed to `wip/handoff-2026-12-13`. Nothing was pushed to `master`, and nothing was force-pushed.

## Repo state
- Base: `master` at `c4aeb19`.
- WIP branch: `wip/handoff-2026-12-13` holds all uncommitted project work (attribution, progress view, handwriting, codes, print, scripts, reports, decisions).
- Excluded on purpose: `.claude/` and `.serena/` (local tool state). Not committed, not pushed.
- Secret scan before commit: clean (no `sk_live_`, `sk_test_`, `whsec_`, `AKIA`, or private-key patterns in changed files).

## Open PRs (founder merges; nothing merged by Claude)
- #8 `fix/ack-route-fail-closed`: acknowledgement route fails closed. Mergeable (CLEAN).
- #9 `fix/qstash-on-ack`: QStash signature on the job route, stacked on #8. Mergeable (CLEAN).
- #10 `fix/attribution-no-default-child`: no default child; unclear names are rejected. Mergeable (CLEAN).
- Merge order: #8, then #9, then #10. The three branches merge cleanly as a chain (checked with `git merge-tree`, exit 0).
- #7 `feat/registry-no-hardcode`: CLEAN, but mixed concerns (113 files). Wave 2, not wave 1.
- #2 and #3: DIRTY. Not part of this release.

## Sentry (founder decision, 13 Dec 2026)
- Founder said: "sentry all the time". This reverses the 2 Dec no-Sentry decision for hex-aim.
- Memory updated: `hex-aim-sentry-required`.
- Plan from AGY (Hydrogen, plan mode): `docs/decisions/ADR-sentry-wiring-2026-12-13.md`. Recommendation: `@sentry/cloudflare` (11.27.0, verified with `pnpm view`), `withSentry` on fetch and scheduled, DSN in the settings registry with no default and fail-loud `require`, and an error-reporter port in `packages/adapters`.
- Not done: no code changed for Sentry yet. No DSN set.
- Correction needed in the ADR: it suggests `wrangler secret put SENTRY_DSN`. Founder rule: keys come in only through the founder's hidden-prompt script. Fix this before implementing.
- AGY timestamps in the ADR are labelled EET. Show them as Cairo time.

## AGY hand-offs
- Sentry plan: done (see above).
- Earlier: part one PR 170 and part two PR 171 in the hex-expan repo. See the THOS TURN LOG for their status.

## Science (Tuesday 15 Dec 2026)
- On HOLD. Founder is finding out about the class books.
- Do not print SCIP 1/2 or SCIP 2/2. Note: `school-worksheets/packs_2026-12-12_v2/2026-12-15 Tuesday/HOLD_SCIENCE.md`.
- French-only Tuesday packs are printable: `Lara_Tuesday_15Dec_FR_only.pdf`, `Maya_Tuesday_15Dec_FR_only.pdf`.

## Founder must do
- Find out about the class books. Then tell Claude.
- Provide the Sentry DSN through the hidden-prompt script. Never print it.
- Merge PRs #8, #9, #10 in that order.
- Set the five secrets for the Worker: `AIM_WORKER_URL`, `AGY_ACK_SECRET`, `AGY_ACK_CHAT_ID`, `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY`.

## Next steps for the resuming agent
1. Read this file, then the ADR. Fix the `wrangler secret put` line to use the founder's script.
2. Assign implementation to AGY (Hydrogen, high). One concern per PR: first the port and settings key, then `worker.ts` wiring, then adapter wiring.
3. Every PR goes through `/pr-review-workflow`. Never merge. Never deploy without approval.
4. Do not touch `master` directly. Do not force-push.
