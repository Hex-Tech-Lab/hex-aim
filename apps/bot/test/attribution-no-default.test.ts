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
} from '../src/jobs/processAssessment.js';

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
  };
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
});
