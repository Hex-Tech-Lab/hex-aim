import { describe, expect, it } from 'vitest';
import type { AttributionState, HandwritingSample, IStoragePort } from '@hex-aim/types';
import {
  answerAttribution,
  assignedByChild,
  attributionKeyboard,
  isComplete,
  nextUnansweredIndex,
  recordAnswer,
} from '../src/handlers/attribution.js';

function state(overrides: Partial<AttributionState> = {}): AttributionState {
  return {
    chatId: 'chat-1',
    guardianId: 'guardian_chat-1',
    subjectId: 'english',
    termWeek: 3,
    yearGroup: 'Y4',
    laraStatus: 'Partially Attempted',
    mayaStatus: 'Fully Attempted',
    matched: { lara: ['tg-path://lara-1'] },
    refs: ['tg-path://unclear-1', 'tg-path://unclear-2', 'tg-path://unclear-3'],
    answers: [null, null, null],
    ...overrides,
  };
}

/** In-memory stand-in for the storage port methods the attribution flow uses. */
function fakeStorage(initial: AttributionState | null) {
  let current = initial;
  const samples: Record<string, HandwritingSample[]> = {};
  const storage = {
    async getAttributionState() {
      return current;
    },
    async saveAttributionState(_chatId: string, next: AttributionState | null) {
      current = next;
    },
    async addHandwritingSamples(childId: string, added: HandwritingSample[]) {
      samples[childId] = [...(samples[childId] ?? []), ...added];
    },
  } as unknown as IStoragePort;
  return { storage, samples, current: () => current };
}

describe('attributionKeyboard', () => {
  it('gives one button per child, each carrying the page index', () => {
    const rows = attributionKeyboard(2).inline_keyboard;
    expect(rows.map(r => r[0]?.callback_data)).toEqual(['attr:lara:2', 'attr:maya:2']);
    expect(rows.map(r => r[0]?.text)).toEqual(['Lara', 'Maya']);
  });
});

describe('recordAnswer', () => {
  it('records a valid answer without mutating the original state', () => {
    const original = state();
    const next = recordAnswer(original, 1, 'maya');
    expect(next?.answers).toEqual([null, 'maya', null]);
    expect(original.answers).toEqual([null, null, null]);
  });

  it('rejects an out-of-range index, a repeat answer, and an unknown child', () => {
    const answered = state({ answers: ['lara', null, null] });
    expect(recordAnswer(answered, 3, 'lara')).toBeNull();
    expect(recordAnswer(answered, -1, 'lara')).toBeNull();
    expect(recordAnswer(answered, 0, 'maya')).toBeNull();
    expect(recordAnswer(answered, 1, 'nobody')).toBeNull();
  });
});

describe('progress through the pages', () => {
  it('moves to the first unanswered page and reports completion only when all are placed', () => {
    let s = state();
    expect(nextUnansweredIndex(s)).toBe(0);
    s = recordAnswer(s, 0, 'lara')!;
    expect(nextUnansweredIndex(s)).toBe(1);
    s = recordAnswer(s, 1, 'maya')!;
    expect(isComplete(s)).toBe(false);
    s = recordAnswer(s, 2, 'maya')!;
    expect(isComplete(s)).toBe(true);
    expect(nextUnansweredIndex(s)).toBe(-1);
  });

  it('groups attributed pages and parent answers per child, keeping each page once', () => {
    const s = state({ answers: ['maya', 'lara', 'maya'] });
    expect(assignedByChild(s)).toEqual({
      lara: ['tg-path://lara-1', 'tg-path://unclear-2'],
      maya: ['tg-path://unclear-1', 'tg-path://unclear-3'],
    });
  });
});

describe('answerAttribution', () => {
  it('records the answer, stamps the page into the child library, and keeps the state open', async () => {
    const { storage, samples, current } = fakeStorage(state());
    const outcome = await answerAttribution(storage, 'chat-1', 'attr:maya:1');
    expect(outcome.kind).toBe('recorded');
    expect(current()?.answers).toEqual([null, 'maya', null]);
    expect(samples.maya).toEqual([
      expect.objectContaining({ ref: 'tg-path://unclear-2', yearGroup: 'Y4', phase: 'KS2 lower (Y3-4)' }),
    ]);
    expect(samples.maya![0]!.capturedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('completes on the last page and clears the open batch', async () => {
    const { storage, current } = fakeStorage(state({ answers: ['lara', 'lara', null] }));
    const outcome = await answerAttribution(storage, 'chat-1', 'attr:maya:2');
    expect(outcome.kind).toBe('complete');
    expect(current()).toBeNull();
  });

  it('answers "already" for a page placed earlier, so a repeat tap changes nothing', async () => {
    const { storage, samples } = fakeStorage(state({ answers: ['lara', null, null] }));
    const outcome = await answerAttribution(storage, 'chat-1', 'attr:maya:0');
    expect(outcome.kind).toBe('already');
    expect(samples.maya).toBeUndefined();
  });

  it('ignores a tap when no batch is waiting, and rejects malformed data', async () => {
    const none = fakeStorage(null);
    expect((await answerAttribution(none.storage, 'chat-1', 'attr:maya:0')).kind).toBe('ignored');
    const open = fakeStorage(state());
    expect((await answerAttribution(open.storage, 'chat-1', 'attr:maya:x')).kind).toBe('invalid');
    expect((await answerAttribution(open.storage, 'chat-1', 'attr:nobody:0')).kind).toBe('invalid');
  });

  it('stamps a year group outside Years 1 to 6 as unphased, not with a guessed phase', async () => {
    const { storage, samples } = fakeStorage(state({ yearGroup: 'Reception' }));
    await answerAttribution(storage, 'chat-1', 'attr:lara:0');
    expect(samples.lara![0]!.phase).toBe('unphased');
  });
});
