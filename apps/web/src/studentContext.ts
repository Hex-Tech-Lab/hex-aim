import {
  cairoTodayIso,
  getStudentRegistry,
  SettingsManager,
} from '@hex-aim/core';
import type { CognitiveGap, Student } from '@hex-aim/types';
import { escapeHtml, escapeJsString, jsonForScript } from './ui/escape.js';

/**
 * Registry-backed student context for the web console (ADR-006).
 * No student IDs, names or clinical details are written in code: every value comes from the
 * private registry (STUDENT_REGISTRY_JSON / STUDENT_REGISTRY_PATH) or from the settings registry.
 */

/** Default student for requests that name none. */
export function defaultStudentId(): string {
  return getStudentRegistry().defaultId();
}

/** Resolves a request parameter (opaque ID or display name). Empty input means the default student. Unknown input throws. */
export function resolveStudentParam(raw: unknown): string {
  return getStudentRegistry().resolve(raw === undefined || raw === null ? '' : String(raw));
}

/** Display name for presentation copy. Throws UnknownStudentError for an unregistered ID. */
export function displayNameOf(studentId: string): string {
  return getStudentRegistry().displayName(studentId);
}

/** Arabic spelling of the display name for Arabic copy (Arabic names are written in Arabic). */
export function arabicNameOf(studentId: string): string {
  return getStudentRegistry().displayNameAr(studentId);
}

/** Default school for requests that name none (settings registry `curriculum.default_school`). */
export function defaultSchoolId(): string {
  return SettingsManager.getInstance().get<string>('curriculum.default_school');
}

/** Every other registered student, used for sibling context and collaboration pairs. */
export function siblingIdsOf(studentId: string): string[] {
  return getStudentRegistry()
    .ids()
    .filter((id) => id !== studentId);
}

/** Builds the Student view that the compilers consume, from the private registry and the dated enrolment. */
export function studentFor(studentId: string, isoDate: string = cairoTodayIso()): Student {
  const reg = getStudentRegistry();
  const entry = reg.get(studentId);
  const enrolment = reg.enrolmentOn(studentId, isoDate);
  const settings = SettingsManager.getInstance();
  const neutralProfile = {
    hasAdhdTraits: false,
    hasDyslexiaTraits: false,
    workingMemoryCapacity: 'standard' as const,
    optimalSprintDurationMins: settings.get<number>('sprint.default_duration_mins', 8),
  };
  return {
    id: studentId,
    name: entry.displayName,
    schoolId: enrolment?.schoolId ?? settings.get<string>('curriculum.default_school'),
    yearGroup: enrolment?.yearGroup ?? settings.get<string>('curriculum.default_year_group', 'Y4'),
    curriculumTrack: entry.curriculumTrack ?? (settings.get<string>('curriculum.default_track', 'british') as 'british' | 'american'),
    neuroProfile: entry.neuroProfile ?? neutralProfile,
    siblingStudentIds: siblingIdsOf(studentId),
  };
}

/** Two worked cognitive-gap examples for the preview routes. Generic error patterns, bound to the given student ID. */
export function previewGaps(studentId: string): CognitiveGap[] {
  return [
    {
      id: 'gap_1',
      studentId,
      conceptCode: 'Y4.MATH.NPV.EMPTY_COLUMNS',
      errorClass: 'ERR_PHANTOM_ZERO',
      description: 'Omitting zeros in unmentioned place-value rooms (writes 24,16 for 24,106)',
      firstObservedDate: '2026-10-08',
      lastObservedDate: '2026-10-24',
      recurrenceCount: 3,
      status: 'active_priority',
    },
    {
      id: 'gap_2',
      studentId,
      conceptCode: 'Y4.MATH.NPV.NEGATIVE_NUMBERS',
      errorClass: 'ERR_NEGATIVE_MAGNITUDE_INVERSION',
      description: 'Applying positive intuition to negatives (orders -4°C as warmer than -1°C)',
      firstObservedDate: '2026-10-15',
      lastObservedDate: '2026-10-24',
      recurrenceCount: 2,
      status: 'progressing',
    },
  ];
}

/**
 * Fixed-slot student tokens for static dashboard markup and scripts.
 * Source files use `__S<n>_ID__`, `__S<n>_NAME__`, `__S<n>_NAME_AR__` and `__S<n>_IDENT__`, where n is the
 * 1-based registry position. Rendering substitutes registry values, so no name is written in source.
 * A view that needs more slots than the registry holds fails loudly.
 */
const SLOT_TOKEN = /__S([1-9])_(IDENT|NAME_AR|NAME|ID)__/g;
const WHITESPACE = /\s+/g;
const SCRIPT_BLOCK = /(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi;
const INLINE_HANDLER = /(\bon[a-z]+\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;

function lookupSlotValue(slot: string, kind: string): string {
  const reg = getStudentRegistry();
  const ids = reg.ids();
  const id = ids[Number(slot) - 1];
  if (!id) {
    throw new Error(
      `View needs student slot ${slot} but the registry holds ${ids.length} student(s). ` +
        'Add the student to the private registry (ADR-006).'
    );
  }
  if (kind === 'ID') return id;
  if (kind === 'NAME') return reg.displayName(id);
  if (kind === 'NAME_AR') return reg.displayNameAr(id);
  return reg.displayName(id).replace(WHITESPACE, ''); // identifier-safe form, for JS names
}

/** Resolves slot tokens without escaping (for plain-text non-HTML contexts). */
export function resolveSlotTokensRaw(source: string): string {
  return source.replace(SLOT_TOKEN, (_match, slot: string, kind: string) => lookupSlotValue(slot, kind));
}

function escapeScriptSegment(script: string): string {
  return script.replace(SLOT_TOKEN, (_match, slot: string, kind: string, offset: number) => {
    const raw = lookupSlotValue(slot, kind);
    if (kind === 'IDENT') return raw;
    // Detect whether the token sits inside a quoted JS string literal on the same line.
    const lineStart = script.lastIndexOf('\n', offset) + 1;
    const before = script.slice(lineStart, offset);
    let quote: string | null = null;
    for (let i = 0; i < before.length; i++) {
      const ch = before[i];
      if (ch === '\\') {
        i++;
        continue;
      }
      if (quote === null && (ch === '"' || ch === "'" || ch === '`')) {
        quote = ch;
      } else if (quote === ch) {
        quote = null;
      }
    }
    return quote !== null ? escapeJsString(raw) : jsonForScript(raw);
  });
}

function escapeHtmlSegment(html: string): string {
  // First resolve tokens inside inline on* event handler attributes so JS strings are escaped for JS then HTML.
  const withHandlers = html.replace(
    INLINE_HANDLER,
    (_m, prefix: string, dq: string | undefined, sq: string | undefined) => {
      const quoteChar = dq !== undefined ? '"' : "'";
      const body = dq ?? sq ?? '';
      const replaced = body.replace(SLOT_TOKEN, (_tm, slot: string, kind: string) => {
        const raw = lookupSlotValue(slot, kind);
        return kind === 'IDENT' ? escapeHtml(raw) : escapeHtml(escapeJsString(raw));
      });
      return `${prefix}${quoteChar}${replaced}${quoteChar}`;
    }
  );
  // Remaining tokens in HTML text nodes or normal attributes get HTML-escaped.
  return withHandlers.replace(SLOT_TOKEN, (_match, slot: string, kind: string) => {
    const raw = lookupSlotValue(slot, kind);
    return kind === 'IDENT' ? raw : escapeHtml(raw);
  });
}

/**
 * Resolves slot tokens with context-aware escaping:
 * - HTML text and attributes are HTML-escaped
 * - Inline `on*` handlers are JS-string escaped then HTML-escaped
 * - `<script>` blocks are JS-string escaped (when inside quotes) or JSON-serialized
 */
export function applyStudentSlotTokens(source: string): string {
  let result = '';
  let lastIndex = 0;
  for (const match of source.matchAll(SCRIPT_BLOCK)) {
    const idx = match.index ?? 0;
    result += escapeHtmlSegment(source.slice(lastIndex, idx));
    result += match[1] + escapeScriptSegment(match[2] ?? '') + match[3];
    lastIndex = idx + match[0].length;
  }
  result += escapeHtmlSegment(source.slice(lastIndex));
  return result;
}
