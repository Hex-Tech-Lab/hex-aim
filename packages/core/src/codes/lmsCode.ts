/**
 * LMS item codes. These are a funnel, not an identifier: a code narrows the pool of
 * candidate tests to one week, and the pool is then checked against the content.
 *
 * Shapes seen in the real LMS pages (deduced from them, not assumed):
 *   Y4S1W1CW2 - 13 2 Place Value-2   classwork: year 4, term 1, week 1, classwork #2, running item 2
 *   S1W3Q1-1                         quiz: term 1, week 3, quiz #1, running item 1
 *   S1W5 Quiz 2-3                    quiz (title form): term 1, week 5, quiz #2, running item 3
 *   S1MID1-4                         midterm #1, running item 4
 *   S1W8HW1                          homework: term 1, week 8, homework #1 (no running counter seen yet)
 *   Attendance-14                    attendance, running item 14
 *   Attendance and Behaviour-1       attendance, running item 1
 * The trailing "-N" is a running counter per item type. Codes can change, so every
 * shape is matched explicitly and anything else returns null (no narrowing).
 */

export type LmsKind = 'classwork' | 'quiz' | 'midterm' | 'homework' | 'attendance';

export interface LmsCode {
  kind: LmsKind;
  term?: number;
  week?: number;
  typeIndex?: number;
  runningItem: number;
}

export function parseLmsCode(text: string): LmsCode | null {
  const t = text.trim();

  const classwork = t.match(/Y\d+S(\d)W(\d+)CW(\d+)\s*-\s*.*?-(\d+)$/);
  if (classwork) {
    return { kind: 'classwork', term: Number(classwork[1]), week: Number(classwork[2]), typeIndex: Number(classwork[3]), runningItem: Number(classwork[4]) };
  }

  const quizCode = t.match(/^S(\d)W(\d+)Q(\d+)-(\d+)$/);
  if (quizCode) {
    return { kind: 'quiz', term: Number(quizCode[1]), week: Number(quizCode[2]), typeIndex: Number(quizCode[3]), runningItem: Number(quizCode[4]) };
  }

  const quizTitle = t.match(/^S(\d)W(\d+)\s+Quiz\s+(\d+)-(\d+)$/i);
  if (quizTitle) {
    return { kind: 'quiz', term: Number(quizTitle[1]), week: Number(quizTitle[2]), typeIndex: Number(quizTitle[3]), runningItem: Number(quizTitle[4]) };
  }

  const midterm = t.match(/^S(\d)MID(\d+)-(\d+)$/i);
  if (midterm) {
    return { kind: 'midterm', term: Number(midterm[1]), typeIndex: Number(midterm[2]), runningItem: Number(midterm[3]) };
  }

  const homework = t.match(/^S(\d)W(\d+)HW(\d+)(?:-(\d+))?$/i);
  if (homework) {
    return {
      kind: 'homework',
      term: Number(homework[1]),
      week: Number(homework[2]),
      typeIndex: Number(homework[3]),
      runningItem: homework[4] ? Number(homework[4]) : 0,
    };
  }

  const attendance = t.match(/^Attendance(?:\s+and\s+Behaviour)?-(\d+)$/i);
  if (attendance) {
    return { kind: 'attendance', runningItem: Number(attendance[1]) };
  }

  return null;
}

/** Calendar window (ISO dates) for a term-week label such as "S1W3", from the registry map. */
export type WeekWindows = Record<string, [string, string]>;

/**
 * The date window a code points to. Returns null when the week is not in the map, so the
 * caller keeps the full pool rather than guessing. A window narrows the pool; it never
 * identifies the child on its own.
 */
export function dateWindowForCode(code: LmsCode, windows: WeekWindows): [string, string] | null {
  if (code.term === undefined || code.week === undefined) return null;
  return windows[`S${code.term}W${code.week}`] ?? null;
}
