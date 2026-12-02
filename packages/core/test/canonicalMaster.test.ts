import { describe, it, expect, beforeEach } from 'vitest';
import { CanonicalDeduplicator } from '../src/dedup/CanonicalDeduplicator.js';
import type { AssessmentItem, CanonicalAssessmentMaster } from '@hex-aim/types';

describe('Wave 10: Canonical Assessment Master Deduplication & Delta Ingestion', () => {
  // In-memory mock store adhering to hexagonal boundary
  let masterStore: Map<string, CanonicalAssessmentMaster>;

  beforeEach(() => {
    masterStore = new Map();
  });

  const mockFindCanonicalMaster = async (
    schoolId: string,
    yearGroup: string,
    subjectId: string,
    termWeek: number
  ): Promise<CanonicalAssessmentMaster | null> => {
    const targetSchool = schoolId.toLowerCase().trim();
    const targetYear = yearGroup.toUpperCase().trim();
    const targetSubject = subjectId.toLowerCase().trim();

    for (const master of masterStore.values()) {
      if (
        master.schoolId.toLowerCase().trim() === targetSchool &&
        master.yearGroup.toUpperCase().trim() === targetYear &&
        master.subjectId.toLowerCase().trim() === targetSubject &&
        master.termWeek === termWeek
      ) {
        return { ...master };
      }
    }
    return null;
  };

  const sampleItemsStudentA: AssessmentItem[] = [
    {
      qNum: 'Q1',
      conceptCode: 'Y4.MATH.NPV.EMPTY_COLUMNS',
      studentAnswer: '246',
      correctAnswer: '24,006',
      status: 'fail',
      errorClass: 'ERR_PHANTOM_ZERO',
    },
    {
      qNum: 'Q2',
      conceptCode: 'Y4.MATH.NPV.NEGATIVE_NUMBERS',
      studentAnswer: '-4 > -1',
      correctAnswer: '-1 > -4',
      status: 'fail',
      errorClass: 'ERR_NEGATIVE_MAGNITUDE_INVERSION',
    },
    {
      qNum: 'Q3',
      conceptCode: 'Y4.MATH.NPV.WRITING_NUMBERS',
      studentAnswer: '5,020',
      correctAnswer: '5,020',
      status: 'pass',
    },
  ];

  const sampleItemsStudentB: AssessmentItem[] = [
    {
      qNum: 'Q1',
      conceptCode: 'Y4.MATH.NPV.EMPTY_COLUMNS',
      studentAnswer: '24,006',
      correctAnswer: '24,006',
      status: 'pass',
    },
    {
      qNum: 'Q2',
      conceptCode: 'Y4.MATH.NPV.NEGATIVE_NUMBERS',
      studentAnswer: '-1 > -4',
      correctAnswer: '-1 > -4',
      status: 'pass',
    },
    {
      qNum: 'Q3',
      conceptCode: 'Y4.MATH.NPV.NUMBER_LINE_SCALES',
      studentAnswer: '450',
      correctAnswer: '400',
      status: 'fail',
      errorClass: 'ERR_INTERVAL_DECODE',
    },
  ];

  it('computes deterministic canonical master keys and layout fingerprints', () => {
    const key = CanonicalDeduplicator.computeMasterKey({
      schoolId: 'Asten-College',
      yearGroup: 'y4',
      subjectId: 'Maths',
      termWeek: 8,
    });
    expect(key).toBe('asten-college:Y4:maths:w8');

    const fp1 = CanonicalDeduplicator.computeLayoutFingerprint(sampleItemsStudentA);
    const fp2 = CanonicalDeduplicator.computeLayoutFingerprint(sampleItemsStudentA);
    expect(fp1).toBe(fp2);
    expect(fp1.startsWith('fp_')).toBe(true);
  });

  it('creates a new master on initial student submission and links delta on subsequent peer submission', async () => {
    const dedupCtx = {
      schoolId: 'asten-college',
      yearGroup: 'Y4',
      subjectId: 'maths',
      termWeek: 8,
    };

    // 1. Student A submits first
    let existingMaster = await mockFindCanonicalMaster(
      dedupCtx.schoolId,
      dedupCtx.yearGroup,
      dedupCtx.subjectId,
      dedupCtx.termWeek
    );
    expect(existingMaster).toBeNull();

    const studentAResult = CanonicalDeduplicator.processSubmission(existingMaster, dedupCtx, {
      studentId: 'stu_aaaaaaaaaaaa',
      guardianId: 'guardian_dad',
      rawScore: 1,
      totalScore: 3,
      percentage: 33,
      items: sampleItemsStudentA,
      sourceImageUrls: ['https://example.com/stu_aaaaaaaaaaaa_p1.jpg'],
    });

    expect(studentAResult.isNewMaster).toBe(true);
    expect(studentAResult.master.schemaQuestions.length).toBe(3);
    expect(studentAResult.submission.canonicalMasterId).toBe(studentAResult.master.id);

    // Save master to storage
    masterStore.set(studentAResult.master.id, studentAResult.master);

    // 2. Student B submits for same classroom assessment
    existingMaster = await mockFindCanonicalMaster(
      dedupCtx.schoolId,
      dedupCtx.yearGroup,
      dedupCtx.subjectId,
      dedupCtx.termWeek
    );
    expect(existingMaster).not.toBeNull();
    expect(existingMaster?.id).toBe(studentAResult.master.id);

    const studentBResult = CanonicalDeduplicator.processSubmission(existingMaster, dedupCtx, {
      studentId: 'stu_bbbbbbbbbbbb',
      guardianId: 'guardian_dad',
      rawScore: 2,
      totalScore: 3,
      percentage: 67,
      items: sampleItemsStudentB,
      sourceImageUrls: ['https://example.com/stu_bbbbbbbbbbbb_p1.jpg'],
    });

    expect(studentBResult.isNewMaster).toBe(false);
    expect(studentBResult.master.id).toBe(studentAResult.master.id);
    expect(studentBResult.submission.canonicalMasterId).toBe(studentAResult.master.id);

    // Delta verification
    expect(studentBResult.delta).toBeDefined();
    expect(studentBResult.delta?.matchedQuestionCount).toBe(3);
    expect(studentBResult.delta?.coveragePct).toBe(100);
    expect(studentBResult.delta?.deltaItems[0]?.status).toBe('pass');
    expect(studentBResult.delta?.deltaItems[2]?.errorClass).toBe('ERR_INTERVAL_DECODE');
  });

  it('correctly reports partial coverage when student sheet is incomplete', () => {
    const master: CanonicalAssessmentMaster = {
      id: 'master_test_w8',
      schoolId: 'asten',
      yearGroup: 'Y4',
      subjectId: 'maths',
      termWeek: 8,
      title: 'Maths W8 Test',
      schemaQuestions: [
        { qNum: 'Q1', conceptCode: 'C1', maxMarks: 1, promptText: 'Q1' },
        { qNum: 'Q2', conceptCode: 'C2', maxMarks: 1, promptText: 'Q2' },
        { qNum: 'Q3', conceptCode: 'C3', maxMarks: 1, promptText: 'Q3' },
        { qNum: 'Q4', conceptCode: 'C4', maxMarks: 1, promptText: 'Q4' },
      ],
    };

    const studentItems: AssessmentItem[] = [
      { qNum: 'Q1', conceptCode: 'C1', studentAnswer: '10', status: 'pass' },
      { qNum: 'Q2', conceptCode: 'C2', studentAnswer: '20', status: 'pass' },
    ];

    const delta = CanonicalDeduplicator.extractStudentDelta(master, { items: studentItems });
    expect(delta.matchedQuestionCount).toBe(2);
    expect(delta.unmatchedQuestionCount).toBe(0);
    expect(delta.coveragePct).toBe(50);
  });
});
