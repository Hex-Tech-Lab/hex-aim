import { SettingsManager } from '../settings/SettingsManager.js';

export type Lang = 'en' | 'ar';

export interface FamilyChild {
  id: string;
  name: string;
  arName: string;
}

type Bilingual = { en: string; ar: string };

const settings = () => SettingsManager.getInstance();

/** The family roster, from the settings registry (`family.children`). */
export function familyChildren(): FamilyChild[] {
  return settings().get<FamilyChild[]>('family.children');
}

/** Find one child by id, case-insensitive. Returns undefined for an unknown id. */
export function findChild(id: string | undefined): FamilyChild | undefined {
  const key = (id ?? '').toLowerCase();
  return familyChildren().find((c) => c.id === key);
}

/**
 * Look up a bilingual copy entry from the registry and fill its {placeholders}.
 * Falls back to English, then to the key itself, so a missing entry is visible, not blank.
 */
export function copy(key: string, lang: Lang, vars: Record<string, string> = {}): string {
  const entry = settings().get<Bilingual | undefined>(key, undefined);
  const text = entry?.[lang] ?? entry?.en ?? key;
  return text.replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? '');
}

/** Display name of a subject, from `ui.subject_names`. Unknown subjects are capitalised. */
export function subjectName(subjectId: string, lang: Lang): string {
  const names = settings().get<Record<string, Bilingual>>('ui.subject_names') ?? {};
  const entry = names[subjectId];
  if (entry) return entry[lang] ?? entry.en;
  return subjectId.charAt(0).toUpperCase() + subjectId.slice(1);
}

/** Colour band for a percentage, from `progress.band.*`. */
export function bandOf(pct: number): '🟢' | '🟡' | '🔴' {
  const strong = settings().get<number>('progress.band.strong');
  const developing = settings().get<number>('progress.band.developing');
  return pct >= strong ? '🟢' : pct >= developing ? '🟡' : '🔴';
}

/** How many top errors a child card lists, from `progress.top_errors.limit`. */
export function topErrorsLimit(): number {
  return settings().get<number>('progress.top_errors.limit');
}

/** An absolute link on the public app, built from `app.public_base_url`. */
export function publicUrl(path: string): string {
  const base = (settings().get<string>('app.public_base_url') ?? '').replace(/\/+$/, '');
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}
