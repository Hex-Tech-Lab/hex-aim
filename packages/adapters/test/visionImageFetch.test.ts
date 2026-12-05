import { describe, it, expect, vi, afterEach } from 'vitest';
import { OpenRouterVisionAdapter } from '../src/vision/OpenRouterVisionAdapter.js';
import { GeminiVisionAdapter } from '../src/vision/GeminiVisionAdapter.js';

/**
 * A Telegram file URL carries the bot token in its path. When the image cannot be fetched, the adapter must stop:
 * it must not send the URL to the model, as an image or as text, and must not fail silently.
 */
const FAKE_TOKEN = '123456:TEST-ONLY-NOT-A-REAL-TOKEN';
const TOKEN_URL = `https://api.telegram.org/file/bot${FAKE_TOKEN}/photos/file_1.jpg`;
const CONTEXT = { studentId: 'stu_aaaaaaaaaaaa', subjectId: 'maths', yearGroup: 'Y4' };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('vision adapters never send a token-bearing image URL', () => {
  it('OpenRouter: an HTTP 404 from the image host stops the call with the status and no URL', async () => {
    const fetchMock = vi.fn(async (input: unknown) => {
      if (String(input) === TOKEN_URL) return new Response('nope', { status: 404, statusText: 'Not Found' });
      throw new Error('the model endpoint must not be called');
    });
    vi.stubGlobal('fetch', fetchMock);
    const adapter = new OpenRouterVisionAdapter({ apiKey: 'test-key' });

    const err = await adapter.extractAssessment([TOKEN_URL], CONTEXT as any).catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('HTTP 404 Not Found');
    expect(err.message).not.toContain(FAKE_TOKEN);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('OpenRouter: a network failure stops the call and does not fall back to the URL', async () => {
    const fetchMock = vi.fn(async (input: unknown) => {
      if (String(input) === TOKEN_URL) throw Object.assign(new Error('socket hang up'), { name: 'TypeError' });
      throw new Error('the model endpoint must not be called');
    });
    vi.stubGlobal('fetch', fetchMock);
    const adapter = new OpenRouterVisionAdapter({ apiKey: 'test-key' });

    const err = await adapter.extractAssessment([TOKEN_URL], CONTEXT as any).catch((e: unknown) => e as Error);
    expect(err.message).toContain('Image fetch failed before a response (TypeError)');
    expect(err.message).not.toContain(FAKE_TOKEN);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('Gemini: an HTTP 403 from the image host stops the call and the URL is never sent as text', async () => {
    const fetchMock = vi.fn(async (input: unknown) => {
      if (String(input) === TOKEN_URL) return new Response('denied', { status: 403, statusText: 'Forbidden' });
      throw new Error('the model endpoint must not be called');
    });
    vi.stubGlobal('fetch', fetchMock);
    const adapter = new GeminiVisionAdapter({ apiKey: 'test-key' } as any);

    const err = await adapter.extractAssessment([TOKEN_URL], CONTEXT as any).catch((e: unknown) => e as Error);
    expect(err.message).toContain('HTTP 403 Forbidden');
    expect(err.message).not.toContain(FAKE_TOKEN);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
