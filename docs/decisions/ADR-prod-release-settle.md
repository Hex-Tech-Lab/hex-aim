# ADR: settle branches and reach a stable production deploy

Date: 12 Dec 2026, Cairo. Status: proposed; the founder merges (house rule). No merge or deploy has been done.

## Facts (verified 12 Dec 2026)

- Vercel project hex-aim: production is origin/master at ac9205e (wrangler v4), READY. Master commits deploy to production automatically. Preview deployments come from feat/registry-no-hardcode (about 20 READY previews since 9 Dec).
- Four older production deployments are BLOCKED (for example dpl_2t89vg8, from c4aeb19). They are superseded by the READY build at ac9205e.
- origin/feat/registry-no-hardcode: 23 commits ahead of origin/master, 113 files changed (+5446, -1959). One branch carries several unrelated concerns (identity and registry, held intake, progress table, ops scripts, security fixes). That breaks the one-concern rule.
- P0 on live production (origin/master): the route POST /api/telegram/acknowledge (apps/bot/src/worker.ts:78) has no authentication and posts through the bot to any chat named in the request. Fixed on the feature branch in 399706e (fail closed, shared-secret header).
- P0 on live production: POST /jobs/process-assessment (worker.ts:626) has no QStash signature check. Fix on local branch fix/qstash-signature-verify (commit d05c748, SDK Receiver, tests pass). The feature branch has its own version (verifyQStashDelivery). Use one, not both.
- P1 on live production: an unreadable child name is filed under Lara (processAssessment.ts:142). Fix on local branch fix/attribution-no-default-child (in progress).

## Options

A. Land the whole feature branch as one release.
- Why yes: one deploy, all work included.
- Why no: 23 commits and 113 files across several concerns; breaks one-concern PRs; hard to review; a regression is hard to isolate.
- Current state: not reviewed as one unit.
- Change: none recommended.

B. Stable production in two waves (recommended).
- Wave 1 (security and attribution, now): three small PRs from origin/master, each one concern: (1) acknowledgement route fail-closed (cherry-pick 399706e), (2) QStash signature on the job route (fix/qstash-signature-verify), (3) no default child (fix/attribution-no-default-child). Each goes through /pr-review-workflow; the founder merges; production updates on the merge.
- Wave 2 (features): split the feature branch into one-concern PRs cherry-picked onto fresh branches from origin/master, in dependency order: identity and registry, held intake, progress table, ops scripts. Each one reviewed separately. The feature branch then retires.
- Why yes: fixes the two live P0s within one review cycle; each PR small and testable; production stays stable.
- Why no: two waves take longer than one; the feature work waits.
- Current state: P0s live now.
- Change: as above.

C. Freeze production at ac9205e until KYC wave.
- Why yes: no new change risk.
- Why no: leaves two live P0s open. Not acceptable for an open route that posts to chats.

## Decision

Option B. Wave 1 now. Wave 2 after the founder approves wave 1.

## Industry norm

Trunk-based delivery with small, one-concern PRs; security fixes first; production updated by merge to the main branch; each deploy verified on the live URL after it lands. Rollback target is the last READY production deployment (currently ac9205e, marked rollback candidate on Vercel).

## Consequences

- Founder action needed: merge the three wave 1 PRs when they pass review; set AGY_ACK_SECRET and AGY_ACK_CHAT_ID on the Worker; set QSTASH_CURRENT_SIGNING_KEY, QSTASH_NEXT_SIGNING_KEY and AIM_WORKER_URL.
- Until the QStash secrets are set, the job route returns 500 and QStash retries fail. Set the secrets before merging wave 1 item 2.
- Preview deployments of feat/registry-no-hardcode stay as they are until wave 2.
