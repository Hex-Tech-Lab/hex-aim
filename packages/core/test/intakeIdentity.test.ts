import { describe, it, expect } from 'vitest';
import { decideIntakeIdentity, type IntakeIdentityRegistry } from '../src/identity/intakeIdentity.js';

const LARA = 'stu_aaaaaaaaaaaa';
const MAYA = 'stu_bbbbbbbbbbbb';
const PARENT = 'guardian_1001';
const OTHER_PARENT = 'guardian_2002';

// Fake registry: Lara Bakri and Maya Bakri, each linked to one parent.
const registry: IntakeIdentityRegistry = {
  matchName(input) {
    const clean = input.trim();
    if (clean === LARA || clean === MAYA) return { kind: 'match', studentId: clean, match: 'id' };
    const lower = clean.toLowerCase();
    if (lower === 'lara bakri') return { kind: 'match', studentId: LARA, match: 'full' };
    if (lower === 'maya bakri') return { kind: 'match', studentId: MAYA, match: 'full' };
    if (lower === 'lara') return { kind: 'match', studentId: LARA, match: 'first' };
    return { kind: 'none' };
  },
  guardianIds(studentId) {
    return studentId === LARA || studentId === MAYA ? [PARENT] : [];
  },
};

const thresholds = { minConfidence: 0.6, firstNameMinConfidence: 0.9 };

describe('decideIntakeIdentity (ADR-006 identity gates)', () => {
  it('accepts a full name read at or above the minimum confidence, from the linked parent', () => {
    expect(decideIntakeIdentity({ handwrittenName: 'Lara Bakri', handwrittenConfidence: 0.6, guardianId: PARENT }, thresholds, registry))
      .toEqual({ kind: 'accept', studentId: LARA });
  });

  it('rejects a low-confidence name even when the full name matches', () => {
    expect(decideIntakeIdentity({ handwrittenName: 'Lara Bakri', handwrittenConfidence: 0.59, guardianId: PARENT }, thresholds, registry))
      .toEqual({ kind: 'reject', code: 'low_confidence' });
  });

  it('treats a missing or NaN confidence as unverified and rejects it', () => {
    expect(decideIntakeIdentity({ handwrittenName: 'Lara Bakri', guardianId: PARENT }, thresholds, registry))
      .toEqual({ kind: 'reject', code: 'low_confidence' });
    expect(decideIntakeIdentity({ handwrittenName: 'Lara Bakri', handwrittenConfidence: NaN, guardianId: PARENT }, thresholds, registry))
      .toEqual({ kind: 'reject', code: 'low_confidence' });
  });

  it('rejects a first name alone unless its confidence reaches the first-name threshold', () => {
    expect(decideIntakeIdentity({ handwrittenName: 'Lara', handwrittenConfidence: 0.8, guardianId: PARENT }, thresholds, registry))
      .toEqual({ kind: 'reject', code: 'first_name_only' });
    expect(decideIntakeIdentity({ handwrittenName: 'Lara', handwrittenConfidence: 0.95, guardianId: PARENT }, thresholds, registry))
      .toEqual({ kind: 'accept', studentId: LARA });
  });

  it('never files a different Lara under Lara Bakri', () => {
    expect(decideIntakeIdentity({ handwrittenName: 'Lara Abdallah', handwrittenConfidence: 0.99, guardianId: PARENT }, thresholds, registry))
      .toEqual({ kind: 'reject', code: 'unregistered_name' });
  });

  it('rejects an uploader who is not a guardian of the matched student', () => {
    expect(decideIntakeIdentity({ handwrittenName: 'Maya Bakri', handwrittenConfidence: 0.99, guardianId: OTHER_PARENT }, thresholds, registry))
      .toEqual({ kind: 'reject', code: 'not_guardian' });
    expect(decideIntakeIdentity({ handwrittenName: 'Maya Bakri', handwrittenConfidence: 0.99 }, thresholds, registry))
      .toEqual({ kind: 'reject', code: 'not_guardian' });
  });

  it('reports an ambiguous first name as ambiguous', () => {
    const ambiguous: IntakeIdentityRegistry = { matchName: () => ({ kind: 'ambiguous' }), guardianIds: () => [PARENT] };
    expect(decideIntakeIdentity({ handwrittenName: 'Lara', handwrittenConfidence: 0.99, guardianId: PARENT }, thresholds, ambiguous))
      .toEqual({ kind: 'reject', code: 'ambiguous_name' });
  });

  it('accepts a caller studentId (id or full name) without a handwriting confidence, but checks the guardian', () => {
    expect(decideIntakeIdentity({ callerStudentId: LARA, guardianId: PARENT }, thresholds, registry))
      .toEqual({ kind: 'accept', studentId: LARA });
    expect(decideIntakeIdentity({ callerStudentId: 'Maya Bakri', guardianId: PARENT }, thresholds, registry))
      .toEqual({ kind: 'accept', studentId: MAYA });
    expect(decideIntakeIdentity({ callerStudentId: LARA, guardianId: OTHER_PARENT }, thresholds, registry))
      .toEqual({ kind: 'reject', code: 'not_guardian' });
  });

  it('never accepts a caller-supplied bare first name, even when it is unique', () => {
    expect(decideIntakeIdentity({ callerStudentId: 'Lara', guardianId: PARENT }, thresholds, registry))
      .toEqual({ kind: 'reject', code: 'unregistered_name' });
  });

  it('rejects when there is no name and no caller studentId, and never defaults to a child', () => {
    expect(decideIntakeIdentity({ guardianId: PARENT }, thresholds, registry)).toEqual({ kind: 'reject', code: 'no_name' });
    expect(decideIntakeIdentity({ handwrittenName: '   ', guardianId: PARENT }, thresholds, registry)).toEqual({ kind: 'reject', code: 'no_name' });
  });

  it('fails loudly on a threshold outside 0..1 or not a number', () => {
    expect(() => decideIntakeIdentity({ callerStudentId: LARA, guardianId: PARENT }, { minConfidence: NaN, firstNameMinConfidence: 0.9 }, registry))
      .toThrow(RangeError);
    expect(() => decideIntakeIdentity({ callerStudentId: LARA, guardianId: PARENT }, { minConfidence: 0.6, firstNameMinConfidence: 1.5 }, registry))
      .toThrow(RangeError);
  });
});
