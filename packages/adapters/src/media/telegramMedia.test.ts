import { describe, expect, it, beforeEach } from 'vitest';
import { configureTelegramMedia, isMediaRef, redactMediaUrl, resolveMediaRef, toStoredMediaRef } from './telegramMedia.js';

const TOKEN = '111111:TEST-TOKEN-NOT-REAL';

describe('toStoredMediaRef', () => {
  it('removes the bot token from a Telegram file URL', () => {
    const url = `https://api.telegram.org/file/bot${TOKEN}/photos/file_3.jpg`;
    const ref = toStoredMediaRef(url);
    expect(ref).toBe('tg-path://photos/file_3.jpg');
    expect(ref).not.toContain(TOKEN);
  });

  it('leaves non-Telegram URLs unchanged', () => {
    expect(toStoredMediaRef('https://example.test/a.jpg')).toBe('https://example.test/a.jpg');
  });
});

describe('redactMediaUrl', () => {
  it('replaces the token in any URL with a placeholder', () => {
    const out = redactMediaUrl(`https://api.telegram.org/file/bot${TOKEN}/photos/x.jpg`);
    expect(out).not.toContain(TOKEN);
    expect(out).toContain('<redacted>');
  });
});

describe('resolveMediaRef', () => {
  beforeEach(() => configureTelegramMedia(TOKEN));

  it('builds a fetchable URL for a stored path, using the token in memory', async () => {
    const url = await resolveMediaRef('tg-path://photos/file_3.jpg');
    expect(url).toBe(`https://api.telegram.org/file/bot${TOKEN}/photos/file_3.jpg`);
  });

  it('looks up the path for a file id that was not resolved at intake', async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ ok: true, result: { file_path: 'photos/file_9.jpg' } }), { status: 200 })) as typeof fetch;
    const url = await resolveMediaRef('tg-file://AgACAg-abc', fakeFetch);
    expect(url).toBe(`https://api.telegram.org/file/bot${TOKEN}/photos/file_9.jpg`);
  });

  it('passes non-Telegram references through unchanged', async () => {
    expect(await resolveMediaRef('https://example.test/a.jpg')).toBe('https://example.test/a.jpg');
  });

  it('fails clearly when no token is configured', async () => {
    configureTelegramMedia(undefined);
    await expect(resolveMediaRef('tg-path://photos/x.jpg')).rejects.toThrow(/configureTelegramMedia/);
  });
});

describe('isMediaRef', () => {
  it('recognises both reference schemes only', () => {
    expect(isMediaRef('tg-path://a')).toBe(true);
    expect(isMediaRef('tg-file://b')).toBe(true);
    expect(isMediaRef('https://a')).toBe(false);
  });
});
