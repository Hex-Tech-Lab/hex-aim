## Wave 1, PR 3 of 3: unreadable child name is not filed under Lara (interim: reject and ask for a resend)

Base: master (ac9205e). Branch: fix/attribution-no-default-child (commit e38ed94).

Problem: a page whose child name cannot be read is filed under Lara (processAssessment.ts line 141 on master, the default), and a batch fallback also sent a whole batch to Lara. Maya's work would count against Lara.

Change (interim option C): no default. When no name is read and no studentId is given, no record is written; the family gets one message asking for a resend with the name visible; the rejection is logged (UnreadableChildError, console.error). The staging flow and attribution keyboard are NOT in this PR: they exist only in the uncommitted working tree, so a button here would do nothing.

Decision: hex-expan docs/decisions/DECISIONS_2026-12-12.md (D1). ADR hex-aim docs/decisions/ADR-attribution-unclear-pages.md (amended). Target option A (staging and keyboard) in wave 2.

Verification: apps/bot pnpm test 23 passed, 0 failed (4 files); tsc --noEmit exit 0. Simplify altitude pass ran on an earlier revision only; not re-run on this commit.

Founder action: none needed to merge. Note the message text is in code (one named constant) for a later copy-table move.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
