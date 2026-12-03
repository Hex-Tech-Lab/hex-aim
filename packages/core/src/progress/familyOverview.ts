import type { LmsRecord, LmsSnapshot } from '@hex-aim/types';
import { arabicNameAt, displayNameAt, studentIdAt } from '../identity/studentSlots.js';
import type { StudentRegistry } from '../identity/StudentRegistry.js';

export type OverviewLang = 'en' | 'ar';

const LABELS: Record<OverviewLang, { overall: string; trend: string; science: string; maths: string; english: string; noData: string }> = {
  en: { overall: 'Humanities LMS', trend: 'Trend', science: 'Science', maths: 'Maths', english: 'English', noData: 'no data' },
  ar: { overall: 'LMS إنسانيات', trend: 'الاتجاه', science: 'العلوم', maths: 'الرياضيات', english: 'الإنجليزية', noData: 'لا بيانات' },
};

/** LMS source labels (subject labels as the LMS prints them, not child names). */
const LMS_LABEL = {
  humanities: 'Humanities Y4 A',
  science: 'Science Y4 A',
  maths: 'Maths Y4 A',
  english: 'English Y4 A',
} as const;

/** Percentage for one score pair, rounded to two decimals. */
export function percentOf([score, total]: [number, number]): number {
  return total === 0 ? 0 : Math.round((score / total) * 10000) / 100;
}

/** First word of a registry display name, for example "First Surname" gives "First". */
export function firstNameOf(fullName: string): string {
  const trimmed = fullName.trim();
  return trimmed.split(/\s+/)[0] ?? trimmed;
}

/** Table label for the child at a 1-based registry position: the first name, from the registry. */
export function childLabelAt(position: number, lang: OverviewLang): string {
  return firstNameOf(lang === 'ar' ? arabicNameAt(position) : displayNameAt(position));
}

/** The explicit label shown where a record is missing. A missing record never shows a bare dash. */
export function noDataLabel(lang: OverviewLang): string {
  return LABELS[lang].noData;
}

/** Source capture date of the LMS snapshot: its stored `updated` value, unchanged. Null when there is no snapshot. */
export function lmsAsOf(snapshot: LmsSnapshot | null): string | null {
  return snapshot?.updated ? snapshot.updated : null;
}

/** Logs a missing record. Only the subject key and the opaque student ID are logged, never a name. */
export function logMissingRecord(kind: 'LMS' | 'tests' | 'trend', subject: string, studentId: string): void {
  console.warn(`[LmsOverview] missing ${kind} record: subject=${subject} student=${studentId}`);
}

/** LMS percent for one LMS subject label and one student (opaque ID), from a normalised snapshot. Null when absent. */
export function lmsPercent(snapshot: LmsSnapshot | null, subjectLabel: string, studentId: string): number | null {
  const value = snapshot?.subjectProgress?.[subjectLabel]?.[studentId];
  return typeof value === 'number' ? value : null;
}

/**
 * Dual-read for stored LMS snapshots (ADR-006).
 *
 * Legacy snapshots key each child by first name. Current snapshots key children by opaque student ID.
 * This returns a new snapshot keyed by ID, mapping legacy names through the registry. The input is never mutated,
 * so legacy keys stay in storage. When both keys exist for one child, the ID-keyed value wins.
 * A legacy name that matches no child, or more than one, is skipped. The log reports only the count.
 */
export function normaliseLmsSnapshot(snapshot: LmsSnapshot, registry: StudentRegistry): LmsSnapshot {
  // null marks a first name shared by two children: mapping it would be a guess, so it is never mapped.
  const idByFirstName = new Map<string, string | null>();
  for (const id of registry.ids()) {
    const key = firstNameOf(registry.displayName(id)).toLowerCase();
    idByFirstName.set(key, idByFirstName.has(key) ? null : id);
  }
  let skipped = 0;
  const remap = <V>(byKey: Record<string, V>): Record<string, V> => {
    const legacy: Record<string, V> = {};
    const current: Record<string, V> = {};
    for (const [key, value] of Object.entries(byKey)) {
      if (registry.has(key)) {
        current[key] = value;
        continue;
      }
      const id = idByFirstName.get(key.trim().toLowerCase());
      if (!id) {
        skipped += 1;
        continue;
      }
      if (!(id in legacy)) legacy[id] = value;
    }
    return { ...legacy, ...current };
  };

  const subjectProgress: Record<string, Record<string, number>> = {};
  for (const [label, byKey] of Object.entries(snapshot.subjectProgress ?? {})) {
    subjectProgress[label] = remap(byKey);
  }
  const records = (snapshot.records ?? []).map((record) => ({ ...record, scores: remap(record.scores ?? {}) }));
  if (skipped > 0) {
    console.warn(`[LmsOverview] ${skipped} legacy LMS key(s) matched no single registry student and were skipped`);
  }
  return { ...snapshot, subjectProgress, records };
}

/** First and latest graded item (quiz or exam) for one student (opaque ID), by date. */
export function trendOf(records: LmsRecord[], studentId: string): { first: number; latest: number } | null {
  const graded = records
    .filter((r) => r.kind === 'quiz' || r.kind === 'exam')
    .sort((a, b) => (a.date === b.date ? a.item.localeCompare(b.item) : a.date < b.date ? -1 : 1));
  if (graded.length === 0) return null;
  const first = graded[0];
  const latest = graded[graded.length - 1];
  if (!first || !latest) return null;
  const firstScore = first.scores[studentId];
  const latestScore = latest.scores[studentId];
  if (!firstScore || !latestScore) return null;
  return { first: percentOf(firstScore), latest: percentOf(latestScore) };
}

function colour(p: number): string {
  return p >= 90 ? '🟢' : p >= 75 ? '🟡' : '🔴';
}

/**
 * Render the family overview for the bot. Every number comes from the stored LMS snapshot.
 * A subject with no recorded value shows the explicit no-data label and logs the miss (student ID only).
 */
export function renderFamilyOverview(snapshot: LmsSnapshot | null, lang: OverviewLang): string {
  const L = LABELS[lang];
  if (!snapshot || snapshot.records.length === 0) {
    return lang === 'ar'
      ? 'لا توجد نتائج مسجلة بعد. أرسل لقطات شاشة نتائج المدرسة لتحديث هذا الجدول.'
      : 'No school results recorded yet. Send LMS screenshots to update this table.';
  }
  const firstStudent = studentIdAt(1);
  const secondStudent = studentIdAt(2);
  const first = trendOf(snapshot.records, firstStudent);
  const second = trendOf(snapshot.records, secondStudent);

  const percentText = (subject: string, studentId: string): string => {
    const p = lmsPercent(snapshot, subject, studentId);
    if (p === null) {
      logMissingRecord('LMS', subject, studentId);
      return L.noData;
    }
    return `${p.toFixed(0)}% ${colour(p)}`;
  };
  const trendText = (t: { first: number; latest: number } | null, studentId: string): string => {
    if (!t) {
      logMissingRecord('trend', 'graded', studentId);
      return L.noData;
    }
    return `${t.first.toFixed(0)}→${t.latest.toFixed(0)}%`;
  };
  const rows = [
    `${L.overall.padEnd(16)}│ ${percentText(LMS_LABEL.humanities, firstStudent).padEnd(9)}│ ${percentText(LMS_LABEL.humanities, secondStudent).padEnd(9)}`,
    `${L.trend.padEnd(16)}│ ${trendText(first, firstStudent).padEnd(9)}│ ${trendText(second, secondStudent).padEnd(9)}`,
    `${L.science.padEnd(16)}│ ${percentText(LMS_LABEL.science, firstStudent).padEnd(9)}│ ${percentText(LMS_LABEL.science, secondStudent).padEnd(9)}`,
    `${L.maths.padEnd(16)}│ ${percentText(LMS_LABEL.maths, firstStudent).padEnd(9)}│ ${percentText(LMS_LABEL.maths, secondStudent).padEnd(9)}`,
    `${L.english.padEnd(16)}│ ${percentText(LMS_LABEL.english, firstStudent).padEnd(9)}│ ${percentText(LMS_LABEL.english, secondStudent).padEnd(9)}`,
  ];
  const head = `${(lang === 'ar' ? 'المقياس' : 'Measure').padEnd(16)}│ ${childLabelAt(1, lang)}     │ ${childLabelAt(2, lang)}`;
  const asOf = lmsAsOf(snapshot);
  const asOfLine = asOf ? (lang === 'ar' ? `البيانات كما في ${asOf}` : `data as of ${asOf}`) : null;
  return [asOfLine, head, ...rows].filter((line): line is string => line !== null).join('\n');
}
