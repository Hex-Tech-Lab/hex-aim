import type { AssessmentSubmission, LmsSnapshot } from '@hex-aim/types';
import { SettingsManager } from '../settings/SettingsManager.js';
import { copy, subjectName, type Lang, type FamilyChild } from './copy.js';

export interface SubjectStat {
  tests: number;
  avgPct: number;
  latestPct: number;
  latestDate: string;
}

type ChildFigures = { Lara?: number; Maya?: number };

/** Score as a percentage, rounded to two decimals. Zero totals give 0. */
export function percentOf([score, total]: [number, number]): number {
  return total === 0 ? 0 : Math.round((score / total) * 10000) / 100;
}

/**
 * Collapse repeat copies of the same test. A re-processed photo produces records with the
 * same subject, date, master, scores and item results. They count once. Photo references are
 * merged so no source is lost. Duplicates have identical item results, so keeping the first
 * record keeps the best version.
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

/** Per-subject count, average and latest percentage, from already de-duplicated tests. */
export function subjectStats(deduped: AssessmentSubmission[]): Record<string, SubjectStat> {
  const sums: Record<string, { sum: number; tests: number; latestPct: number; latestDate: string }> = {};
  for (const s of deduped) {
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

/** Subject key from an LMS label using the registry year group, e.g. "Maths Y4 A" -> "maths". */
export function lmsSubjectKey(label: string): string {
  const year = SettingsManager.getInstance().get<string>('curriculum.default_year_group');
  const suffix = new RegExp(`\\s+${year}\\s+[A-Za-z]+$`, 'i');
  return label.replace(suffix, '').trim().toLowerCase();
}

function pad(text: string, width: number): string {
  return text.slice(0, width).padEnd(width);
}

function lmsCell(figures: Map<string, ChildFigures>, subject: string, child: 'Lara' | 'Maya'): string {
  const value = figures.get(subject)?.[child];
  return value === undefined ? '—' : `${value.toFixed(1)}%`;
}

function testCell(stat: SubjectStat | undefined): string {
  return stat ? `${stat.tests} · ${stat.avgPct.toFixed(0)}%` : '—';
}

/**
 * Family table. LMS overall figures come from the snapshot, test counts and averages from the
 * stored tests (de-duplicated here). A missing value shows a dash. Every label comes from the registry.
 */
export function renderSubjectOverview(
  snapshot: LmsSnapshot | null,
  laraTests: AssessmentSubmission[],
  mayaTests: AssessmentSubmission[],
  lang: Lang,
  children: FamilyChild[],
): string {
  const laraStats = subjectStats(dedupeAssessments(laraTests));
  const mayaStats = subjectStats(dedupeAssessments(mayaTests));
  const figures = new Map<string, ChildFigures>();
  if (snapshot) {
    for (const [label, values] of Object.entries(snapshot.subjectProgress)) figures.set(lmsSubjectKey(label), values);
  }
  const keys = [...new Set([...figures.keys(), ...Object.keys(laraStats), ...Object.keys(mayaStats)])].sort();
  if (keys.length === 0) return copy('ui.progress.no_results', lang);

  const [first, second] = [children[0], children[1]];
  const firstName = first?.name ?? 'Lara';
  const secondName = second?.name ?? 'Maya';
  const L = {
    subject: copy('ui.progress.table_subject', lang),
    lms: copy('ui.progress.table_lms', lang),
    tests: copy('ui.progress.table_tests', lang),
  };
  const head = [
    pad(L.subject, 12),
    pad(`${firstName} ${L.lms}`, 9),
    pad(`${firstName} ${L.tests}`, 13),
    pad(`${secondName} ${L.lms}`, 9),
    `${secondName} ${L.tests}`,
  ].join('│ ');
  const rows = keys.map((k) => [
    pad(subjectName(k, lang), 12),
    pad(lmsCell(figures, k, 'Lara'), 9),
    pad(testCell(laraStats[k]), 13),
    pad(lmsCell(figures, k, 'Maya'), 9),
    testCell(mayaStats[k]),
  ].join('│ '));
  return [head, ...rows].join('\n');
}

/** Top error classes for one child, counted over already de-duplicated tests. */
export function topErrors(deduped: AssessmentSubmission[], limit: number): { code: string; errorClass: string; count: number }[] {
  const counts = new Map<string, { code: string; errorClass: string; count: number }>();
  for (const s of deduped) {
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
