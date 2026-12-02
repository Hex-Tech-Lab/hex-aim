import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  StudentRegistry,
  StudentRegistryError,
  UnknownStudentError,
  cairoTodayIso,
  getStudentRegistry,
  resetStudentRegistryForTests,
  generateOpaqueStudentId,
  isOpaqueStudentId,
  OPAQUE_STUDENT_ID_PATTERN,
} from '../src/index.js';

// Generic fixtures only (ADR-006).
const ENTRIES = [
  {
    id: 'stu_aaaaaaaaaaaa',
    displayName: 'Student A',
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
];
const JSON_TEXT = JSON.stringify(ENTRIES);

describe('StudentRegistry loader (ADR-006)', () => {
  beforeEach(() => {
    vi.stubEnv('STUDENT_REGISTRY_JSON', '');
    vi.stubEnv('STUDENT_REGISTRY_PATH', '');
    resetStudentRegistryForTests();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetStudentRegistryForTests();
  });

  it('fails loudly when neither STUDENT_REGISTRY_JSON nor STUDENT_REGISTRY_PATH is set', () => {
    expect(() => getStudentRegistry()).toThrow(StudentRegistryError);
    expect(() => getStudentRegistry()).toThrow(/STUDENT_REGISTRY_JSON or STUDENT_REGISTRY_PATH/);
  });

  it('loads inline JSON from STUDENT_REGISTRY_JSON', () => {
    vi.stubEnv('STUDENT_REGISTRY_JSON', JSON_TEXT);
    const reg = getStudentRegistry();
    expect(reg.ids()).toEqual(['stu_aaaaaaaaaaaa', 'stu_bbbbbbbbbbbb']);
    expect(reg.displayName('stu_aaaaaaaaaaaa')).toBe('Student A');
  });

  it('loads from a private file at STUDENT_REGISTRY_PATH', () => {
    const dir = mkdtempSync(join(tmpdir(), 'registry-test-'));
    try {
      const file = join(dir, 'registry.json');
      writeFileSync(file, JSON_TEXT, 'utf8');
      vi.stubEnv('STUDENT_REGISTRY_PATH', file);
      expect(getStudentRegistry().ids()).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails loudly when STUDENT_REGISTRY_PATH points at a missing file, without echoing the path contents', () => {
    vi.stubEnv('STUDENT_REGISTRY_PATH', join(tmpdir(), 'no-such-registry-file-xyz.json'));
    expect(() => getStudentRegistry()).toThrow(/STUDENT_REGISTRY_PATH \(ENOENT\)/);
  });

  it('rejects invalid JSON', () => {
    expect(() => StudentRegistry.parse('{not json', 'test')).toThrow(/not valid JSON/);
  });

  it('rejects duplicate IDs, bad IDs, blank display names, bad dates and overlapping enrolments', () => {
    const dup = JSON.stringify([ENTRIES[0], ENTRIES[0]]);
    expect(() => StudentRegistry.parse(dup, 'test')).toThrow(/duplicate id/);

    // Two entries sharing a name (case-insensitively) would make resolve() pick one silently.
    const dupName = JSON.stringify([ENTRIES[0], { ...ENTRIES[1], displayName: 'student a' }]);
    expect(() => StudentRegistry.parse(dupName, 'test')).toThrow(/duplicate display name/);
    expect(() => StudentRegistry.parse(dupName, 'test')).not.toThrow(/student a/i);

    const badId = JSON.stringify([{ ...ENTRIES[0], id: 'Bad-ID-01' }]);
    expect(() => StudentRegistry.parse(badId, 'test')).toThrow(/invalid id/);

    // Name-shaped IDs must be rejected: the generator never produces them (ADR-006).
    const nameShaped = JSON.stringify([{ ...ENTRIES[0], id: 'stu_lara' }]);
    expect(() => StudentRegistry.parse(nameShaped, 'test')).toThrow(/invalid id/);

    const blank = JSON.stringify([{ ...ENTRIES[0], displayName: '   ' }]);
    expect(() => StudentRegistry.parse(blank, 'test')).toThrow(/displayName/);

    const badDate = JSON.stringify([
      { ...ENTRIES[0], enrolments: [{ schoolId: 's', yearGroup: 'Y4', from: '01/09/2026', to: null }] },
    ]);
    expect(() => StudentRegistry.parse(badDate, 'test')).toThrow(/YYYY-MM-DD/);

    const overlap = JSON.stringify([
      {
        ...ENTRIES[0],
        enrolments: [
          { schoolId: 's1', yearGroup: 'Y4', from: '2026-09-01', to: '2027-08-31' },
          { schoolId: 's2', yearGroup: 'Y5', from: '2027-08-01', to: null },
        ],
      },
    ]);
    expect(() => StudentRegistry.parse(overlap, 'test')).toThrow(/overlap/);
  });

  it('fails loudly for an unknown student ID', () => {
    const reg = StudentRegistry.parse(JSON_TEXT, 'test');
    expect(() => reg.get('stu_mmmmmmmmmmmm')).toThrow(UnknownStudentError);
    expect(() => reg.displayName('stu_mmmmmmmmmmmm')).toThrow(UnknownStudentError);
  });

  it('never echoes a display name in the error for unrecognised input', () => {
    const reg = StudentRegistry.parse(JSON_TEXT, 'test');
    try {
      reg.resolve('Some Typed Name');
      throw new Error('expected resolve to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(UnknownStudentError);
      expect((err as Error).message).not.toContain('Some Typed Name');
    }
  });

  it('looks up the enrolment that covers a date', () => {
    const reg = StudentRegistry.parse(JSON_TEXT, 'test');
    expect(reg.enrolmentOn('stu_aaaaaaaaaaaa', '2026-10-01')?.yearGroup).toBe('Y4');
    expect(reg.enrolmentOn('stu_aaaaaaaaaaaa', '2027-10-01')?.yearGroup).toBe('Y5');
    expect(reg.enrolmentOn('stu_aaaaaaaaaaaa', '2027-08-15')).toBeNull(); // gap between enrolments
    expect(reg.enrolmentOn('stu_aaaaaaaaaaaa', '2026-08-31')).toBeNull(); // before first enrolment
    expect(reg.enrolmentOn('stu_bbbbbbbbbbbb', '2031-01-01')?.yearGroup).toBe('Y4'); // open-ended
  });

  it('rejects a malformed query date', () => {
    const reg = StudentRegistry.parse(JSON_TEXT, 'test');
    expect(() => reg.enrolmentOn('stu_aaaaaaaaaaaa', 'last Tuesday')).toThrow(/YYYY-MM-DD/);
  });

  it('resolves display names case-insensitively and defaults to the configured or first student', () => {
    const reg = StudentRegistry.parse(JSON_TEXT, 'test', { defaultId: 'stu_bbbbbbbbbbbb' });
    expect(reg.resolve('STUDENT a')).toBe('stu_aaaaaaaaaaaa');
    expect(reg.resolve('')).toBe('stu_bbbbbbbbbbbb');
    expect(StudentRegistry.parse(JSON_TEXT, 'test').defaultId()).toBe('stu_aaaaaaaaaaaa');
  });

  it('uses the registry parent title, else the default parent title', () => {
    const reg = StudentRegistry.parse(
      JSON.stringify([{ ...ENTRIES[0], parentTitle: 'Dad' }, ENTRIES[1]]),
      'test',
      { defaultParentTitle: 'Guardian' }
    );
    expect(reg.parentTitle('stu_aaaaaaaaaaaa')).toBe('Dad');
    expect(reg.parentTitle('stu_bbbbbbbbbbbb')).toBe('Guardian');
  });

  it('computes today in Cairo time, never UTC', () => {
    // 2026-12-01 23:30 UTC is already 2026-12-02 in Cairo (UTC+2).
    expect(cairoTodayIso(new Date('2026-12-01T23:30:00Z'))).toBe('2026-12-02');
    expect(cairoTodayIso()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('Opaque student ID generator (ADR-006)', () => {
  it('produces stu_ plus 12 base32 characters for a fixed random source', () => {
    expect(generateOpaqueStudentId(() => Buffer.alloc(8, 0x00))).toBe('stu_aaaaaaaaaaaa');
    expect(generateOpaqueStudentId(() => Buffer.alloc(8, 0xff))).toBe('stu_777777777777');
  });

  it('uses only the top 60 bits of the source', () => {
    // 0x0f in the low nibble of the last byte must not change the output.
    const a = generateOpaqueStudentId(() => Buffer.from([1, 2, 3, 4, 5, 6, 7, 0x00]));
    const b = generateOpaqueStudentId(() => Buffer.from([1, 2, 3, 4, 5, 6, 7, 0x0f]));
    expect(a).toBe(b);
  });

  it('matches the documented pattern and contains no separators or names', () => {
    for (let i = 0; i < 200; i++) {
      const id = generateOpaqueStudentId();
      expect(id).toMatch(OPAQUE_STUDENT_ID_PATTERN);
      expect(isOpaqueStudentId(id)).toBe(true);
    }
  });

  it('produces no collisions in a sample of 20,000 IDs', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20000; i++) seen.add(generateOpaqueStudentId());
    expect(seen.size).toBe(20000);
  });

  it('fails loudly when the random source returns too few bytes', () => {
    expect(() => generateOpaqueStudentId(() => Buffer.alloc(4))).toThrow(/fewer than 8 bytes/);
  });
});
