import type { AssessmentSubmission, LmsSnapshot } from '@hex-aim/types';

import type { OverviewLang } from './familyOverview.js';
import { childLabelAt, lmsAsOf, lmsPercent, logMissingRecord, percentOf } from './familyOverview.js';
import { studentIdAt } from '../identity/studentSlots.js';

export interface SubjectStat {
  tests: number;
  avgPct: number;
  latestPct: number;
  latestDate: string;
}

/**
 * Collapse repeat copies of the same test. A test photo that is re-uploaded or
 * re-processed produces several records with the same subject, date, master and
 * item results. Those are one test, so they count once. Image URLs are merged so
 * no source is lost.
 */
export function dedupeAssessments(subs: AssessmentSubmission[]): AssessmentSubmission[] {
  const byKey = new Map<string, AssessmentSubmission>();
  for (const s of subs) {
    const itemSig = s.items.map((i) => `${i.qNum}:${i.status}`).join(',');
    const key = [s.subjectId, s.date, s.canonicalMasterId ?? s.id, s.rawScore, s.totalScore, itemSig].join('|');
    const kept = byKey.get(key);
    if (!kept) {
      byKey.set(key, { ...s, sourceImageUrls: [...s.sourceImageUrls] });
    } else {
      for (const url of s.sourceImageUrls) {
        if (!kept.sourceImageUrls.includes(url)) kept.sourceImageUrls.push(url);
      }
    }
  }
  return [...byKey.values()];
}

/** Per-subject test count, average and latest percentage, from de-duplicated tests only. */
export function subjectStats(subs: AssessmentSubmission[]): Record<string, SubjectStat> {
  const sums: Record<string, { sum: number; tests: number; latestPct: number; latestDate: string }> = {};
  for (const s of dedupeAssessments(subs)) {
    const pct = percentOf([s.rawScore, s.totalScore]);
    const cur = sums[s.subjectId];
    if (!cur) {
      sums[s.subjectId] = { sum: pct, tests: 1, latestPct: pct, latestDate: s.date };
    } else {
      cur.sum += pct;
      cur.tests += 1;
      if (s.date >= cur.latestDate) {
        cur.latestDate = s.date;
        cur.latestPct = pct;
      }
    }
  }
  const out: Record<string, SubjectStat> = {};
  for (const [k, v] of Object.entries(sums)) {
    out[k] = { tests: v.tests, avgPct: Math.round((v.sum / v.tests) * 100) / 100, latestPct: v.latestPct, latestDate: v.latestDate };
  }
  return out;
}

/** Subject name from an LMS label, e.g. "Maths Y4 A" -> "maths". Matches assessment subjectId. */
export function lmsSubjectKey(label: string): string {
  return label.replace(/\s+Y4\s+A$/i, '').trim().toLowerCase();
}

const DISPLAY: Record<string, { en: string; ar: string }> = {
  maths: { en: 'Maths', ar: 'الرياضيات' },
  english: { en: 'English', ar: 'الإنجليزية' },
  science: { en: 'Science', ar: 'العلوم' },
  humanities: { en: 'Humanities', ar: 'الإنسانيات' },
};

function display(key: string, lang: OverviewLang): string {
  return DISPLAY[key]?.[lang] ?? key.charAt(0).toUpperCase() + key.slice(1);
}

/** The LMS label for a subject key (for example "maths" -> "Maths Y4 A"), or null when the snapshot has none. */
function lmsLabelFor(snapshot: LmsSnapshot | null, key: string): string | null {
  if (!snapshot) return null;
  return Object.keys(snapshot.subjectProgress).find((label) => lmsSubjectKey(label) === key) ?? null;
}

interface ChildColumn {
  id: string;
  name: string;
  stats: Record<string, SubjectStat>;
}

/** One block per child per subject: a title line, then the LMS percent and the test count and average. */
/** Short missing-value marker for table cells: keeps the columns narrow on a phone. */
const NA = 'n/a';

function lmsCell(snapshot: LmsSnapshot | null, key: string, child: ChildColumn): string {
  const label = lmsLabelFor(snapshot, key);
  const pct = label === null ? null : lmsPercent(snapshot, label, child.id);
  if (pct === null) {
    logMissingRecord('LMS', key, child.id);
    return NA;
  }
  return `${pct.toFixed(1)}%`;
}

function testsCell(stat: SubjectStat | undefined, key: string, child: ChildColumn): string {
  if (!stat) {
    logMissingRecord('tests', key, child.id);
    return NA;
  }
  return `${stat.tests} · ${stat.avgPct.toFixed(0)}%`;
}

/** Text that goes inside a Telegram <pre> block: only &, <, > need escaping in HTML parse mode. */
function preEscape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Renders the comparison as one monospace table: a row per subject, with each child's LMS percent and test
 * count and average. Wrapped in <pre> so Telegram keeps the column alignment. Column widths come from the content.
 */
function renderTable(rows: string[][]): string {
  const widths = rows[0]!.map((_, col) => Math.max(...rows.map((r) => (r[col] ?? '').length)));
  const lines = rows.map((r) => r.map((cell, col) => cell.padEnd(widths[col]!)).join('  ').trimEnd());
  const rule = widths.map((w) => '─'.repeat(w)).join('  ');
  return `<pre>${preEscape([lines[0]!, rule, ...lines.slice(1)].join('\n'))}</pre>`;
}

export function renderSubjectOverview(
  snapshot: LmsSnapshot | null,
  slot1Subs: AssessmentSubmission[],
  slot2Subs: AssessmentSubmission[],
  lang: OverviewLang,
): string {
  const slot1Stats = subjectStats(slot1Subs);
  const slot2Stats = subjectStats(slot2Subs);
  const keys = [...new Set([
    ...(snapshot ? Object.keys(snapshot.subjectProgress).map(lmsSubjectKey) : []),
    ...Object.keys(slot1Stats),
    ...Object.keys(slot2Stats),
  ])].sort();
  if (keys.length === 0) {
    return lang === 'ar'
      ? 'لا توجد نتائج مسجلة بعد. أرسل لقطات شاشة نتائج المدرسة أو صور الاختبارات.'
      : 'No results recorded yet. Send LMS screenshots or test photos to update this table.';
  }
  const children: ChildColumn[] = [
    { id: studentIdAt(1), name: childLabelAt(1, lang), stats: slot1Stats },
    { id: studentIdAt(2), name: childLabelAt(2, lang), stats: slot2Stats },
  ];
  const subjectHead = lang === 'ar' ? 'المادة' : 'Subject';
  const headers = [subjectHead, ...children.flatMap((c) => [c.name, ''])];
  const subHeaders = ['', ...children.flatMap(() => ['LMS', 'Tests'])];
  const body = keys.map((key) => [
    display(key, lang),
    ...children.flatMap((child) => [lmsCell(snapshot, key, child), testsCell(child.stats[key], key, child)]),
  ]);
  const asOf = lmsAsOf(snapshot);
  const header = asOf ? (lang === 'ar' ? `البيانات كما في ${asOf}` : `data as of ${asOf}`) : null;
  return [header, renderTable([headers, subHeaders, ...body])].filter((part): part is string => part !== null).join('\n');
}

/** Top error classes for one child, counted over de-duplicated tests. */
export function topErrors(subs: AssessmentSubmission[], limit = 3): { code: string; errorClass: string; count: number }[] {
  const counts = new Map<string, { code: string; errorClass: string; count: number }>();
  for (const s of dedupeAssessments(subs)) {
    for (const item of s.items) {
      if (item.status !== 'fail' || !item.errorClass || item.errorClass === 'NONE') continue;
      const key = `${item.conceptCode}|${item.errorClass}`;
      const cur = counts.get(key) ?? { code: item.conceptCode, errorClass: item.errorClass, count: 0 };
      cur.count += 1;
      counts.set(key, cur);
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, limit);
}
