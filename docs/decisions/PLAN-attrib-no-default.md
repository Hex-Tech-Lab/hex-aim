# PLAN: remove the Lara default for unreadable child names (interim option C)

Status: revised 12 Dec 2026, Cairo, per coordinator decision (founder away). Branch fix/attribution-no-default-child on origin/master ac9205e.

1. Remove the default at processAssessment.ts (origin/master line 141, `let resolvedStudentId = 'lara'`). An unreadable name with no studentId becomes null.
2. Remove the batch fallback in processBatchAssessmentJob (origin/master lines 463-468) that sent a whole batch to Lara.
3. An unreadable page writes no assessment, gap, sprint or score for any child.
4. The family gets one plain resend message through the existing messaging adapter, once per job or batch. The text is the constant UNREADABLE_CHILD_RESEND_MESSAGE in processAssessment.ts (no copy table on master).
5. The rejection is logged with console.error naming UnreadableChildError and the reason.
6. No callback or keyboard in this branch: no button handler exists on master.
7. No settings keys and no storage methods are added. The staged-hold design (per-page queue, reminders, digest) is deferred to the attribution flow, which is uncommitted in the founder's working tree.
8. Tests in apps/bot/test: unreadable name writes nothing to lara or maya and sends the resend message once; detected maya and lara still route; a batch with an unreadable page sends one resend message.
9. Verify: bot tests and bot tsc, exact counts recorded in the commit report.
10. Commit locally on fix/attribution-no-default-child. No push, no PR, no merge, no deploy.
