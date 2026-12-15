import { describe, it, expect, beforeEach, vi } from 'vitest';
import worker, { logAckRejection, resetAckRejectionLog } from '../src/worker.js';
import { StorageFactory, QueueFactory, MessagingFactory, VisionFactory, MockMessagingAdapter } from '@hex-aim/adapters';
import { SettingsManager } from '@hex-aim/core';

// The QStash verifier fails closed without a destination URL (AIM_WORKER_URL has no default). Set it for this suite.
SettingsManager.getInstance().set('AIM_WORKER_URL', 'https://test.invalid/api/jobs/process-assessment');
const TEST_TG_SECRET = 'test-telegram-secret';
const TEST_ENV = { TELEGRAM_SECRET_TOKEN: TEST_TG_SECRET } as any;
// Fixture secret for the AGY acknowledgement route, never a real secret. The route stays closed without it.
const TEST_AGY_ACK_SECRET = 'test-agy-ack-secret-not-real';
const ACK_ENV = { ...TEST_ENV, AGY_ACK_SECRET: TEST_AGY_ACK_SECRET, AGY_ACK_CHAT_ID: '987654' } as any;

// /jobs/process-assessment now requires a QStash signature. The SDK Receiver is mocked: only this
// placeholder signature verifies. Signature rejection itself is covered in qstashSignature.test.ts.
const TEST_QSTASH_SIGNATURE = 'test-qstash-signature';
const QSTASH_ENV = {
  ...TEST_ENV,
  QSTASH_CURRENT_SIGNING_KEY: 'test-current-signing-key',
  QSTASH_NEXT_SIGNING_KEY: 'test-next-signing-key',
} as any;
vi.mock('@upstash/qstash', () => ({
  Receiver: class {
    verify = async ({ signature }: { signature: string }) => {
      if (signature !== TEST_QSTASH_SIGNATURE) throw new Error('invalid signature');
      return true;
    };
  },
}));

describe('Apps/Bot Worker & Intake Pipeline', () => {
  beforeEach(() => {
    StorageFactory.reset();
    // Ask for the in-memory store by name: only then are its replay-guard claims trusted by the job route.
    StorageFactory.getStorage('memory');
    QueueFactory.reset();
    MessagingFactory.reset();
    VisionFactory.reset();
    VisionFactory.getVision('mock');
  });

  it('GET /health returns 200 OK and service metadata', async () => {
    const req = new Request('https://worker/health', { method: 'GET' });
    const res = await worker.fetch(req, TEST_ENV, {} as any);
    expect(res.status).toBe(200);

    const body = await res.json() as any;
    expect(body.status).toBe('ok');
    expect(body.project).toBe('hex-aim');
  });

  it('POST /webhook/telegram handles /start command', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    const req = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': TEST_TG_SECRET },
      body: JSON.stringify({
        message: {
          chat: { id: 987654 },
          text: '/start',
        },
      }),
    });

    const res = await worker.fetch(req, TEST_ENV, {} as any);
    expect(res.status).toBe(200);

    expect(messaging.sentMessages).toHaveLength(1);
    expect(messaging.sentMessages[0]?.chatId).toBe('987654');
    expect(messaging.sentMessages[0]?.text).toContain('Welcome to HEX-AIM');
  });

  it('POST /webhook/telegram receives photo, sends confirmation card, and enqueues job', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    const req = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': TEST_TG_SECRET },
      body: JSON.stringify({
        message: {
          chat: { id: 987654 },
          photo: [
            { file_id: 'thumb_123', width: 100, height: 100 },
            { file_id: 'full_123', width: 800, height: 1000 },
          ],
        },
      }),
    });

    const res = await worker.fetch(req, TEST_ENV, {} as any);
    expect(res.status).toBe(200);

    const body = await res.json() as any;
    expect(body.ok).toBe(true);
    expect(body.queued).toBe(true);
    expect(body.messageId).toBeTruthy();

    expect(messaging.sentMessages.length).toBeGreaterThan(0);
    expect(messaging.sentMessages[0]?.chatId).toBe('987654');
  });

  it('POST /jobs/process-assessment runs full pipeline and delivers remediation packs', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    const req = new Request('https://worker/jobs/process-assessment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Upstash-Signature': TEST_QSTASH_SIGNATURE, 'Upstash-Message-Id': 'msg_worker_test' },
      body: JSON.stringify({
        studentId: 'student_pilot_01',
        chatId: '987654',
        imageUrls: ['https://example.com/quiz_p1.jpg'],
        subjectId: 'maths',
        yearGroup: 'Y4',
        termWeek: 2,
        schoolId: 'asten-college',
      }),
    });

    const res = await worker.fetch(req, QSTASH_ENV, {} as any);
    expect(res.status).toBe(200);

    const body = await res.json() as any;
    expect(body.ok).toBe(true);
    expect(body.result.sprintId).toBeTruthy();
    expect(body.result.guideId).toBeTruthy();
    expect(body.result.score.total).toBeGreaterThan(0);

    // Verify pack delivery via messaging adapter
    expect(messaging.deliveredPacks).toHaveLength(1);
    expect(messaging.deliveredPacks[0]?.chatId).toBe('987654');
    const pack = messaging.deliveredPacks[0]?.packs as any;
    expect(pack.studentPackHtml).toContain('https://aim.getvintel.com/sprint/');
    expect(pack.coachingGuideHtml).toContain('https://aim.getvintel.com/guide/');
  }, 15000);

  it('POST /webhook/telegram handles /progress command and view_progress callback', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    // 1. Send /progress command
    const reqProgress = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': TEST_TG_SECRET },
      body: JSON.stringify({
        message: {
          chat: { id: 987654 },
          text: '/progress',
        },
      }),
    });

    const resProgress = await worker.fetch(reqProgress, TEST_ENV, {} as any);
    expect(resProgress.status).toBe(200);
    const lastMsg = messaging.sentMessages[messaging.sentMessages.length - 1];
    expect(lastMsg?.text).toContain('On-Demand Student Mastery & Progress');

    // Seed one real Maths test uploaded three times: it must count as one test.
    const storage = StorageFactory.getStorage();
    for (const n of [1, 2, 3]) {
      await storage.saveAssessment({
        id: `sub_lara_maths_${n}`,
        canonicalMasterId: 'master_asten-college:Y4:maths:w3',
        studentId: 'lara',
        subjectId: 'maths',
        date: '2026-10-25',
        termWeek: 3,
        rawScore: 1,
        totalScore: 3,
        percentage: 33,
        items: [
          { qNum: '1', conceptCode: 'Y4.MATH.NPV.EMPTY_COLUMNS', studentAnswer: '24,16', correctAnswer: '24,106', status: 'fail', errorClass: 'ERR_PHANTOM_ZERO', cognitiveFactor: 'empty_column_omission' },
        ],
        sourceImageUrls: [`https://example.test/photos/file_${n}.jpg`],
      });
    }

    // 2. Click callback query view_progress:lara
    const reqCallbackLara = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': TEST_TG_SECRET },
      body: JSON.stringify({
        callback_query: {
          id: 'cb_123',
          data: 'view_progress:lara',
          message: {
            chat: { id: 987654 },
            message_id: 111,
          },
        },
      }),
    });

    const resCbLara = await worker.fetch(reqCallbackLara, TEST_ENV, {} as any);
    expect(resCbLara.status).toBe(200);
    const laraCard = messaging.sentMessages[messaging.sentMessages.length - 1];
    expect(laraCard?.text).toContain("Lara's Academic Mastery Snapshot");
    expect(laraCard?.text).toContain('ERR_PHANTOM_ZERO');
    expect(laraCard?.text).toContain('Maths');
    expect(laraCard?.text).toContain('1 · 33%');
    expect(laraCard?.text).not.toContain('No results recorded yet');

    // 3. Click callback query view_progress:maya
    const reqCallbackMaya = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': TEST_TG_SECRET },
      body: JSON.stringify({
        callback_query: {
          id: 'cb_124',
          data: 'view_progress:maya',
          message: {
            chat: { id: 987654 },
            message_id: 112,
          },
        },
      }),
    });

    const resCbMaya = await worker.fetch(reqCallbackMaya, TEST_ENV, {} as any);
    expect(resCbMaya.status).toBe(200);
    const mayaCard = messaging.sentMessages[messaging.sentMessages.length - 1];
    expect(mayaCard?.text).toContain("Maya's Academic Mastery Snapshot");
    // Maya has no stored tests in this fixture: the card must say so, not show invented errors.
    expect(mayaCard?.text).toContain('No recorded errors yet');
    expect(mayaCard?.text).not.toContain('ERR_SHARED_PREFIX_ORDERING');

    // 4. Click callback query view_progress:all (Side-by-side comparative card)
    const reqCallbackAll = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': TEST_TG_SECRET },
      body: JSON.stringify({
        callback_query: {
          id: 'cb_125',
          data: 'view_progress:all',
          message: {
            chat: { id: 987654 },
            message_id: 113,
          },
        },
      }),
    });

    const resCbAll = await worker.fetch(reqCallbackAll, TEST_ENV, {} as any);
    expect(resCbAll.status).toBe(200);
    const allCard = messaging.sentMessages[messaging.sentMessages.length - 1];
    expect(allCard?.text).toContain('Comparative Academic Snapshot • All Children');
    expect(allCard?.text).toContain('<pre>');
    expect(allCard?.text).toContain('Lara tests');
    expect(allCard?.text).toMatch(/Maths\s+│[^\n]*1 · 33%/);
    expect(allCard?.text).toContain('Lara');
    expect(allCard?.text).toContain('Maya');
  });

  it('POST /api/telegram/acknowledge sends confirmation receipt to chat', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    const req = new Request('https://worker/api/telegram/acknowledge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AGY-Ack-Secret': TEST_AGY_ACK_SECRET },
      body: JSON.stringify({
        chatId: '987654',
        taskNumber: 'TASK-101',
        action: 'Completed & Deployed',
        summary: 'Comparative All-Kids progress snapshot card active.',
      }),
    });

    const res = await worker.fetch(req, ACK_ENV, {} as any);
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.ok).toBe(true);

    const lastMsg = messaging.sentMessages[messaging.sentMessages.length - 1];
    expect(lastMsg?.chatId).toBe('987654');
    expect(lastMsg?.text).toContain('AGY Session Acknowledged Receipt');
    expect(lastMsg?.text).toContain('TASK-101');
    expect(lastMsg?.text).toContain('Comparative All-Kids progress snapshot card active.');
  });

  it('Stage 1 vs Stage 2 Ingestion: emits scorecard first, compiles sprint only on demand', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    // Stage 1: Assessment processed without auto-compile
    const reqStage1 = new Request('https://worker/jobs/process-assessment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Upstash-Signature': TEST_QSTASH_SIGNATURE, 'Upstash-Message-Id': 'msg_worker_test' },
      body: JSON.stringify({
        studentId: 'lara',
        chatId: '987654',
        imageUrls: ['https://example.com/quiz_science_1.jpg'],
        subjectId: 'science',
        termWeek: 8,
        autoCompileSprint: false,
      }),
    });

    const resStage1 = await worker.fetch(reqStage1, QSTASH_ENV, {} as any);
    expect(resStage1.status).toBe(200);

    // Verify Scorecard was emitted in chat
    const scorecardMsg = messaging.sentMessages.find(m => m.text.includes('Assessment Diagnostic Scorecard'));
    expect(scorecardMsg).toBeTruthy();
    expect(scorecardMsg?.text).toContain('Assessment Diagnostic Scorecard: Lara');
    expect(scorecardMsg?.text).toContain('Science');

    // In Stage 1, zero PDF packs should be delivered
    expect(messaging.deliveredPacks).toHaveLength(0);

    // Stage 2: Parent taps "Generate Follow-up Sprint Now" callback
    const reqGenSprint = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': TEST_TG_SECRET },
      body: JSON.stringify({
        callback_query: {
          id: 'cb_gen_sprint_1',
          data: 'gen_sprint:lara:science:8',
          message: {
            chat: { id: 987654 },
            message_id: 301,
          },
        },
      }),
    });

    const resGenSprint = await worker.fetch(reqGenSprint, TEST_ENV, {} as any);
    expect(resGenSprint.status).toBe(200);

    // Now PDF packs must be delivered
    expect(messaging.deliveredPacks.length).toBeGreaterThan(0);
    expect(messaging.deliveredPacks[0]?.chatId).toBe('987654');
  }, 15000);

  it('Stage 1 Defer: save_portfolio confirms save without compiling PDFs', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    const reqSave = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': TEST_TG_SECRET },
      body: JSON.stringify({
        callback_query: {
          id: 'cb_save_1',
          data: 'save_portfolio:maya:maths:8',
          message: {
            chat: { id: 987654 },
            message_id: 401,
          },
        },
      }),
    });

    const resSave = await worker.fetch(reqSave, TEST_ENV, {} as any);
    expect(resSave.status).toBe(200);

    const confirmMsg = messaging.sentMessages[messaging.sentMessages.length - 1];
    expect(confirmMsg?.text).toContain("Saved to Maya's Portfolio!");
    expect(messaging.deliveredPacks).toHaveLength(0);
  });

  it('Language Switcher: switches language to Arabic and English via commands and callbacks', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    // 1. Send /ar command to switch to Arabic
    const reqAr = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': TEST_TG_SECRET },
      body: JSON.stringify({
        message: {
          chat: { id: 778899 },
          text: '/ar',
        },
      }),
    });

    const resAr = await worker.fetch(reqAr, TEST_ENV, {} as any);
    expect(resAr.status).toBe(200);
    const bodyAr = await resAr.json() as any;
    expect(bodyAr.action).toBe('language_switched');
    expect(bodyAr.lang).toBe('ar');

    const lastMsgAr = messaging.sentMessages[messaging.sentMessages.length - 1];
    expect(lastMsgAr?.text).toContain('العربية 🇪🇬');

    // 2. Callback query to switch to English
    const reqEnCb = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': TEST_TG_SECRET },
      body: JSON.stringify({
        callback_query: {
          id: 'cb_lang_en',
          data: 'set_lang:en',
          message: {
            chat: { id: 778899 },
            message_id: 888,
          },
        },
      }),
    });

    const resEnCb = await worker.fetch(reqEnCb, TEST_ENV, {} as any);
    expect(resEnCb.status).toBe(200);
    const bodyEn = await resEnCb.json() as any;
    expect(bodyEn.action).toBe('language_switched');
    expect(bodyEn.lang).toBe('en');

    const lastMsgEn = messaging.sentMessages[messaging.sentMessages.length - 1];
    expect(lastMsgEn?.text).toContain('English 🇬🇧');
  });
});

describe('Telegram webhook secret check (fail closed)', () => {
  const update = { update_id: 1, message: { message_id: 1, date: 0, chat: { id: 1, type: 'private' }, from: { id: 1, is_bot: false, first_name: 'x' }, text: '/start' } };

  it('rejects a POST with no secret header with 401 and does not process the update', async () => {
    const req = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(update),
    });
    const res = await worker.fetch(req, TEST_ENV, {} as any);
    expect(res.status).toBe(401);
  });

  it('rejects a POST with a wrong secret header with 401', async () => {
    const req = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': 'wrong' },
      body: JSON.stringify(update),
    });
    const res = await worker.fetch(req, TEST_ENV, {} as any);
    expect(res.status).toBe(401);
  });

  it('fails closed when the server has no secret configured, even with a header', async () => {
    const req = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': 'anything' },
      body: JSON.stringify(update),
    });
    const res = await worker.fetch(req, {} as any, {} as any);
    expect(res.status).toBe(401);
  });
});

describe('AGY acknowledgement authentication and chat routing (fail closed)', () => {
  const JSON_HEADERS = { 'Content-Type': 'application/json' };
  const ackRequest = (headers: Record<string, string>, body: Record<string, unknown> = { chatId: '987654', taskNumber: 'TASK-X', action: 'Completed', summary: 'x' }) =>
    new Request('https://worker/api/telegram/acknowledge', { method: 'POST', headers, body: JSON.stringify(body) });

  it('rejects an acknowledgement with no X-AGY-Ack-Secret header with 401 and sends nothing', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;
    const before = messaging.sentMessages.length;
    const res = await worker.fetch(ackRequest(JSON_HEADERS), ACK_ENV, {} as any);
    expect(res.status).toBe(401);
    expect(messaging.sentMessages.length).toBe(before);
  });

  it('rejects a wrong secret with 401', async () => {
    const res = await worker.fetch(ackRequest({ ...JSON_HEADERS, 'X-AGY-Ack-Secret': 'wrong' }), ACK_ENV, {} as any);
    expect(res.status).toBe(401);
  });

  it('stays closed when AGY_ACK_SECRET is not configured, even with a header', async () => {
    const res = await worker.fetch(ackRequest({ ...JSON_HEADERS, 'X-AGY-Ack-Secret': 'anything' }), { ...ACK_ENV, AGY_ACK_SECRET: undefined } as any, {} as any);
    expect(res.status).toBe(401);
  });

  it('returns 400 with no chat in the request and AGY_ACK_CHAT_ID unset, and sends nothing', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;
    const before = messaging.sentMessages.length;
    const res = await worker.fetch(ackRequest({ ...JSON_HEADERS, 'X-AGY-Ack-Secret': TEST_AGY_ACK_SECRET }, { taskNumber: 'TASK-X', action: 'Completed', summary: 'x' }), { ...ACK_ENV, AGY_ACK_CHAT_ID: undefined } as any, {} as any);
    expect(res.status).toBe(400);
    expect(messaging.sentMessages.length).toBe(before);
  });

  it('uses AGY_ACK_CHAT_ID when the request names no chat', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;
    const res = await worker.fetch(ackRequest({ ...JSON_HEADERS, 'X-AGY-Ack-Secret': TEST_AGY_ACK_SECRET }, { taskNumber: 'TASK-X', action: 'Completed', summary: 'x' }), { ...ACK_ENV, AGY_ACK_CHAT_ID: '111222' } as any, {} as any);
    expect(res.status).toBe(200);
    expect(messaging.sentMessages[messaging.sentMessages.length - 1]?.chatId).toBe('111222');
  });

  it('refuses a chat that is not in AGY_ACK_CHAT_ID with 403 and sends nothing', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;
    const before = messaging.sentMessages.length;
    const res = await worker.fetch(ackRequest({ ...JSON_HEADERS, 'X-AGY-Ack-Secret': TEST_AGY_ACK_SECRET }, { chatId: '555000', taskNumber: 'TASK-X', action: 'Completed', summary: 'x' }), ACK_ENV, {} as any);
    expect(res.status).toBe(403);
    expect(messaging.sentMessages.length).toBe(before);
  });

  it('refuses every requested chat when AGY_ACK_CHAT_ID is unset', async () => {
    const res = await worker.fetch(ackRequest({ ...JSON_HEADERS, 'X-AGY-Ack-Secret': TEST_AGY_ACK_SECRET }), { ...ACK_ENV, AGY_ACK_CHAT_ID: undefined } as any, {} as any);
    expect(res.status).toBe(403);
  });

  it('accepts any chat in a comma-separated AGY_ACK_CHAT_ID, and defaults to the first', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;
    const env = { ...ACK_ENV, AGY_ACK_CHAT_ID: ' 111222 , 333444 ' } as any;
    const secret = { ...JSON_HEADERS, 'X-AGY-Ack-Secret': TEST_AGY_ACK_SECRET };
    expect((await worker.fetch(ackRequest(secret, { chatId: '333444', taskNumber: 'T', action: 'Done', summary: 'x' }), env, {} as any)).status).toBe(200);
    expect(messaging.sentMessages[messaging.sentMessages.length - 1]?.chatId).toBe('333444');
    expect((await worker.fetch(ackRequest(secret, { taskNumber: 'T', action: 'Done', summary: 'x' }), env, {} as any)).status).toBe(200);
    expect(messaging.sentMessages[messaging.sentMessages.length - 1]?.chatId).toBe('111222');
  });

  it('logs at most one rejected acknowledgement a minute, then reports how many were held back', () => {
    resetAckRejectionLog();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(logAckRejection('r', 0)).toBe(true);
    expect(logAckRejection('r', 1_000)).toBe(false);
    expect(logAckRejection('r', 59_999)).toBe(false);
    expect(logAckRejection('r', 60_000)).toBe(true);
    expect(err).toHaveBeenCalledTimes(2);
    expect(String(err.mock.calls[1]?.[0])).toContain('2 more rejected');
    err.mockRestore();
    resetAckRejectionLog();
  });
});
