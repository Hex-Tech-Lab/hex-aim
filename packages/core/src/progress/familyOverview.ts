import type { LmsRecord, LmsSnapshot } from '@hex-aim/types';
import { arabicNameAt, displayNameAt, studentIdAt } from '../identity/studentSlots.js';

export type OverviewLang = 'en' | 'ar';

const LABELS: Record<OverviewLang, { overall: string; trend: string; humanities: string; science: string; maths: string; english: string; noData: string }> = {
  en: { overall: 'Humanities LMS', trend: 'Trend', humanities: 'Humanities', science: 'Science', maths: 'Maths', english: 'English', noData: 'no data' },
  ar: { overall: 'LMS إنسانيات', trend: 'الاتجاه', humanities: 'إنسانيات', science: 'العلوم', maths: 'الرياضيات', english: 'الإنجليزية', noData: 'لا بيانات' },
};

/** Percentage for one score pair, rounded to two decimals. */
export function percentOf([score, total]: [number, number]): number {
  return total === 0 ? 0 : Math.round((score / total) * 10000) / 100;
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

function cell(p: number | null, width: number): string {
  const text = p === null ? '—' : `${p.toFixed(0)}% ${colour(p)}`;
  return text.padEnd(width);
}

/**
 * Render the family overview table for the bot. Every number comes from the
 * stored LMS snapshot. A subject with no recorded data shows a dash, never an
 * invented figure.
 */
export function renderFamilyOverview(snapshot: LmsSnapshot | null, lang: OverviewLang): string {
  const L = LABELS[lang];
  if (!snapshot || snapshot.records.length === 0) {
    return lang === 'ar'
      ? 'لا توجد نتائج مسجلة بعد. أرسل لقطات شاشة نتائج المدرسة لتحديث هذا الجدول.'
      : 'No school results recorded yet. Send LMS screenshots to update this table.';
  }
  const hum = snapshot.subjectProgress['Humanities Y4 A'];
  const firstStudent = studentIdAt(1);
  const secondStudent = studentIdAt(2);
  const first = trendOf(snapshot.records, firstStudent);
  const second = trendOf(snapshot.records, secondStudent);
  const rows = [
    `${L.overall.padEnd(16)}│ ${cell(hum?.[firstStudent] ?? null, 9)}│ ${cell(hum?.[secondStudent] ?? null, 9)}`,
    `${L.trend.padEnd(16)}│ ${(first ? `${first.first.toFixed(0)}→${first.latest.toFixed(0)}%` : '—').padEnd(9)}│ ${(second ? `${second.first.toFixed(0)}→${second.latest.toFixed(0)}%` : '—').padEnd(9)}`,
    `${L.science.padEnd(16)}│ ${L.noData.padEnd(9)}│ ${L.noData.padEnd(9)}`,
    `${L.maths.padEnd(16)}│ ${L.noData.padEnd(9)}│ ${L.noData.padEnd(9)}`,
    `${L.english.padEnd(16)}│ ${L.noData.padEnd(9)}│ ${L.noData.padEnd(9)}`,
  ];
  const head =
    lang === 'ar'
      ? 'المقياس'.padEnd(16) + `│ ${arabicNameAt(1)}     │ ${arabicNameAt(2)}`
      : 'Measure'.padEnd(16) + `│ ${displayNameAt(1)}     │ ${displayNameAt(2)}`;
  return [head, ...rows].join('\n');
}
