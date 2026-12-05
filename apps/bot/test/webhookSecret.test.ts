import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import worker, { isTelegramWebhookAuthorised, TELEGRAM_SECRET_HEADER } from '../src/worker.js';
import { StorageFactory, QueueFactory, MessagingFactory, VisionFactory, MockMessagingAdapter } from '@hex-aim/adapters';

// Fixture secret, never a real token. Mirrors the Cloudflare TELEGRAM_SECRET_TOKEN binding.
const SECRET = 'webhook-test-secret';
const ENV = { TELEGRAM_SECRET_TOKEN: SECRET };
const UPDATE = { message: { chat: { id: 987654 }, text: '/start' } };

function webhookRequest(headers: Record<string, string> = {}): Request {
  return new Request('https://worker/webhook/telegram', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(UPDATE),
  });
}

describe('Telegram webhook secret gate (/webhook/telegram)', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    StorageFactory.reset();
    QueueFactory.reset();
    MessagingFactory.reset();
    VisionFactory.reset();
    VisionFactory.getVision('mock');
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  it('rejects a POST without the secret header with 401 Unauthorized and sends nothing', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    const res = await worker.fetch(webhookRequest(), ENV, {} as any);

    expect(res.status).toBe(401);
    expect(messaging.sentMessages).toHaveLength(0);
  });

  it('logs the rejection without any update content', async () => {
    await worker.fetch(webhookRequest(), ENV, {} as any);

    const logged = errorSpy.mock.calls.flat().map(String).join(' ');
    expect(logged).toContain('401 Unauthorized');
    expect(logged).not.toContain('/start');
    expect(logged).not.toContain('987654');
  });

  it('rejects a POST whose secret header is wrong with 401 Unauthorized', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    const res = await worker.fetch(webhookRequest({ [TELEGRAM_SECRET_HEADER]: 'wrong-secret' }), ENV, {} as any);

    expect(res.status).toBe(401);
    expect(messaging.sentMessages).toHaveLength(0);
  });

  it('accepts a POST that carries the correct secret header', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    const res = await worker.fetch(webhookRequest({ [TELEGRAM_SECRET_HEADER]: SECRET }), ENV, {} as any);

    expect(res.status).toBe(200);
    expect(messaging.sentMessages.some((m) => m.text.includes('Welcome to HEX-AIM'))).toBe(true);
  });

  it('fails closed when TELEGRAM_SECRET_TOKEN is unset, even if a header is sent', async () => {
    const messaging = MessagingFactory.getMessaging('mock') as MockMessagingAdapter;

    const res = await worker.fetch(webhookRequest({ [TELEGRAM_SECRET_HEADER]: SECRET }), {}, {} as any);

    expect(res.status).toBe(401);
    expect(messaging.sentMessages).toHaveLength(0);
    const logged = errorSpy.mock.calls.flat().map(String).join(' ');
    expect(logged).toContain('TELEGRAM_SECRET_TOKEN is not set');
  });

  it('rejects a secret that is only a prefix of the expected one', () => {
    const request = webhookRequest({ [TELEGRAM_SECRET_HEADER]: SECRET.slice(0, -1) });

    expect(isTelegramWebhookAuthorised(request, SECRET)).toBe(false);
    expect(isTelegramWebhookAuthorised(webhookRequest({ [TELEGRAM_SECRET_HEADER]: SECRET }), SECRET)).toBe(true);
    expect(isTelegramWebhookAuthorised(webhookRequest({ [TELEGRAM_SECRET_HEADER]: SECRET }), undefined)).toBe(false);
  });
});
