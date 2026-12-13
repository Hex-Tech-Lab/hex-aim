# ADR: scanned pages with no readable child name

Date: 12 Dec 2026, Cairo. Status: decided (option A), code change pending in a separate PR.

## Problem

A scanned page whose child name the bot cannot read is filed under Lara. The default is set at `apps/bot/src/jobs/processAssessment.ts:142` (`let resolvedStudentId = 'lara';`). Maya's unreadable page would then count against Lara's grades and skill records. Lara and Maya are twins in the same year group, doing the same subjects, so the page content alone does not identify the child.

## Industry norm

Fail closed for records that affect outcomes. Hold uncertain attribution for a person to confirm, and never write a default into a record. Show every pending item to the owner with a clear next action. In practice: an explicit "unassigned" state, a review queue, reminders, and no silent default.

## Options

A. Hold unclear pages in a staging queue and ask a parent to assign each one (Lara, Maya, not school work, or resend), with reminders. Recommended.
- Why yes: no wrong record is written. The existing per-page attribution keyboard (`apps/bot/src/handlers/attribution.ts`) already does this.
- Why no: one extra tap for each unclear page, and a page waits until someone answers.
- Current state: unclear pages default to Lara.
- Specific change: remove the default at processAssessment.ts:142; unclear pages go to the staging queue and the attribution keyboard; reminders from a settings registry value.

B. Keep Lara as the default and show a confirm card.
- Why yes: fast, no waiting.
- Why no: a missed card still writes to Lara. A default hides the error.

C. Reject the page and ask for a resend.
- Why yes: nothing wrong is recorded.
- Why no: the family loses the work; the child has to redo it.

## 13 lenses (llm-council)

| # | Lens | Verdict on A |
|---|---|---|
| 1 | Contrarian | Failure mode: a parent never answers. Mitigation: reminders, then a daily digest, and a visible count of unassigned pages. Not a reason to default. |
| 2 | First principles | The real problem is wrong records, not slow intake. A holding state solves it directly. |
| 3 | Expansionist | The same unassigned state serves any future child in the system, not only these two. |
| 4 | Outsider | "Why does the bot ask me about my own child's page?" Answer: because a wrong grade costs more than one tap. |
| 5 | Executor | Monday-morning step: remove the default, add the staging state, reuse the existing keyboard. Small. |
| 6 | Customer (parent) | One tap per unclear page; the parent sees a clear question. Acceptable. |
| 7 | Skeptic | Weakest link: "reminders will be ignored." Accepted: the queue stays visible; no record is written until a person answers. |
| 8 | Operator | Backlog grows if parents are away. Mitigation: a daily digest and a count in the family summary. |
| 9 | Strategist | Trust in the record is the moat for a family grading system. A default undermines it. |
| 10 | Market researcher | Not a market question; the users are the family, and they asked for correct grades. |
| 11 | Investor | Cost of A: a few taps. Cost of B or a wrong default: corrected grades and lost trust. A wins. |
| 12 | Compliance officer | Records about a child must be accurate and attributable to a person. A default writes a record nobody confirmed. A is the defensible choice. |
| 13 | Statistician | Two children, one default: whenever the name is unreadable, a wrong record has a fixed chance of being Maya's. Holding removes that error source entirely. |

## JEV check (yes/no and choice, run 12 Dec 2026)

- Default to a child: 0.09 (no).
- Hold for a parent is the safer option: 0.89 (yes).
- Best option: A 0.77, B 0.13, C 0.10.

## Decision

Option A. Remove the Lara default. Unclear pages enter a staging state, are shown with the existing attribution keyboard, and remind the family on a schedule set in the settings registry. No record is written until a person assigns the page.

## Consequences

- One concern per PR: this change is separate from the QStash signature branch (`fix/qstash-signature-verify`).
- Reminder interval and digest time are settings, not constants.
- The first scans must not go through the bot before this change is merged and verified.

## Amendment, 12 Dec 2026 (autonomous, founder away)

The staging flow and the attribution keyboard exist only in the founder's uncommitted working tree, not on origin/master. A button with no handler would fail silently, which breaks the no-silent-failure rule.

Interim decision: option C now. When a name cannot be read and no studentId is given, the bot writes no record, never defaults to a child, sends the family one message asking for a resend with the name visible, and logs the rejection. Branch fix/attribution-no-default-child (commit fd90f54, to be revised to the interim behaviour).

Target stays option A (staging queue, attribution keyboard, reminders) in wave 2, after the attribution flow is committed to master. Reminder interval and digest time are registered only when they are used.

Six-point answer for the interim option C: industry norm: reject with a clear reason rather than guess. Recommendation: interim C. Why yes: no wrong record; no dependency on unmerged code. Why no: the family resends the page. Current state: Lara default on master. Specific change: the branch above.
