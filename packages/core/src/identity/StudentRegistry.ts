import { readFileSync } from 'node:fs';
import type { StudentNeuroProfile } from '@hex-aim/types';
import { SettingsManager } from '../settings/SettingsManager.js';
import { isOpaqueStudentId } from './opaqueStudentId.js';

/**
 * Private student registry (ADR-006).
 *
 * The registry is the single source for display names and enrolment history.
 * It is loaded at runtime from the `STUDENT_REGISTRY_JSON` environment variable or from a
 * private file at `STUDENT_REGISTRY_PATH`. It is never read from the repository.
 *
 * Error messages never include display names: errors reach logs and Sentry.
 */

/** A dated enrolment record. `to: null` means the enrolment is still open. */
export interface StudentEnrolment {
  schoolId: string;
  yearGroup: string;
  from: string; // YYYY-MM-DD
  to: string | null; // YYYY-MM-DD or null
}

export interface StudentRegistryEntry {
  id: string; // opaque, e.g. stu_xxxxxxxxxxxx (see ADR-006)
  displayName: string;
  displayNameAr?: string; // Arabic spelling of the name, used in Arabic copy; falls back to displayName
  parentTitle?: string; // e.g. "Dad", "Mum"; falls back to student.default_parent_title
  guardianIds?: string[];
  curriculumTrack?: 'british' | 'american';
  neuroProfile?: StudentNeuroProfile; // clinical detail: private registry only
  baselineMastery?: { termAverage?: number; subjectMasteries?: Record<string, number> }; // academic detail: private registry only
  enrolments: StudentEnrolment[];
}

/** Outcome of StudentRegistry.matchName. `none` and `ambiguous` are normal results, not errors. */
export type NameMatch =
  | { kind: 'match'; studentId: string; match: 'id' | 'full' | 'first' }
  | { kind: 'none' }
  | { kind: 'ambiguous' };

export class StudentRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StudentRegistryError';
  }
}

export class UnknownStudentError extends StudentRegistryError {
  constructor(studentId: string) {
    // Only opaque IDs are echoed. Anything else (free text, a typed name) is redacted, so it never reaches logs or responses.
    const shown = isOpaqueStudentId(studentId) ? studentId : '[unrecognised input]';
    super(`Unknown student id "${shown}": not present in the private student registry`);
    this.name = 'UnknownStudentError';
  }
}

// IDs are validated by isOpaqueStudentId, the generator's own format (ADR-006). A looser pattern let name-shaped IDs such as stu_lara through.
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function assertDate(value: unknown, label: string, id: string): string {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) {
    throw new StudentRegistryError(`Registry entry ${id}: ${label} must be a YYYY-MM-DD date`);
  }
  return value;
}

function validateEntries(raw: unknown, source: string): StudentRegistryEntry[] {
  if (!Array.isArray(raw)) {
    throw new StudentRegistryError(`Student registry from ${source} must be a JSON array`);
  }
  const seen = new Set<string>();
  const seenNames = new Set<string>();
  return raw.map((item, index) => {
    if (!item || typeof item !== 'object') {
      throw new StudentRegistryError(`Student registry from ${source}: entry ${index} is not an object`);
    }
    const entry = item as Record<string, unknown>;
    if (typeof entry.id !== 'string' || !isOpaqueStudentId(entry.id)) {
      throw new StudentRegistryError(`Student registry from ${source}: entry ${index} has an invalid id`);
    }
    const id = entry.id;
    if (seen.has(id)) {
      throw new StudentRegistryError(`Student registry from ${source}: duplicate id "${id}"`);
    }
    seen.add(id);
    if (typeof entry.displayName === 'string') {
      // Two entries sharing a name would make resolve() pick the first silently. Name is not echoed in the message.
      const nameKey = entry.displayName.trim().toLowerCase();
      if (seenNames.has(nameKey)) {
        throw new StudentRegistryError(`Student registry from ${source}: duplicate display name (entry ${index})`);
      }
      seenNames.add(nameKey);
    }
    if (typeof entry.displayName !== 'string' || entry.displayName.trim() === '') {
      throw new StudentRegistryError(`Registry entry ${id}: displayName must be a non-empty string`);
    }
    if (!Array.isArray(entry.enrolments)) {
      throw new StudentRegistryError(`Registry entry ${id}: enrolments must be an array`);
    }
    const enrolments: StudentEnrolment[] = entry.enrolments.map((e: unknown) => {
      const enr = e as Record<string, unknown>;
      if (!enr || typeof enr.schoolId !== 'string' || typeof enr.yearGroup !== 'string') {
        throw new StudentRegistryError(`Registry entry ${id}: enrolment needs schoolId and yearGroup`);
      }
      const from = assertDate(enr.from, 'enrolment.from', id);
      const to = enr.to === null || enr.to === undefined ? null : assertDate(enr.to, 'enrolment.to', id);
      if (to !== null && to < from) {
        throw new StudentRegistryError(`Registry entry ${id}: enrolment.to is before enrolment.from`);
      }
      return { schoolId: enr.schoolId, yearGroup: enr.yearGroup, from, to };
    });
    const sorted = [...enrolments].sort((a, b) => a.from.localeCompare(b.from));
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const next = sorted[i];
      if (!prev || !next) continue;
      if (prev.to === null || next.from <= prev.to) {
        throw new StudentRegistryError(`Registry entry ${id}: enrolments overlap`);
      }
    }
    if (entry.curriculumTrack !== undefined && entry.curriculumTrack !== 'british' && entry.curriculumTrack !== 'american') {
      throw new StudentRegistryError(`Registry entry ${id}: curriculumTrack must be "british" or "american"`);
    }
    if (entry.displayNameAr !== undefined && (typeof entry.displayNameAr !== 'string' || entry.displayNameAr.trim() === '')) {
      throw new StudentRegistryError(`Registry entry ${id}: displayNameAr must be a non-empty string when set`);
    }
    return {
      id,
      displayName: entry.displayName,
      displayNameAr: typeof entry.displayNameAr === 'string' ? entry.displayNameAr : undefined,
      parentTitle: typeof entry.parentTitle === 'string' ? entry.parentTitle : undefined,
      guardianIds: Array.isArray(entry.guardianIds) ? entry.guardianIds.map(String) : [],
      curriculumTrack: entry.curriculumTrack as 'british' | 'american' | undefined,
      neuroProfile: entry.neuroProfile as StudentNeuroProfile | undefined,
      baselineMastery: entry.baselineMastery as StudentRegistryEntry['baselineMastery'],
      enrolments: sorted,
    };
  });
}

export class StudentRegistry {
  private readonly byId: Map<string, StudentRegistryEntry>;

  constructor(entries: StudentRegistryEntry[], private readonly defaultParentTitle = 'Parent', private readonly configuredDefaultId = '') {
    this.byId = new Map(entries.map((e) => [e.id, e]));
  }

  /** Parses registry JSON text. `source` names where it came from, for error messages. */
  static parse(json: string, source: string, defaults?: { defaultParentTitle?: string; defaultId?: string }): StudentRegistry {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      throw new StudentRegistryError(`Student registry from ${source} is not valid JSON`);
    }
    return new StudentRegistry(validateEntries(parsed, source), defaults?.defaultParentTitle, defaults?.defaultId);
  }

  /**
   * Loads the registry from settings. Fails loudly when neither source is configured.
   * Precedence: `student.registry.json` (STUDENT_REGISTRY_JSON), then `student.registry.path` (STUDENT_REGISTRY_PATH).
   */
  static fromSettings(settings: SettingsManager = SettingsManager.getInstance()): StudentRegistry {
    const json = settings.get<string>('student.registry.json', '');
    const path = settings.get<string>('student.registry.path', '');
    const defaults = {
      defaultParentTitle: settings.get<string>('student.default_parent_title', 'Parent'),
      defaultId: settings.get<string>('student.default_id', ''),
    };
    if (json.trim() !== '') {
      return StudentRegistry.parse(json, 'STUDENT_REGISTRY_JSON', defaults);
    }
    if (path.trim() !== '') {
      let text: string;
      try {
        text = readFileSync(path, 'utf8');
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? 'UNKNOWN';
        throw new StudentRegistryError(`Cannot read STUDENT_REGISTRY_PATH (${code}): file is missing or unreadable`);
      }
      return StudentRegistry.parse(text, 'STUDENT_REGISTRY_PATH', defaults);
    }
    throw new StudentRegistryError(
      'Student registry is not configured. Set STUDENT_REGISTRY_JSON or STUDENT_REGISTRY_PATH (ADR-006). ' +
        'The registry is private and is never read from the repository.'
    );
  }

  ids(): string[] {
    return [...this.byId.keys()];
  }

  has(studentId: string): boolean {
    return this.byId.has(studentId);
  }

  get(studentId: string): StudentRegistryEntry {
    const entry = this.byId.get(studentId);
    if (!entry) throw new UnknownStudentError(studentId);
    return entry;
  }

  displayName(studentId: string): string {
    return this.get(studentId).displayName;
  }

  /** Arabic spelling of the name for Arabic copy; falls back to the Latin display name when none is registered. */
  displayNameAr(studentId: string): string {
    const entry = this.get(studentId);
    return entry.displayNameAr ?? entry.displayName;
  }

  parentTitle(studentId: string): string {
    return this.get(studentId).parentTitle ?? this.defaultParentTitle;
  }

  /** Every student this guardian is linked to. A shared guardian (a household with two children) has more than one. */
  guardianChildIds(guardianId: string): string[] {
    return [...this.byId.values()].filter((e) => (e.guardianIds ?? []).includes(guardianId)).map((e) => e.id);
  }

  guardianIds(studentId: string): string[] {
    return [...(this.get(studentId).guardianIds ?? [])];
  }

  /** The enrolment that covers `isoDate` (YYYY-MM-DD), or null when the student was not enrolled that day. */
  enrolmentOn(studentId: string, isoDate: string): StudentEnrolment | null {
    assertDate(isoDate, 'query date', studentId);
    const entry = this.get(studentId);
    return entry.enrolments.find((e) => e.from <= isoDate && (e.to === null || isoDate <= e.to)) ?? null;
  }

  /** Default student for requests that name none. Uses `student.default_id`, else the first registry entry. */
  defaultId(): string {
    if (this.configuredDefaultId && this.has(this.configuredDefaultId)) return this.configuredDefaultId;
    if (this.configuredDefaultId) throw new UnknownStudentError(this.configuredDefaultId);
    const first = this.ids()[0];
    if (!first) throw new StudentRegistryError('Student registry is empty: no default student is available');
    return first;
  }

  /**
   * Matches a name against the registry without throwing. A full display name must match exactly
   * (case-insensitive), so "Lara Abdallah" never matches "Lara Bakri". A first name alone matches only
   * when exactly one registered student has it; more than one is reported as ambiguous.
   */
  matchName(input: string): NameMatch {
    const clean = input.trim();
    if (clean === '') return { kind: 'none' };
    if (this.byId.has(clean)) return { kind: 'match', studentId: clean, match: 'id' };
    const [full] = this.entriesByFullName(clean);
    if (full) return { kind: 'match', studentId: full.id, match: 'full' };
    const lower = clean.toLowerCase();
    const first = [...this.byId.values()].filter((e) => (e.displayName.trim().split(/\s+/)[0] ?? '').toLowerCase() === lower);
    if (first.length === 1 && first[0]) return { kind: 'match', studentId: first[0].id, match: 'first' };
    if (first.length > 1) return { kind: 'ambiguous' };
    return { kind: 'none' };
  }

  /** Every entry whose full display name equals `name` (case-insensitive). Names are validated unique on load. */
  private entriesByFullName(name: string): StudentRegistryEntry[] {
    const lower = name.trim().toLowerCase();
    return [...this.byId.values()].filter((e) => e.displayName.trim().toLowerCase() === lower);
  }

  /**
   * Resolves an opaque ID or a display name (case-insensitive) to the opaque ID.
   * Display names are accepted only as inbound input, for example a Telegram reply; they never become keys.
   */
  resolve(input: string): string {
    const clean = input.trim();
    if (clean === '') return this.defaultId();
    if (this.byId.has(clean)) return clean;
    const [full] = this.entriesByFullName(clean);
    if (full) return full.id;
    throw new UnknownStudentError(clean);
  }
}

const CAIRO_DATE_FORMAT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });

/** Today's date as YYYY-MM-DD in Cairo time (project rule: never UTC). */
export function cairoTodayIso(now: Date = new Date()): string {
  return CAIRO_DATE_FORMAT.format(now);
}

let cached: StudentRegistry | null = null;

/** Process-wide registry, loaded once from settings. Throws StudentRegistryError when unconfigured. */
export function getStudentRegistry(): StudentRegistry {
  if (!cached) cached = StudentRegistry.fromSettings();
  return cached;
}

/** Test hook: clears the cached registry so the next call re-reads settings. */
export function resetStudentRegistryForTests(): void {
  cached = null;
}
