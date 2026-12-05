import type { StudentRegistry } from './StudentRegistry.js';

/**
 * Identity decision for a worksheet intake (ADR-006). Pure: no I/O, so the rules are testable
 * without Telegram, Redis or the vision model.
 *
 * Gates, in order. Each passes, asks for confirmation, or rejects with a code. Nothing defaults to a child.
 *   0. Confirmed: the parent chose a child on the confirmation buttons. The handwriting gates do not apply.
 *      The guardian gate still does.
 *   1. Source: the handwritten name with the model's confidence, or the caller's studentId.
 *   2. Confidence: a handwritten name below minConfidence, or with no confidence (or NaN), is rejected.
 *   3. Registry match: a full name matches exactly. A first name alone needs firstNameMinConfidence
 *      and must be unique. A caller-supplied first name is never enough.
 *   4. Guardian: the uploading account must be a registered guardian of the matched student. This is
 *      not confidence-based: the parent's account is the only trusted source of who uploaded.
 *   5. Shared guardian: when a handwritten name is read for an account that has more than one child, the
 *      vision read is not trusted alone. The decision is "confirm", and the parent picks the child.
 *      Sibling mix-ups share one parent, so no confidence score can separate them.
 */

export interface IntakeIdentityInput {
  handwrittenName?: string;
  handwrittenConfidence?: number; // 0..1 from the vision model
  callerStudentId?: string; // explicit studentId from the caller (an id or a full name)
  guardianId?: string; // uploader, e.g. guardian_<chatId>
  confirmedStudentId?: string; // the parent's explicit choice from the confirmation buttons
}

export interface IntakeIdentityThresholds {
  minConfidence: number;
  firstNameMinConfidence: number;
}

export type IntakeIdentityRegistry = Pick<StudentRegistry, 'matchName' | 'guardianIds' | 'guardianChildIds'>;

export type IntakeRejectCode =
  | 'no_name'
  | 'low_confidence'
  | 'unregistered_name'
  | 'ambiguous_name'
  | 'first_name_only'
  | 'not_guardian';

export type IntakeIdentityDecision =
  | { kind: 'accept'; studentId: string }
  | { kind: 'confirm'; studentId: string; allowedStudentIds: string[] }
  | { kind: 'reject'; code: IntakeRejectCode };

const reject = (code: IntakeRejectCode): IntakeIdentityDecision => ({ kind: 'reject', code });

/** A threshold outside 0..1, or not a finite number, is a configuration error: fail loudly. */
function assertThresholds(thresholds: IntakeIdentityThresholds): void {
  for (const key of ['minConfidence', 'firstNameMinConfidence'] as const) {
    const value = thresholds[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError(`Intake identity threshold ${key} must be a number from 0 to 1`);
    }
  }
}

export function decideIntakeIdentity(
  input: IntakeIdentityInput,
  thresholds: IntakeIdentityThresholds,
  registry: IntakeIdentityRegistry,
): IntakeIdentityDecision {
  assertThresholds(thresholds);
  const guardian = (input.guardianId ?? '').trim();

  const confirmed = (input.confirmedStudentId ?? '').trim();
  if (confirmed !== '') {
    const found = registry.matchName(confirmed);
    if (found.kind !== 'match' || found.match !== 'id') return reject('unregistered_name');
    if (guardian === '' || !registry.guardianIds(found.studentId).includes(guardian)) return reject('not_guardian');
    return { kind: 'accept', studentId: found.studentId };
  }

  const name = (input.handwrittenName ?? '').trim();
  let studentId: string;
  let fromHandwriting = false;

  if (name !== '') {
    const confidence = input.handwrittenConfidence;
    // Negated >= so that a missing value or NaN fails the gate.
    if (!(typeof confidence === 'number' && confidence >= thresholds.minConfidence)) return reject('low_confidence');
    const found = registry.matchName(name);
    if (found.kind === 'none') return reject('unregistered_name');
    if (found.kind === 'ambiguous') return reject('ambiguous_name');
    // Guardian link before any name-specific reply: an unlinked uploader gets the same generic reply as an unregistered name.
    if (guardian === '' || !registry.guardianIds(found.studentId).includes(guardian)) return reject('not_guardian');
    if (found.match === 'first' && !(confidence >= thresholds.firstNameMinConfidence)) return reject('first_name_only');
    studentId = found.studentId;
    fromHandwriting = true;
  } else {
    const caller = (input.callerStudentId ?? '').trim();
    if (caller === '') return reject('no_name');
    const found = registry.matchName(caller);
    if (found.kind !== 'match' || found.match === 'first') return reject('unregistered_name');
    studentId = found.studentId;
  }

  if (guardian === '' || !registry.guardianIds(studentId).includes(guardian)) return reject('not_guardian');

  const children = registry.guardianChildIds(guardian);
  if (fromHandwriting && children.length > 1) {
    return { kind: 'confirm', studentId, allowedStudentIds: children };
  }
  return { kind: 'accept', studentId };
}
