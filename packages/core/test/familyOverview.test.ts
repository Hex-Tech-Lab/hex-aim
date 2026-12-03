import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LmsSnapshot } from '@hex-aim/types';
import { normaliseLmsSnapshot, percentOf, renderFamilyOverview, trendOf } from '../src/progress/familyOverview.js';
import { StudentRegistry, resetStudentRegistryForTests } from '../src/identity/StudentRegistry.js';

// Two-child registry with distinct first names. Test IDs follow ADR-006's opaque format.
const A = 'stu_aaaaaaaaaaaa';
const B = 'stu_bbbbbbbbbbbb';
const TWO_CHILDREN = JSON.stringify([
  { id: A, displayName: 'Alpha Test', displayNameAr: 'ألفا', enrolments: [{ schoolId: 'school-test-1', yearGroup: 'Y4', from: '2026-09-01', to: null }] },
  { id: B, displayName: 'Beta Test', displayNameAr: 'بيتا', enrolments: [{ schoolId: 'school-test-1', yearGroup: 'Y4', from: '2026-09-01', to: null }] },
]);

const snapshot: LmsSnapshot = {
  updated: '2026-11-11',
  subjectProgress: { 'Humanities Y4 A': { [A]: 85.43, [B]: 90.62 } },
  records: [
    { subject: 'Humanities Y4 A', item: 'S1W3 Quiz 1-2', date: '2026-09-24', kind: 'quiz', scores: { [A]: [9, 10], [B]: [8, 10] } },
    { subject: 'Humanities Y4 A', item: 'S1W5 Quiz 2-3', date: '2026-10-07', kind: 'quiz', scores: { [A]: [3, 6], [B]: [5, 6] } },
    { subject: 'Unlabelled', item: 'S1MID1-4', date: '2026-11-10', kind: 'exam', scores: { [A]: [25, 30], [B]: [29, 30] } },
  ],
};

beforeEach(() => {
  vi.stubEnv('STUDENT_REGISTRY_JSON', TWO_CHILDREN);
  vi.stubEnv('STUDENT_REGISTRY_PATH', '');
  resetStudentRegistryForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetStudentRegistryForTests();
});

describe('percentOf', () => {
  it('rounds to two decimals and guards zero totals', () => {
    expect(percentOf([25, 30])).toBe(83.33);
    expect(percentOf([29, 30])).toBe(96.67);
    expect(percentOf([0, 0])).toBe(0);
  });
});

describe('trendOf', () => {
  it('takes first and latest graded item by date', () => {
    expect(trendOf(snapshot.records, A)).toEqual({ first: 90, latest: 83.33 });
    expect(trendOf(snapshot.records, B)).toEqual({ first: 80, latest: 96.67 });
  });
  it('returns null when nothing is graded', () => {
    expect(trendOf([], A)).toBeNull();
  });
  it('returns null when a student has no score on the graded items', () => {
    expect(trendOf(snapshot.records, 'stu_zzzzzzzzzzzz')).toBeNull();
  });
});

describe('renderFamilyOverview', () => {
  it('shows stored figures, not constants', () => {
    const out = renderFamilyOverview(snapshot, 'en');
    expect(out).toContain('85%');
    expect(out).toContain('91%');
    expect(out).not.toContain('94%');
    expect(out).not.toContain('96% 🟢');
  });
  it('shows the explicit no-data label, never a dash, for subjects without data', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = renderFamilyOverview(snapshot, 'en');
    expect(out).toContain('Science');
    expect(out).toContain('no data');
    expect(out).not.toContain('—');
    expect(warn.mock.calls.map((args) => args.join(' ')).join('\n')).toContain(`student=${A}`);
  });
  it('uses registry first names in the table header', () => {
    const out = renderFamilyOverview(snapshot, 'en');
    expect(out).toContain('Alpha');
    expect(out).toContain('Beta');
    expect(out).not.toContain('Alpha Test');
  });
  it('states the snapshot date as data as of', () => {
    expect(renderFamilyOverview(snapshot, 'en').split('\n')[0]).toBe('data as of 2026-11-11');
  });
  it('says so plainly when no snapshot exists', () => {
    expect(renderFamilyOverview(null, 'en')).toMatch(/No school results recorded yet/);
    expect(renderFamilyOverview(null, 'ar')).toMatch(/لا توجد نتائج/);
  });
});

describe('normaliseLmsSnapshot (dual-read, ADR-006)', () => {
  const registry = StudentRegistry.parse(TWO_CHILDREN, 'test-fixture');

  it('maps legacy first-name keys to student IDs and leaves the stored object unchanged', () => {
    const legacy: LmsSnapshot = {
      updated: '2026-11-01',
      subjectProgress: { 'Maths Y4 A': { Alpha: 70, Beta: 60 } },
      records: [{ subject: 'Maths Y4 A', item: 'Quiz 1', date: '2026-10-01', kind: 'quiz', scores: { Alpha: [7, 10], Beta: [6, 10] } }],
    };
    const out = normaliseLmsSnapshot(legacy, registry);
    expect(out.subjectProgress['Maths Y4 A']).toEqual({ [A]: 70, [B]: 60 });
    expect(out.records[0]?.scores).toEqual({ [A]: [7, 10], [B]: [6, 10] });
    expect(out.updated).toBe('2026-11-01');
    expect(legacy.subjectProgress['Maths Y4 A']).toEqual({ Alpha: 70, Beta: 60 });
    expect(legacy.records[0]?.scores).toEqual({ Alpha: [7, 10], Beta: [6, 10] });
  });

  it('keeps the ID-keyed value when a child has both keys', () => {
    const mixed: LmsSnapshot = {
      updated: '2026-11-01',
      subjectProgress: { 'Maths Y4 A': { Alpha: 70, [A]: 75 } },
      records: [],
    };
    expect(normaliseLmsSnapshot(mixed, registry).subjectProgress['Maths Y4 A']).toEqual({ [A]: 75 });
  });

  it('skips an ambiguous first name and an unknown name, and logs only the count', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const clash = new StudentRegistry([
      { id: A, displayName: 'Alpha Test', enrolments: [] },
      { id: B, displayName: 'Alpha Other', enrolments: [] },
    ]);
    const out = normaliseLmsSnapshot(
      { updated: '2026-11-01', subjectProgress: { 'Maths Y4 A': { Alpha: 70, Zed: 5 } }, records: [] },
      clash,
    );
    expect(out.subjectProgress['Maths Y4 A']).toEqual({});
    const logged = warn.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(logged).toContain('2 legacy LMS key(s)');
    expect(logged).not.toContain('Alpha');
    expect(logged).not.toContain('Zed');
  });
});
