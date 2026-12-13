import {
  copy,
  dedupeAssessments,
  familyChildren,
  findChild,
  publicUrl,
  renderSubjectOverview,
  topErrors,
  topErrorsLimit,
  type FamilyChild,
  type Lang,
} from '@hex-aim/core';
import type { AssessmentSubmission, IStoragePort } from '@hex-aim/types';
import { SettingsManager } from '@hex-aim/core';

export interface ProgressView {
  text: string;
  keyboard: { inline_keyboard: unknown[][] };
}

/** Load the snapshot and the stored tests for the family, in one round trip. */
async function loadFamilyData(storage: IStoragePort, children: FamilyChild[]) {
  const [snapshot, tests] = await Promise.all([
    storage.getLmsProgress?.() ?? Promise.resolve(null),
    Promise.all(children.map((c) => storage.getStudentAssessments(c.id))),
  ]);
  return { snapshot, tests: new Map(children.map((c, i) => [c.id, tests[i] ?? []])) };
}

/** Overview for all children, with a button per child. */
export async function buildAllView(storage: IStoragePort, lang: Lang): Promise<ProgressView> {
  const children = familyChildren();
  const { snapshot, tests } = await loadFamilyData(storage, children);
  const [first, second] = [children[0], children[1]];
  const table = renderSubjectOverview(
    snapshot,
    first ? tests.get(first.id) ?? [] : [],
    second ? tests.get(second.id) ?? [] : [],
    lang,
    children,
  );
  const updated = snapshot?.updated ? ` • ${snapshot.updated}` : '';
  const text =
    `📊 <b>${copy('ui.progress.overview_title', lang)}</b>${updated}\n` +
    `🏫 <i>${copy('school.display_name', lang)}</i>\n\n` +
    `<pre>\n${table}\n</pre>`;
  const rows: unknown[][] = [];
  for (let i = 0; i < children.length; i += 2) {
    rows.push(children.slice(i, i + 2).map((c) => ({
      text: copy('ui.progress.card_button', lang, { name: c.name }),
      callback_data: `view_progress:${c.id}`,
    })));
  }
  rows.push([
    { text: copy('ui.console_button', lang), web_app: { url: publicUrl('/') } },
    { text: lang === 'ar' ? '🌐 English 🇬🇧' : '🌐 العربية 🇪🇬', callback_data: lang === 'ar' ? 'set_lang:en' : 'set_lang:ar' },
  ]);
  rows.push([{ text: copy('ui.back_to_menu', lang), callback_data: 'open_main_menu' }]);
  return { text, keyboard: { inline_keyboard: rows } };
}

/** Card for one child: subject table, most frequent errors, and the action buttons. */
export async function buildChildView(storage: IStoragePort, childId: string | undefined, lang: Lang): Promise<ProgressView | null> {
  const child = findChild(childId);
  if (!child) return null;
  const children = familyChildren();
  const { snapshot, tests } = await loadFamilyData(storage, children);
  const [first, second] = [children[0], children[1]];
  const table = renderSubjectOverview(
    snapshot,
    first ? tests.get(first.id) ?? [] : [],
    second ? tests.get(second.id) ?? [] : [],
    lang,
    children,
  );
  const deduped: AssessmentSubmission[] = dedupeAssessments(tests.get(child.id) ?? []);
  const errors = topErrors(deduped, topErrorsLimit());
  const errorLines = errors.length
    ? errors.map((e) => `🟠 <code>${e.code}</code> (<code>${e.errorClass}</code>) — ${e.count}x`).join('\n')
    : copy('ui.progress.no_errors', lang);
  const year = copy('ui.progress.year_label', lang);
  const name = lang === 'ar' ? child.arName : child.name;
  const text =
    `📊 <b>${copy('ui.progress.card_title', lang, { name, year })}</b>\n` +
    `🏫 <i>${copy('school.display_name', lang)}</i>\n\n` +
    `<pre>\n${table}\n</pre>\n\n` +
    `⚠️ <b>${copy('ui.progress.errors_title', lang)}</b>\n${errorLines}`;
  const sprint = SettingsManager.getInstance();
  const sprintSubject = sprint.get<string>('progress.sprint.subject');
  const sprintWeek = sprint.get<number>('progress.sprint.week');
  const keyboard = {
    inline_keyboard: [
      [{ text: lang === 'ar' ? `🚀 توليد تمرين ${name} الآن` : `🚀 Generate ${name}'s Sprint Now`, callback_data: `gen_sprint:${child.id}:${sprintSubject}:${sprintWeek}` }],
      [
        { text: lang === 'ar' ? '🧭 دليل الوالدين السقراطي' : '🧭 Parent Socratic Guide', callback_data: `view_guide_${child.id}` },
        { text: copy('ui.console_button', lang), web_app: { url: publicUrl('/') } },
      ],
      [
        { text: lang === 'ar' ? '🌐 English 🇬🇧' : '🌐 العربية 🇪🇬', callback_data: lang === 'ar' ? 'set_lang:en' : 'set_lang:ar' },
        { text: copy('ui.back_to_menu', lang), callback_data: 'open_main_menu' },
      ],
    ],
  };
  return { text, keyboard };
}

/** Route a `view_progress:<id>` tap to the right view. `all` (or no id) shows the overview. */
export async function buildProgressView(storage: IStoragePort, id: string | undefined, lang: Lang): Promise<ProgressView | null> {
  if (!id || id.toLowerCase() === 'all') return buildAllView(storage, lang);
  return buildChildView(storage, id, lang);
}
