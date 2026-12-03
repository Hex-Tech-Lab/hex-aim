import type { StudentRegistry } from './StudentRegistry.js';

/**
 * Identity decision for a worksheet intake (ADR-006). Pure: no I/O, so the rules are testable
 * without Telegram, Redis or the vision model.
 *
 * Gates, in order. Each passes or rejects with a code. Nothing defaults to a child.
 *   1. Source: the handwritten name with the model's confidence, or the caller's studentId.
 *   2. Confidence: a handwritten name below minConfidence, or with no confidence (or NaN), is rejected.
 *   3. Registry match: a full name matches exactly. A first name alone needs firstNameMinConfidence
 *      and must be unique in the registry. A caller-supplied first name is never enough.
 *   4. Guardian: the uploading account must be a registered guardian of the matched student. This is
 *      not confidence-based: the parent's account is the only trusted source of who uploaded.
 */

export interface IntakeIdentityInput {
  handwrittenName?: string;
  handwrittenConfidence?: number; // 0..1 from the vision model
  callerStudentId?: string; // explicit studentId from the caller (an id or a full name)
  guardianId?: string; // uploader, e.g. guardian_<chatId>
}

export interface IntakeIdentityThresholds {
  minConfidence: number;
  firstNameMinConfidence: number;
}

export type IntakeIdentityRegistry = Pick<StudentRegistry, 'matchName' | 'guardianIds'>;

export type IntakeRejectCode =
  | 'no_name'
  | 'low_confidence'
  | 'unregistered_name'
  | 'ambiguous_name'
  | 'first_name_only'
  | 'not_guardian';

export type IntakeIdentityDecision =
  | { kind: 'accept'; studentId: string }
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
  const name = (input.handwrittenName ?? '').trim();
  let studentId: string;

  if (name !== '') {
    const confidence = input.handwrittenConfidence;
    // Negated >= so that a missing value or NaN fails the gate.
    if (!(typeof confidence === 'number' && confidence >= thresholds.minConfidence)) return reject('low_confidence');
    const found = registry.matchName(name);
    if (found.kind === 'none') return reject('unregistered_name');
    if (found.kind === 'ambiguous') return reject('ambiguous_name');
    if (found.match === 'first' && !(confidence >= thresholds.firstNameMinConfidence)) return reject('first_name_only');
    studentId = found.studentId;
  } else {
    const caller = (input.callerStudentId ?? '').trim();
    if (caller === '') return reject('no_name');
    const found = registry.matchName(caller);
    if (found.kind !== 'match' || found.match === 'first') return reject('unregistered_name');
    studentId = found.studentId;
  }

  const guardian = (input.guardianId ?? '').trim();
  if (guardian === '' || !registry.guardianIds(studentId).includes(guardian)) return reject('not_guardian');
  return { kind: 'accept', studentId };
}
