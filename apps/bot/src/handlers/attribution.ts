import { isMediaRef, resolveMediaRef } from '@hex-aim/adapters';
import { copy, familyChildren, phaseOf, type Lang } from '@hex-aim/core';
import type { AttributionState, IMessagingPort, IStoragePort } from '@hex-aim/types';
import { getChatLanguage } from './sessionHandler.js';

/*
 * Parent placement of pages the vision split could not attribute.
 * Flow: one summary, then one page at a time. Each page is a photo (zoomable in the client)
 * with one button per child. A tap records the answer, stamps the page into that child's
 * handwriting library, and sends the next page. When the last page is answered, the batch
 * is delivered per child, exactly as an attributed batch would be.
 */

const ATTR_CALLBACK = /^attr:([a-z0-9_-]+):(\d+)$/i;

/** One button per child, one row each, so the choice is a large tap on a phone. */
export function attributionKeyboard(index: number): { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> } {
  return {
    inline_keyboard: familyChildren().map(child => [
      { text: child.name, callback_data: `attr:${child.id}:${index}` },
    ]),
  };
}

export function nextUnansweredIndex(state: AttributionState): number {
  return state.answers.findIndex(answer => answer === null);
}

export function isComplete(state: AttributionState): boolean {
  return state.answers.every(answer => answer !== null);
}

/** Returns the state with the answer applied, or null when the answer is not valid. */
export function recordAnswer(state: AttributionState, index: number, childId: string): AttributionState | null {
  if (!Number.isInteger(index) || index < 0 || index >= state.refs.length) return null;
  if (state.answers[index] !== null) return null;
  if (!familyChildren().some(child => child.id === childId)) return null;
  const answers = [...state.answers];
  answers[index] = childId;
  return { ...state, answers };
}

/** Attributed pages plus the parent's answers, grouped by child id. */
export function assignedByChild(state: AttributionState): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [childId, refs] of Object.entries(state.matched)) out[childId] = [...refs];
  state.refs.forEach((ref, index) => {
    const childId = state.answers[index];
    if (childId) (out[childId] ??= []).push(ref);
  });
  return out;
}

export type AnswerOutcome =
  | { kind: 'ignored' }
  | { kind: 'invalid' }
  | { kind: 'already' }
  | { kind: 'recorded'; state: AttributionState }
  | { kind: 'complete'; state: AttributionState };

/**
 * Stamps a page into the child's handwriting library. Phase is looked up from the year group;
 * a year group outside Years 1 to 6 is stored as 'unphased' rather than guessed.
 */
export async function recordHandwritingSamples(
  storage: IStoragePort,
  childId: string,
  refs: string[],
  yearGroup: string,
  capturedAt = new Date().toISOString(),
): Promise<void> {
  if (refs.length === 0 || !storage.addHandwritingSamples) return;
  const phase = phaseOf(yearGroup) ?? 'unphased';
  await storage.addHandwritingSamples(
    childId,
    refs.map(ref => ({ ref, capturedAt, yearGroup, phase })),
  );
}

/** Applies one parent answer. Persists the state, or clears it once every page is placed. */
export async function answerAttribution(
  storage: IStoragePort,
  chatId: string,
  callbackData: string,
): Promise<AnswerOutcome> {
  const match = ATTR_CALLBACK.exec(callbackData);
  if (!match) return { kind: 'invalid' };
  const state = storage.getAttributionState ? await storage.getAttributionState(chatId) : null;
  if (!state) return { kind: 'ignored' };

  const childId = match[1]!.toLowerCase();
  const index = Number(match[2]);
  if (Number.isInteger(index) && state.answers[index] !== undefined && state.answers[index] !== null) {
    return { kind: 'already' };
  }
  const updated = recordAnswer(state, index, childId);
  if (!updated) return { kind: 'invalid' };

  await recordHandwritingSamples(storage, childId, [state.refs[index]!], state.yearGroup);

  if (isComplete(updated)) {
    await storage.saveAttributionState?.(chatId, null);
    return { kind: 'complete', state: updated };
  }
  await storage.saveAttributionState?.(chatId, updated);
  return { kind: 'recorded', state: updated };
}

/** Sends the next unanswered page as a zoomable photo with one button per child. */
export async function sendPagePrompt(
  messaging: IMessagingPort,
  chatId: string,
  state: AttributionState,
  lang: Lang,
): Promise<void> {
  const index = nextUnansweredIndex(state);
  if (index < 0) return;
  const ref = state.refs[index]!;
  const photoUrl = isMediaRef(ref) ? await resolveMediaRef(ref) : ref;
  const caption = copy('ui.attribution.page_prompt', lang, {
    n: String(index + 1),
    total: String(state.refs.length),
  });
  const keyboard = attributionKeyboard(index);
  if (messaging.sendPhotoPrompt) {
    await messaging.sendPhotoPrompt(chatId, photoUrl, caption, keyboard);
  } else {
    await messaging.sendMessage(chatId, caption, undefined, keyboard);
  }
}

/**
 * Starts the one-by-one flow: one summary (counts per child, then the unclear total),
 * saves the state, and sends the first page.
 */
export async function startAttribution(
  storage: IStoragePort,
  messaging: IMessagingPort,
  state: AttributionState,
): Promise<void> {
  if (!storage.saveAttributionState) {
    throw new Error('startAttribution: storage has no attribution state; refusing to guess the child');
  }
  const lang: Lang = (await getChatLanguage(storage, state.chatId)) === 'ar' ? 'ar' : 'en';
  const total = Object.values(state.matched).reduce((n, refs) => n + refs.length, 0) + state.refs.length;

  const childLines = familyChildren()
    .map(child => ({ child, count: state.matched[child.id]?.length ?? 0 }))
    .filter(row => row.count > 0)
    .map(row => copy('ui.attribution.child_count', lang, {
      name: lang === 'ar' ? row.child.arName : row.child.name,
      count: String(row.count),
    }));

  const summary = [
    copy('ui.attribution.summary', lang, { total: String(total) }),
    ...childLines,
    copy('ui.attribution.unclear_next', lang, { unclear: String(state.refs.length) }),
  ].join('\n');

  await storage.saveAttributionState(state.chatId, state);
  await messaging.sendMessage(state.chatId, summary);
  await sendPagePrompt(messaging, state.chatId, state, lang);
}
