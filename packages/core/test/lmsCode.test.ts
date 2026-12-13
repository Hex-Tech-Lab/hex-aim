import { describe, expect, it } from 'vitest';
import { dateWindowForCode, parseLmsCode } from '../src/codes/lmsCode.js';

describe('parseLmsCode, on codes from the real LMS pages', () => {
  it('reads classwork codes and their running item number', () => {
    expect(parseLmsCode('Y4S1W1CW2 - 13 2 Place Value-2')).toEqual({ kind: 'classwork', term: 1, week: 1, typeIndex: 2, runningItem: 2 });
    expect(parseLmsCode('Y4S1W3CW2 - 3 4 Negative Numbers-6')).toEqual({ kind: 'classwork', term: 1, week: 3, typeIndex: 2, runningItem: 6 });
  });

  it('reads quiz codes in both forms', () => {
    expect(parseLmsCode('S1W3Q1-1')).toEqual({ kind: 'quiz', term: 1, week: 3, typeIndex: 1, runningItem: 1 });
    expect(parseLmsCode('S1W5 Quiz 2-3')).toEqual({ kind: 'quiz', term: 1, week: 5, typeIndex: 2, runningItem: 3 });
  });

  it('reads homework codes, e.g. S1W8HW1', () => {
    expect(parseLmsCode('S1W8HW1')).toEqual({ kind: 'homework', term: 1, week: 8, typeIndex: 1, runningItem: 0 });
    expect(parseLmsCode('S1W8HW2-9')).toEqual({ kind: 'homework', term: 1, week: 8, typeIndex: 2, runningItem: 9 });
  });

  it('reads midterm and attendance codes', () => {
    expect(parseLmsCode('S1MID1-4')).toEqual({ kind: 'midterm', term: 1, typeIndex: 1, runningItem: 4 });
    expect(parseLmsCode('Attendance-14')).toEqual({ kind: 'attendance', runningItem: 14 });
    expect(parseLmsCode('Attendance and Behaviour-1')).toEqual({ kind: 'attendance', runningItem: 1 });
  });

  it('returns null for anything it does not recognise, so no narrowing is applied', () => {
    expect(parseLmsCode('Y4S1W9XX7 - something new')).toBeNull();
    expect(parseLmsCode('')).toBeNull();
  });
});

describe('dateWindowForCode (funnel, not identifier)', () => {
  const windows = { S1W3: ['2026-09-28', '2026-10-04'] as [string, string] };

  it('narrows a coded test to its week window when the week is known', () => {
    const code = parseLmsCode('S1W3Q1-1');
    expect(code && dateWindowForCode(code, windows)).toEqual(['2026-09-28', '2026-10-04']);
  });

  it('does not narrow when the week is unknown', () => {
    const code = parseLmsCode('S1W9Q1-1');
    expect(code && dateWindowForCode(code, windows)).toBeNull();
  });
});
