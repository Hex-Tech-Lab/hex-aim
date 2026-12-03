import { createHash, createHmac } from 'node:crypto';
import { describe, it, expect, beforeEach } from 'vitest';
import worker from '../src/worker.js';

// Fixture secret, never a real token. Every Telegram webhook call must present it (worker webhook gate).
const TEST_TELEGRAM_SECRET = 'test-telegram-secret';
const TEST_QSTASH_KEY = 'test-qstash-current-signing-key';
const TEST_AGY_ACK_SECRET = 'test-agy-ack-secret-not-real';
const ENV = { TELEGRAM_SECRET_TOKEN: TEST_TELEGRAM_SECRET, QSTASH_CURRENT_SIGNING_KEY: TEST_QSTASH_KEY, AGY_ACK_SECRET: TEST_AGY_ACK_SECRET };

// Signs a job delivery the way QStash does: HS256 JWT, issuer Upstash, sub = URL, body = unpadded base64url SHA-256.
const JOB_URL = 'https://worker/jobs/process-assessment';
function qstashSignature(url: string, body: string, key = TEST_QSTASH_KEY): string {
  const b64 = (buf: Buffer) => buf.toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const header = b64(Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payload = b64(Buffer.from(JSON.stringify({
    iss: 'Upstash', sub: url, iat: now, nbf: now, exp: now + 300,
    body: b64(createHash('sha256').update(body).digest()),
  })));
  return `${header}.${payload}.${b64(createHmac('sha256', key).update(`${header}.${payload}`).digest())}`;
}
function signedJobRequest(body: string, signature = qstashSignature(JOB_URL, body)): Request {
  return new Request(JOB_URL, { method: 'POST', headers: { ...WEBHOOK_HEADERS, 'upstash-signature': signature }, body });
}
const WEBHOOK_HEADERS = { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': TEST_TELEGRAM_SECRET };
import { StorageFactory, QueueFactory, MessagingFactory, VisionFactory, MockMessagingAdapter } from '@hex-aim/adapters';

describe('Apps/Bot Worker & Intake Pipeline', () => {
  beforeEach(() => {
    StorageFactory.reset();
    QueueFactory.reset();
    MessagingFactory.reset();
    VisionFactory.reset();
    VisionFactory.getVision('mock');
  });

  it('GET /health returns 200 OK and service metadata', async () => {
    const req = new Request('https://worker/health', { method: 'GET' });
    const res = await worker.fetch(req, ENV, {} as any);
    expect(res.status).toBe(200);

    const body = await res.json() as any;
    expect(body.status).toBe('ok');
    expect(body.project).toBe('hex-aim');
  });

  it('POST /webhook/telegram handles /start command', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    const req = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: WEBHOOK_HEADERS,
      body: JSON.stringify({
        message: {
          chat: { id: 987654 },
          text: '/start',
        },
      }),
    });

    const res = await worker.fetch(req, ENV, {} as any);
    expect(res.status).toBe(200);

    expect(messaging.sentMessages).toHaveLength(1);
    expect(messaging.sentMessages[0]?.chatId).toBe('987654');
    expect(messaging.sentMessages[0]?.text).toContain('Welcome to HEX-AIM');
  });

  it('POST /webhook/telegram receives photo, sends confirmation card, and enqueues job', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    const req = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: WEBHOOK_HEADERS,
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

    const res = await worker.fetch(req, ENV, {} as any);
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

    const req = signedJobRequest(JSON.stringify({
        studentId: 'stu_aaaaaaaaaaaa',
        chatId: '987654',
        guardianId: 'guardian_987654', // uploader chat = guardian_<chatId>, must be a registered guardian (ADR-006)
        imageUrls: ['https://example.com/quiz_p1.jpg'],
        subjectId: 'maths',
        yearGroup: 'Y4',
        termWeek: 2,
        schoolId: 'asten-college',
      }),
    );

    const res = await worker.fetch(req, ENV, {} as any);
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
      headers: WEBHOOK_HEADERS,
      body: JSON.stringify({
        message: {
          chat: { id: 987654 },
          text: '/progress',
        },
      }),
    });

    const resProgress = await worker.fetch(reqProgress, ENV, {} as any);
    expect(resProgress.status).toBe(200);
    const lastMsg = messaging.sentMessages[messaging.sentMessages.length - 1];
    expect(lastMsg?.text).toContain('On-Demand Student Mastery & Progress');

    // Seed one real Maths test uploaded three times: it must count as one test.
    const storage = StorageFactory.getStorage();
    for (const n of [1, 2, 3]) {
      await storage.saveAssessment({
        id: `sub_stu_aaaaaaaaaaaa_maths_${n}`,
        canonicalMasterId: 'master_asten-college:Y4:maths:w3',
        studentId: 'stu_aaaaaaaaaaaa',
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

    // 2. Click callback query view_progress:stu_aaaaaaaaaaaa
    const reqCallbackStudentA = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: WEBHOOK_HEADERS,
      body: JSON.stringify({
        callback_query: {
          id: 'cb_123',
          data: 'view_progress:stu_aaaaaaaaaaaa',
          message: {
            chat: { id: 987654 },
            message_id: 111,
          },
        },
      }),
    });

    const resCbStudentA = await worker.fetch(reqCallbackStudentA, ENV, {} as any);
    expect(resCbStudentA.status).toBe(200);
    const studentACard = messaging.sentMessages[messaging.sentMessages.length - 1];
    expect(studentACard?.text).toContain("Student A's Academic Mastery Snapshot");
    expect(studentACard?.text).toContain('ERR_PHANTOM_ZERO');
    expect(studentACard?.text).toContain('Maths');
    expect(studentACard?.text).toContain('1 · 33%');
    expect(studentACard?.text).not.toContain('No results recorded yet');

    // 3. Click callback query view_progress:stu_bbbbbbbbbbbb
    const reqCallbackStudentB = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: WEBHOOK_HEADERS,
      body: JSON.stringify({
        callback_query: {
          id: 'cb_124',
          data: 'view_progress:stu_bbbbbbbbbbbb',
          message: {
            chat: { id: 987654 },
            message_id: 112,
          },
        },
      }),
    });

    const resCbStudentB = await worker.fetch(reqCallbackStudentB, ENV, {} as any);
    expect(resCbStudentB.status).toBe(200);
    const studentBCard = messaging.sentMessages[messaging.sentMessages.length - 1];
    expect(studentBCard?.text).toContain("Student B's Academic Mastery Snapshot");
    // Student B has no stored tests in this fixture: the card must say so, not show invented errors.
    expect(studentBCard?.text).toContain('No recorded errors yet');
    expect(studentBCard?.text).not.toContain('ERR_SHARED_PREFIX_ORDERING');

    // 4. Click callback query view_progress:all (Side-by-side comparative card)
    const reqCallbackAll = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: WEBHOOK_HEADERS,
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

    const resCbAll = await worker.fetch(reqCallbackAll, ENV, {} as any);
    expect(resCbAll.status).toBe(200);
    const allCard = messaging.sentMessages[messaging.sentMessages.length - 1];
    expect(allCard?.text).toContain('Comparative Academic Snapshot • All Children');
    // Mobile-safe layout (no fixed-width <pre> table): one block per child per subject.
    expect(allCard?.text).toContain('<pre>'); // the comparison is a monospace table, aligned by Telegram's pre block
    expect(allCard?.text).toContain('Maths');
    expect(allCard?.text).toContain('1 · 33%');
    expect(allCard?.text).toContain('Student A');
    expect(allCard?.text).toContain('Student B');
  });

  it('POST /api/telegram/acknowledge sends confirmation receipt to chat', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    const req = new Request('https://worker/api/telegram/acknowledge', {
      method: 'POST',
      headers: { ...WEBHOOK_HEADERS, 'X-AGY-Ack-Secret': TEST_AGY_ACK_SECRET },
      body: JSON.stringify({
        chatId: '987654',
        taskNumber: 'TASK-101',
        action: 'Completed & Deployed',
        summary: 'Comparative All-Kids progress snapshot card active.',
      }),
    });

    const res = await worker.fetch(req, ENV, {} as any);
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
    const reqStage1 = signedJobRequest(JSON.stringify({
        studentId: 'stu_aaaaaaaaaaaa',
        chatId: '987654',
        guardianId: 'guardian_987654', // uploader chat = guardian_<chatId>, must be a registered guardian (ADR-006)
        imageUrls: ['https://example.com/quiz_science_1.jpg'],
        subjectId: 'science',
        termWeek: 8,
        autoCompileSprint: false,
      }),
    );

    const resStage1 = await worker.fetch(reqStage1, ENV, {} as any);
    expect(resStage1.status).toBe(200);

    // Verify Scorecard was emitted in chat
    const scorecardMsg = messaging.sentMessages.find(m => m.text.includes('Assessment Diagnostic Scorecard'));
    expect(scorecardMsg).toBeTruthy();
    expect(scorecardMsg?.text).toContain('Assessment Diagnostic Scorecard: Student A');
    expect(scorecardMsg?.text).toContain('Science');

    // In Stage 1, zero PDF packs should be delivered
    expect(messaging.deliveredPacks).toHaveLength(0);

    // Stage 2: Parent taps "Generate Follow-up Sprint Now" callback
    const reqGenSprint = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: WEBHOOK_HEADERS,
      body: JSON.stringify({
        callback_query: {
          id: 'cb_gen_sprint_1',
          data: 'gen_sprint:stu_aaaaaaaaaaaa:science:8',
          message: {
            chat: { id: 987654 },
            message_id: 301,
          },
        },
      }),
    });

    const resGenSprint = await worker.fetch(reqGenSprint, ENV, {} as any);
    expect(resGenSprint.status).toBe(200);

    // Now PDF packs must be delivered
    expect(messaging.deliveredPacks.length).toBeGreaterThan(0);
    expect(messaging.deliveredPacks[0]?.chatId).toBe('987654');
  }, 15000);

  it('Stage 1 Defer: save_portfolio confirms save without compiling PDFs', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    const reqSave = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: WEBHOOK_HEADERS,
      body: JSON.stringify({
        callback_query: {
          id: 'cb_save_1',
          data: 'save_portfolio:stu_bbbbbbbbbbbb:maths:8',
          message: {
            chat: { id: 987654 },
            message_id: 401,
          },
        },
      }),
    });

    const resSave = await worker.fetch(reqSave, ENV, {} as any);
    expect(resSave.status).toBe(200);

    const confirmMsg = messaging.sentMessages[messaging.sentMessages.length - 1];
    expect(confirmMsg?.text).toContain("Saved to Student B's Portfolio!");
    expect(messaging.deliveredPacks).toHaveLength(0);
  });

  it('Language Switcher: switches language to Arabic and English via commands and callbacks', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    // 1. Send /ar command to switch to Arabic
    const reqAr = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: WEBHOOK_HEADERS,
      body: JSON.stringify({
        message: {
          chat: { id: 778899 },
          text: '/ar',
        },
      }),
    });

    const resAr = await worker.fetch(reqAr, ENV, {} as any);
    expect(resAr.status).toBe(200);
    const bodyAr = await resAr.json() as any;
    expect(bodyAr.action).toBe('language_switched');
    expect(bodyAr.lang).toBe('ar');

    const lastMsgAr = messaging.sentMessages[messaging.sentMessages.length - 1];
    expect(lastMsgAr?.text).toContain('العربية 🇪🇬');

    // 2. Callback query to switch to English
    const reqEnCb = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: WEBHOOK_HEADERS,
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

    const resEnCb = await worker.fetch(reqEnCb, ENV, {} as any);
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
    const res = await worker.fetch(req, ENV, {} as any);
    expect(res.status).toBe(401);
  });

  it('rejects a POST with a wrong secret header with 401', async () => {
    const req = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': 'wrong' },
      body: JSON.stringify(update),
    });
    const res = await worker.fetch(req, ENV, {} as any);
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

describe('AGY acknowledgement authentication (fail closed)', () => {
  const ackRequest = (headers: Record<string, string>) => new Request('https://worker/api/telegram/acknowledge', {
    method: 'POST',
    headers,
    body: JSON.stringify({ chatId: '987654', taskNumber: 'TASK-X', action: 'Completed', summary: 'x' }),
  });

  it('rejects an acknowledgement with no X-AGY-Ack-Secret header with 401 and sends nothing', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;
    const before = messaging.sentMessages.length;
    const res = await worker.fetch(ackRequest(WEBHOOK_HEADERS), ENV, {} as any);
    expect(res.status).toBe(401);
    expect(messaging.sentMessages.length).toBe(before);
  });

  it('rejects a wrong secret with 401', async () => {
    const res = await worker.fetch(ackRequest({ ...WEBHOOK_HEADERS, 'X-AGY-Ack-Secret': 'wrong' }), ENV, {} as any);
    expect(res.status).toBe(401);
  });

  it('stays closed when AGY_ACK_SECRET is not configured, even with a header', async () => {
    const res = await worker.fetch(ackRequest({ ...WEBHOOK_HEADERS, 'X-AGY-Ack-Secret': 'anything' }), { ...ENV, AGY_ACK_SECRET: undefined } as any, {} as any);
    expect(res.status).toBe(401);
  });
});

describe('QStash job delivery authentication (fail closed)', () => {
  const body = JSON.stringify({ jobName: 'intake-expire', payload: { token: 'none0000000000000000000', chatId: '1' } });

  it('rejects a job with no Upstash-Signature header with 401', async () => {
    const req = new Request(JOB_URL, { method: 'POST', headers: WEBHOOK_HEADERS, body });
    expect((await worker.fetch(req, ENV, {} as any)).status).toBe(401);
  });

  it('rejects a job signed with the wrong key with 401', async () => {
    const req = signedJobRequest(body, qstashSignature(JOB_URL, body, 'wrong-key'));
    expect((await worker.fetch(req, ENV, {} as any)).status).toBe(401);
  });

  it('rejects every job when no signing key is configured, even with a signature', async () => {
    const req = signedJobRequest(body);
    expect((await worker.fetch(req, { TELEGRAM_SECRET_TOKEN: TEST_TELEGRAM_SECRET }, {} as any)).status).toBe(401);
  });
});


describe('progress callbacks refuse a child that is not on the account', () => {
  it('view_progress with an unknown child ID shows no card and says the child is unknown', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;
    const before = messaging.sentMessages.length;
    const req = new Request('https://worker/webhook/telegram', {
      method: 'POST',
      headers: WEBHOOK_HEADERS,
      body: JSON.stringify({
        callback_query: { id: 'cb_unknown', data: 'view_progress:stu_zzzzzzzzzzzz', message: { chat: { id: 987654 }, message_id: 900 } },
      }),
    });
    const res = await worker.fetch(req, ENV, {} as any);
    expect(res.status).toBe(200);
    const sent = messaging.sentMessages.slice(before);
    expect(sent.some((m) => m.text.includes('Unknown child'))).toBe(true);
    expect(sent.some((m) => m.text.includes('Diagnostic Card') || m.text.includes("Academic Mastery Snapshot"))).toBe(false);
  });
});
