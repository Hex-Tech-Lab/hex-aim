import { describe, expect, it } from 'vitest';
import { scrubStreamedSpan } from '../src/sentry.js';

const TOKEN = '123456:FAKE-TOKEN-FOR-TEST';
const span = (attributes: Record<string, unknown>, name = `POST https://api.telegram.org/bot${TOKEN}/sendMessage`) =>
  ({ name, attributes } as any);

describe('scrubStreamedSpan token in url.path', () => {
  it('redacts the bot token from url.path, url.full and span name', () => {
    const out = scrubStreamedSpan(span({
      'url.path': `/bot${TOKEN}/sendMessage`,
      'url.full': `https://api.telegram.org/bot${TOKEN}/sendMessage?chat_id=1`,
      'url.query': 'chat_id=1',
    }));
    const text = JSON.stringify(out);
    expect(text).not.toContain(TOKEN);
    expect(out.attributes['url.path']).toBe('/bot[redacted]/sendMessage');
    expect(out.attributes['url.query']).toBeUndefined();
    expect(out.name).not.toContain(TOKEN);
  });
});
