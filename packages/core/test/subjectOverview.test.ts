import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssessmentSubmission, LmsSnapshot } from '@hex-aim/types';
import {
  dedupeAssessments,
  lmsSubjectKey,
  renderSubjectOverview,
  subjectStats,
  topErrors,
} from '../src/progress/subjectOverview.js';
import { resetStudentRegistryForTests } from '../src/identity/StudentRegistry.js';

// Two-child registry with distinct first names, so the child labels are unambiguous in tests.
const TWO_CHILDREN = JSON.stringify([
  { id: 'stu_aaaaaaaaaaaa', displayName: 'Alpha Test', displayNameAr: 'ألفا', enrolments: [{ schoolId: 'school-test-1', yearGroup: 'Y4', from: '2026-09-01', to: null }] },
  { id: 'stu_bbbbbbbbbbbb', displayName: 'Beta Test', displayNameAr: 'بيتا', enrolments: [{ schoolId: 'school-test-1', yearGroup: 'Y4', from: '2026-09-01', to: null }] },
]);

// Same test uploaded again under a new photo URL: identical content, new source.
function maths(photo: number): AssessmentSubmission {
  return {
    id: `sub_stu_aaaaaaaaaaaa_maths_${photo}`,
    canonicalMasterId: 'master_asten-college:Y4:maths:w3',
    studentId: 'stu_aaaaaaaaaaaa',
    subjectId: 'maths',
    date: '2026-10-25',
    termWeek: 3,
    rawScore: 1,
    totalScore: 3,
    percentage: 33,
    items: [
      { qNum: '1', conceptCode: 'Y4.MATH.NPV.EMPTY_COLUMNS', studentAnswer: '24,16', correctAnswer: '24,106', status: 'fail', errorClass: 'ERR_PHANTOM_ZERO', cognitiveFactor: 'empty_column_omission' },
      { qNum: '2', conceptCode: 'Y4.MATH.NPV.NEGATIVE_NUMBERS', studentAnswer: '-4, -1, 0, 3', correctAnswer: '-4, -1, 0, 3', status: 'pass', errorClass: 'NONE', cognitiveFactor: 'none' },
      { qNum: '3', conceptCode: 'Y4.MATH.NPV.WRITING_NUMBERS', studentAnswer: '03', correctAnswer: '30', status: 'fail', errorClass: 'ERR_TRANSPOSITION', cognitiveFactor: 'working_memory_rush' },
    ],
    sourceImageUrls: [`https://example.test/photos/file_${photo}.jpg`],
  };
}

const englishTest: AssessmentSubmission = {
  id: 'sub_stu_bbbbbbbbbbbb_english_1',
  canonicalMasterId: 'master_asten-college:Y4:english:w1',
  studentId: 'stu_bbbbbbbbbbbb',
  subjectId: 'english',
  date: '2026-10-26',
  termWeek: 1,
  rawScore: 14,
  totalScore: 15,
  percentage: 93,
  items: [
    { qNum: 'Vocab.B.3', conceptCode: 'Y4.ENG.VOCAB.CONTEXT', studentAnswer: 'braid', correctAnswer: 'braided', status: 'fail', errorClass: 'ERR_GRAMMAR_INFLECTION', cognitiveFactor: 'tense_agreement_omission' },
  ],
  sourceImageUrls: ['https://example.test/photos/stu_bbbbbbbbbbbb_1.jpg'],
};

const snapshot: LmsSnapshot = {
  updated: '2026-11-11',
  subjectProgress: {
    'Maths Y4 A': { stu_aaaaaaaaaaaa: 82.7, stu_bbbbbbbbbbbb: 0 },
    'Humanities Y4 A': { stu_aaaaaaaaaaaa: 85.43, stu_bbbbbbbbbbbb: 90.62 },
  },
  records: [],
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

describe('dedupeAssessments', () => {
  it('counts 12 copies of one test as one test and keeps every photo URL', () => {
    const copies = Array.from({ length: 12 }, (_, i) => maths(i + 3));
    const unique = dedupeAssessments(copies);
    expect(unique).toHaveLength(1);
    expect(unique[0]?.sourceImageUrls).toHaveLength(12);
  });

  it('keeps tests on different dates separate', () => {
    const later = { ...maths(99), date: '2026-10-30' };
    expect(dedupeAssessments([maths(1), later])).toHaveLength(2);
  });
});

describe('subjectStats', () => {
  it('reports the first child maths as one test at 33%, not 12 tests', () => {
    const stats = subjectStats(Array.from({ length: 12 }, (_, i) => maths(i + 3)));
    expect(stats.maths).toEqual({ tests: 1, avgPct: 33.33, latestPct: 33.33, latestDate: '2026-10-25' });
  });
});

describe('lmsSubjectKey', () => {
  it('maps LMS labels to assessment subject ids', () => {
    expect(lmsSubjectKey('Maths Y4 A')).toBe('maths');
    expect(lmsSubjectKey('Arabic Social Studies Y4 A')).toBe('arabic social studies');
  });
});

describe('renderSubjectOverview', () => {
  it('renders one monospace table: a row per subject, LMS and test columns per child', () => {
    const text = renderSubjectOverview(snapshot, Array.from({ length: 12 }, (_, i) => maths(i + 3)), [englishTest], 'en');
    expect(text).toContain('<pre>');
    expect(text).toContain('</pre>');
    const rows = text.split('\n');
    const mathsRow = rows.find((r) => r.startsWith('Maths'));
    expect(mathsRow).toBeDefined();
    expect(mathsRow).toContain('82.7%');
    expect(mathsRow).toContain('1 · 33%');
    const englishRow = rows.find((r) => r.startsWith('English'));
    expect(englishRow).toContain('no data');
    expect(englishRow).toContain('1 · 93%');
  });

  it('uses the registry first names as column headers, never full names', () => {
    const text = renderSubjectOverview(snapshot, [maths(1)], [englishTest], 'en');
    expect(text).toContain('Alpha LMS');
    expect(text).toContain('Beta tests');
    expect(text).not.toContain('Alpha Test');
  });

  it('shows the explicit no-data label for a missing record, and logs only the student ID', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const text = renderSubjectOverview(snapshot, [], [], 'en');
    const rows = text.split('\n');
    expect(rows.find((r) => r.startsWith('Maths'))).toContain('82.7%');
    expect(rows.find((r) => r.startsWith('Maths'))).toContain('no data');
    expect(rows.find((r) => r.startsWith('Humanities'))).toContain('85.4%');
    const logged = warn.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(logged).toContain('student=stu_aaaaaaaaaaaa');
    expect(logged).not.toContain('Alpha');
    expect(logged).not.toContain('Beta');
  });

  it('shows the stored snapshot date above the table, unchanged', () => {
    const text = renderSubjectOverview(snapshot, [maths(1)], [], 'en');
    expect(text.split('\n')[0]).toBe('data as of 2026-11-11');
  });

  it('shows no date line when there is no snapshot, rather than inventing one', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const text = renderSubjectOverview(null, [maths(1)], [], 'en');
    expect(text).not.toContain('data as of');
    expect(text.split('\n').find((r) => r.startsWith('Maths'))).toContain('no data');
  });

  it('escapes HTML characters inside the pre block', () => {
    const text = renderSubjectOverview(snapshot, [maths(1)], [], 'en');
    expect(text).not.toMatch(/<pre>[^<]*<[a-z]/);
  });
});

describe('topErrors', () => {
  it('counts failing concepts once per test copy group', () => {
    const errs = topErrors(Array.from({ length: 12 }, (_, i) => maths(i + 3)));
    expect(errs[0]).toEqual({ code: 'Y4.MATH.NPV.EMPTY_COLUMNS', errorClass: 'ERR_PHANTOM_ZERO', count: 1 });
    expect(errs.find((e) => e.errorClass === 'NONE')).toBeUndefined();
  });
});
