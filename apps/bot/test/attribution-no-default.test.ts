import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  StorageFactory,
  VisionFactory,
  MessagingFactory,
  InMemoryStorageAdapter,
} from '@hex-aim/adapters';
import {
  processAssessmentJob,
  processBatchAssessmentJob,
  UNREADABLE_CHILD_RESEND_MESSAGE,
  BATCH_UNSORTED_RESEND_MESSAGE,
  classifyDetectedName,
  releaseRejectedUploads,
  RELEASE_TIMEOUT_MS,
} from '../src/jobs/processAssessment.js';
import { IntakeDeduplicator, SettingsManager } from '@hex-aim/core';

const CHAT_ID = 'test-chat-attrib';
const IMAGE = 'https://example.com/page-1.jpg';

function fakeVision(detectedStudentName?: string) {
  return {
    extractAssessment: vi.fn(async () => ({
      items: [],
      rawScore: 3,
      totalScore: 4,
      detectedStudentName,
      detectedSubject: 'science',
      detectedWeek: 3,
    })),
  };
}

function fakeMessaging() {
  return {
    sendMessage: vi.fn(async () => undefined),
    sendBatchIntakeSummary: vi.fn(async () => undefined),
  };
}

// The family copy is checked on its own words, not against the implementation constant,
// so a change that drops the resend instruction fails here.
function expectResendInstruction(text: unknown) {
  expect(String(text)).toMatch(/nothing was recorded/i);
  expect(String(text)).toMatch(/name clearly visible/i);
}

async function runPartition(partition: Record<string, unknown>) {
  const { SettingsManager } = await import('@hex-aim/core');
  const settings = SettingsManager.getInstance();
  settings.set('ai.openrouter.api_key', 'test-key-placeholder');
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
    if (String(input).includes('example.com')) return new Response('not an image', { status: 404 });
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(partition) } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.spyOn(VisionFactory, 'getVision').mockReturnValue(fakeVision(undefined) as any);
  try {
    await processBatchAssessmentJob({
      chatId: CHAT_ID,
      guardianId: 'g1',
      imageUrls: [IMAGE, 'https://example.com/page-2.jpg'],
    });
  } finally {
    settings.set('ai.openrouter.api_key', undefined);
  }
}

describe('attribution: no default child', () => {
  let storage: InMemoryStorageAdapter;
  let messaging: ReturnType<typeof fakeMessaging>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    storage = new InMemoryStorageAdapter();
    messaging = fakeMessaging();
    vi.spyOn(StorageFactory, 'getStorage').mockReturnValue(storage as any);
    vi.spyOn(MessagingFactory, 'getMessaging').mockReturnValue(messaging as any);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes nothing to lara or maya for an unreadable name, logs the reason, and sends the resend message once', async () => {
    vi.spyOn(VisionFactory, 'getVision').mockReturnValue(fakeVision(undefined) as any);

    const result = await processAssessmentJob({
      chatId: CHAT_ID,
      imageUrls: [IMAGE],
    });

    expect(result.status).toBe('unassigned');
    expect(await storage.getStudentAssessments('lara')).toEqual([]);
    expect(await storage.getStudentAssessments('maya')).toEqual([]);
    expect(await storage.getStudentGaps('lara')).toEqual([]);
    expect(await storage.getStudentGaps('maya')).toEqual([]);

    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('UnreadableChildError'));
    expect(messaging.sendMessage).toHaveBeenCalledTimes(1);
    expect(messaging.sendMessage).toHaveBeenCalledWith(CHAT_ID, UNREADABLE_CHILD_RESEND_MESSAGE);
  });

  it('routes a detected "Maya" name to maya and sends no resend message', async () => {
    vi.spyOn(VisionFactory, 'getVision').mockReturnValue(fakeVision('Maya Bakri') as any);

    const result = await processAssessmentJob({ chatId: CHAT_ID, imageUrls: [IMAGE] });

    expect(result.status).toBe('assigned');
    expect(result.status === 'assigned' && result.studentId).toBe('maya');
    expect(await storage.getStudentAssessments('maya')).toHaveLength(1);
    expect(await storage.getStudentAssessments('lara')).toEqual([]);
    expect(messaging.sendMessage).not.toHaveBeenCalledWith(CHAT_ID, UNREADABLE_CHILD_RESEND_MESSAGE);
  });

  it('routes a detected "Lara" name to lara and sends no resend message', async () => {
    vi.spyOn(VisionFactory, 'getVision').mockReturnValue(fakeVision('Lara Bakri') as any);

    const result = await processAssessmentJob({ chatId: CHAT_ID, imageUrls: [IMAGE] });

    expect(result.status).toBe('assigned');
    expect(result.status === 'assigned' && result.studentId).toBe('lara');
    expect(await storage.getStudentAssessments('lara')).toHaveLength(1);
    expect(await storage.getStudentAssessments('maya')).toEqual([]);
    expect(messaging.sendMessage).not.toHaveBeenCalledWith(CHAT_ID, UNREADABLE_CHILD_RESEND_MESSAGE);
  });

  it('batch with an unreadable page: no record for lara or maya, one resend message for the batch', async () => {
    // One image skips the AI partition, so the page has no child and must be rejected.
    vi.spyOn(VisionFactory, 'getVision').mockReturnValue(fakeVision(undefined) as any);

    await processBatchAssessmentJob({
      chatId: CHAT_ID,
      guardianId: 'g1',
      imageUrls: [IMAGE],
    });

    expect(await storage.getStudentAssessments('lara')).toEqual([]);
    expect(await storage.getStudentAssessments('maya')).toEqual([]);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('UnreadableChildError'));
    expect(messaging.sendMessage).toHaveBeenCalledTimes(1);
    expect(messaging.sendMessage).toHaveBeenCalledWith(CHAT_ID, UNREADABLE_CHILD_RESEND_MESSAGE);
  });

  it('the resend copy tells the family nothing was recorded and to resend with the name visible', () => {
    expectResendInstruction(UNREADABLE_CHILD_RESEND_MESSAGE);
    expectResendInstruction(BATCH_UNSORTED_RESEND_MESSAGE);
  });

  it('a whitespace-only name is not a name: rejected, nothing recorded', async () => {
    vi.spyOn(VisionFactory, 'getVision').mockReturnValue(fakeVision('   ') as any);

    const result = await processAssessmentJob({ chatId: CHAT_ID, imageUrls: [IMAGE] });

    expect(result.status).toBe('unassigned');
    expect(await storage.getStudentAssessments('')).toEqual([]);
    expect(messaging.sendMessage).toHaveBeenCalledTimes(1);
    expectResendInstruction(messaging.sendMessage.mock.calls[0]?.[1]);
  });

  it('the adapter placeholder "Student-auto" is not a name: rejected, no synthetic student', async () => {
    vi.spyOn(VisionFactory, 'getVision').mockReturnValue(fakeVision('Student-auto') as any);

    const result = await processAssessmentJob({ chatId: CHAT_ID, imageUrls: [IMAGE], studentId: 'auto' });

    expect(result.status).toBe('unassigned');
    expect(await storage.getStudentAssessments('student-auto')).toEqual([]);
    expect(messaging.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('classifyDetectedName ignores placeholders and blanks, and keeps explicit student ids', () => {
    expect(classifyDetectedName('Student-lara', 'lara')).toBe('lara');
    expect(classifyDetectedName('Student-xyz', 'xyz')).toBe('xyz');
    expect(classifyDetectedName('Student-auto', 'auto')).toBeNull();
    expect(classifyDetectedName('Student-auto', undefined)).toBeNull();
    expect(classifyDetectedName('Student-Auto', '  ')).toBeNull();
    expect(classifyDetectedName('  ', undefined)).toBeNull();
    expect(classifyDetectedName(undefined, 'auto')).toBeNull();
    expect(classifyDetectedName('Maya B', 'auto')).toBe('maya');
    expect(classifyDetectedName('Omar Ali', undefined)).toBe('omar_ali');
  });

  it('the rejection log carries no chat id', async () => {
    vi.spyOn(VisionFactory, 'getVision').mockReturnValue(fakeVision(undefined) as any);

    await processAssessmentJob({ chatId: CHAT_ID, imageUrls: [IMAGE] });

    const logged = errorSpy.mock.calls.map(args => args.join(' ')).join('\n');
    expect(logged).toContain('UnreadableChildError');
    expect(logged).not.toContain(CHAT_ID);
  });

  it('a multi-page batch the partition could not sort: one "could not sort" message, no summary, nothing recorded', async () => {
    // No OpenRouter key in tests, so the partition is unavailable for a batch of three.
    vi.spyOn(VisionFactory, 'getVision').mockReturnValue(fakeVision(undefined) as any);

    await processBatchAssessmentJob({
      chatId: CHAT_ID,
      guardianId: 'g1',
      imageUrls: [IMAGE, 'https://example.com/page-2.jpg', 'https://example.com/page-3.jpg'],
    });

    expect(messaging.sendBatchIntakeSummary).not.toHaveBeenCalled();
    expect(messaging.sendMessage).toHaveBeenCalledTimes(1);
    expect(messaging.sendMessage).toHaveBeenCalledWith(CHAT_ID, BATCH_UNSORTED_RESEND_MESSAGE);
    expect(await storage.getStudentAssessments('lara')).toEqual([]);
    expect(await storage.getStudentAssessments('maya')).toEqual([]);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('partition_unavailable'));
  });

  it('a delivery failure for the assigned pages still sends the resend request for the unassigned page, then rethrows', async () => {
    const { SettingsManager } = await import('@hex-aim/core');
    const settings = SettingsManager.getInstance();
    settings.set('ai.openrouter.api_key', 'test-key-placeholder');
    // Partition: page 0 is Lara's, page 1 is nobody's.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      if (String(input).includes('example.com')) return new Response('not an image', { status: 404 });
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ laraPageIndices: [0], mayaPageIndices: [], detectedSubject: 'science', detectedWeek: 3 }) } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.spyOn(VisionFactory, 'getVision').mockReturnValue({
      extractAssessment: vi.fn(async () => { throw new Error('vision down'); }),
    } as any);

    try {
      await expect(processBatchAssessmentJob({
        chatId: CHAT_ID,
        guardianId: 'g1',
        imageUrls: [IMAGE, 'https://example.com/page-2.jpg'],
      })).rejects.toThrow('vision down');
    } finally {
      settings.set('ai.openrouter.api_key', undefined);
    }

    expect(messaging.sendMessage).toHaveBeenCalledWith(CHAT_ID, UNREADABLE_CHILD_RESEND_MESSAGE);
    expect(messaging.sendMessage.mock.calls.filter(c => c[1] === UNREADABLE_CHILD_RESEND_MESSAGE)).toHaveLength(1);
  });

  it('a partition reply without page arrays counts as unavailable, not as an unreadable name', async () => {
    await runPartition({});
    expect(messaging.sendMessage).toHaveBeenCalledTimes(1);
    expect(messaging.sendMessage).toHaveBeenCalledWith(CHAT_ID, BATCH_UNSORTED_RESEND_MESSAGE);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('partition_unavailable'));
  });

  it('a partition that assigns no page in a multi-page batch counts as unavailable', async () => {
    await runPartition({ laraPageIndices: [], mayaPageIndices: [] });
    expect(messaging.sendMessage).toHaveBeenCalledTimes(1);
    expect(messaging.sendMessage).toHaveBeenCalledWith(CHAT_ID, BATCH_UNSORTED_RESEND_MESSAGE);
    expect(await storage.getStudentAssessments('lara')).toEqual([]);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('partition_unavailable'));
  });

  describe('a page rejected for resend can be sent again', () => {
    const GUARDIAN = 'guardian_resend';
    const upload = (fileIdentifier: string) =>
      IntakeDeduplicator.evaluateUpload({ guardianId: GUARDIAN, fileIdentifier }, storage, SettingsManager.getInstance());

    it('an unreadable single page is forgotten by the duplicate gate, so the resend is accepted with no strike', async () => {
      vi.spyOn(VisionFactory, 'getVision').mockReturnValue(fakeVision(undefined) as any);
      expect((await upload('uniq-page-1')).isDuplicate).toBe(false);

      const result = await processAssessmentJob({ chatId: CHAT_ID, guardianId: GUARDIAN, imageUrls: [IMAGE], fileUniqueIds: ['uniq-page-1'], uploadsRecordedBefore: new Date().toISOString() });
      expect(result.status).toBe('unassigned');

      const resend = await upload('uniq-page-1');
      expect(resend.isDuplicate).toBe(false);
      expect(resend.duplicateCount).toBe(0);
      expect((await storage.getGuardianStrikes(GUARDIAN))?.strikeCount ?? 0).toBe(0);
    });

    it('an unreadable page in a batch is forgotten too', async () => {
      vi.spyOn(VisionFactory, 'getVision').mockReturnValue(fakeVision(undefined) as any);
      await upload('uniq-batch-1');
      await processBatchAssessmentJob({ chatId: CHAT_ID, guardianId: GUARDIAN, imageUrls: [IMAGE], fileUniqueIds: ['uniq-batch-1'], uploadsRecordedBefore: new Date().toISOString() });
      expect((await upload('uniq-batch-1')).isDuplicate).toBe(false);
    });

    it('a page filed under a child stays recorded, so sending it again is still a duplicate', async () => {
      vi.spyOn(VisionFactory, 'getVision').mockReturnValue(fakeVision('Maya') as any);
      await upload('uniq-maya-1');
      const result = await processAssessmentJob({ chatId: CHAT_ID, guardianId: GUARDIAN, imageUrls: [IMAGE], fileUniqueIds: ['uniq-maya-1'], uploadsRecordedBefore: new Date().toISOString() });
      expect(result.status).not.toBe('unassigned');
      expect((await upload('uniq-maya-1')).isDuplicate).toBe(true);
    });

    it('a late or retried rejection does not erase the record of a newer, successful resend', async () => {
      vi.spyOn(VisionFactory, 'getVision').mockReturnValue(fakeVision(undefined) as any);
      await upload('uniq-retry-1');
      const handedOver = new Date().toISOString();
      const job = { chatId: CHAT_ID, guardianId: GUARDIAN, imageUrls: [IMAGE], fileUniqueIds: ['uniq-retry-1'], uploadsRecordedBefore: handedOver };
      expect((await processAssessmentJob(job)).status).toBe('unassigned');

      // The family resends after the rejection; the gate records it again, later than the hand-over.
      await new Promise((r) => setTimeout(r, 5));
      expect((await upload('uniq-retry-1')).isDuplicate).toBe(false);

      // A retry of the first job (same payload) must not forget the resend's record.
      await processAssessmentJob(job);
      expect((await upload('uniq-retry-1')).isDuplicate).toBe(true);
    });

    it('a job queued without an upload cutoff forgets nothing, so a retry cannot erase a resend', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const forget = vi.fn(async () => true);
      expect(await releaseRejectedUploads({ forgetFileHash: forget }, GUARDIAN, ['a'])).toBe(0);
      expect(forget).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('no upload cutoff'));
    });

    it('a stalled store is given up on, so the resend message still goes out', async () => {
      vi.useFakeTimers();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const pending = releaseRejectedUploads(
          { forgetFileHash: () => new Promise<boolean>(() => undefined) }, GUARDIAN, ['a'], new Date().toISOString());
        await vi.advanceTimersByTimeAsync(RELEASE_TIMEOUT_MS + 1);
        expect(await pending).toBe(0);
        expect(warn).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a storage failure while forgetting is logged and does not stop the resend message', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const released = await releaseRejectedUploads(
        { forgetFileHash: async () => { throw new Error('redis down'); } }, GUARDIAN, ['a', undefined, ' '], new Date().toISOString());
      expect(released).toBe(0);
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });
});
