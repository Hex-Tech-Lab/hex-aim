import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  StudentIdentityVault,
  DynamicPresentationHydrator,
  resetStudentRegistryForTests,
  UnknownStudentError,
} from '../src/index.js';

// Generic fixture only (ADR-006): no real names, schools or guardian details in the repository.
const FIXTURE_REGISTRY = JSON.stringify([
  {
    id: 'stu_aaaaaaaaaaaa',
    displayName: 'Student A',
    parentTitle: 'Mum',
    guardianIds: ['guardian_test_1'],
    enrolments: [
      { schoolId: 'school-test-1', yearGroup: 'Y4', from: '2026-09-01', to: '2027-07-31' },
      { schoolId: 'school-test-2', yearGroup: 'Y5', from: '2027-09-01', to: null },
    ],
  },
  {
    id: 'stu_bbbbbbbbbbbb',
    displayName: 'Student B',
    enrolments: [{ schoolId: 'school-test-1', yearGroup: 'Y4', from: '2026-09-01', to: null }],
  },
]);

describe('ADR-002 / ADR-006 Decoupled Identity Vault & Dynamic Hydration', () => {
  const vault = StudentIdentityVault.getInstance();

  beforeEach(() => {
    vi.stubEnv('STUDENT_REGISTRY_JSON', FIXTURE_REGISTRY);
    vi.stubEnv('STUDENT_REGISTRY_PATH', '');
    resetStudentRegistryForTests();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetStudentRegistryForTests();
  });

  it('resolves display names and opaque IDs to the immutable student ID', () => {
    expect(vault.resolveStudentUid('stu_aaaaaaaaaaaa')).toBe('stu_aaaaaaaaaaaa');
    expect(vault.resolveStudentUid('STUDENT A')).toBe('stu_aaaaaaaaaaaa');
    expect(vault.resolveStudentUid('student b')).toBe('stu_bbbbbbbbbbbb');
  });

  it('fails loudly for an unknown student instead of inventing an ID', () => {
    expect(() => vault.resolveStudentUid('stu_does_not_exist')).toThrow(UnknownStudentError);
    expect(() => vault.resolveStudentUid('Unlisted Name')).toThrow(UnknownStudentError);
    expect(vault.getIdentity('stu_does_not_exist')).toBeNull();
  });

  it('retrieves the identity record from the registry at the authorised boundary', () => {
    const identity = vault.getIdentity('stu_aaaaaaaaaaaa');
    expect(identity).toBeTruthy();
    expect(identity?.displayName).toBe('Student A');
    expect(identity?.preferredParentTitle).toBe('Mum');
    expect(identity?.guardianIds).toEqual(['guardian_test_1']);
    expect(identity?.status).toBe('active');
  });

  it('hydrates an anonymous sprint artifact with the year group from the dated enrolment', () => {
    const egress = DynamicPresentationHydrator.hydrateSprintEgress('stu_aaaaaaaaaaaa', 'Science', 8, 'pdf', '2026-10-01');

    expect(egress.displayName).toBe('Student A');
    expect(egress.egressFilename).toBe('Student A_Science_Y4_Sprint_W8.pdf');
    expect(egress.egressCaption).toContain("Student A's Science Sprint Pack");
    expect(egress.internalUid).toBe('stu_aaaaaaaaaaaa');
  });

  it('uses the year group of the enrolment that covers the date (Y5 after the move)', () => {
    const egress = DynamicPresentationHydrator.hydrateSprintEgress('stu_aaaaaaaaaaaa', 'Science', 1, 'pdf', '2027-10-01');
    expect(egress.egressFilename).toBe('Student A_Science_Y5_Sprint_W1.pdf');
  });

  it('hydrates a parent guide with the parent title from the registry', () => {
    const egress = DynamicPresentationHydrator.hydrateGuideEgress('stu_bbbbbbbbbbbb', 'Science', 8, 'pdf', '2026-10-01');

    expect(egress.displayName).toBe('Student B');
    expect(egress.parentSalutation).toBe('Parent');
    expect(egress.egressFilename).toBe('Parents_Student B_Science_Socratic_Guide_W8.pdf');
    expect(egress.egressCaption).toContain("Parent's Socratic Guide for Student B");
  });

  it('throws on hydration for an unknown student', () => {
    expect(() => DynamicPresentationHydrator.hydrateSprintEgress('stu_nobody_x', 'Science', 1)).toThrow(
      UnknownStudentError
    );
  });
});
