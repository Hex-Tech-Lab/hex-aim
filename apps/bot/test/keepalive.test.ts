import { afterEach, describe, expect, it, vi } from 'vitest';
import { alertChatId, isSafeName, keepAliveTargets, pingRedis, runKeepAlive, KEEPALIVE_KEY, KEEPALIVE_TTL_SECONDS } from '../src/keepalive.js';
import worker from '../src/worker.js';

const BOT = { UPSTASH_REDIS_REST_URL: 'https://bot-db.example.io', UPSTASH_REDIS_REST_TOKEN: 'bot-token-secret' };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

type Call = { url: string; init: RequestInit };
function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    return handler(url, init ?? {});
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

afterEach(() => vi.restoreAllMocks());

describe('keepAliveTargets', () => {
  it('uses the bot database, falling back to the Vercel KV aliases', () => {
    expect(keepAliveTargets(BOT).targets).toEqual([{ name: 'bot', url: BOT.UPSTASH_REDIS_REST_URL, token: BOT.UPSTASH_REDIS_REST_TOKEN }]);
    const viaKv = keepAliveTargets({ KV_REST_API_URL: 'https://kv.example.io', KV_REST_API_TOKEN: 't' });
    expect(viaKv.targets[0]).toMatchObject({ name: 'bot', url: 'https://kv.example.io' });
    expect(viaKv.problems).toEqual([]);
  });

  it('adds extra databases, skips duplicates and reports bad entries without echoing secrets', () => {
    const { targets, problems } = keepAliveTargets({
      ...BOT,
      KEEPALIVE_REDIS_TARGETS: JSON.stringify([
        { name: 'expan', url: 'https://expan.example.io', token: 'x' },
        { name: 'dupe', url: BOT.UPSTASH_REDIS_REST_URL, token: 'y' },
        { name: 'broken', url: 'https://broken.example.io' },
      ]),
    });
    expect(targets.map((t) => t.name)).toEqual(['bot', 'expan']);
    expect(problems).toEqual(['broken in KEEPALIVE_REDIS_TARGETS has no url or token']);
  });

  it('reports a missing bot database and an unreadable target list', () => {
    const { targets, problems } = keepAliveTargets({ KEEPALIVE_REDIS_TARGETS: '{not json' });
    expect(targets).toEqual([]);
    expect(problems).toEqual(["the bot's own Redis URL or token is not set", 'KEEPALIVE_REDIS_TARGETS is not a JSON array']);
  });
});

describe('pingRedis', () => {
  it('writes the keep-alive key with a 30-day expiry and the prefix', async () => {
    const { fn, calls } = fakeFetch(() => json({ result: 'OK' }));
    const r = await pingRedis({ name: 'bot', url: 'https://bot-db.example.io/', token: 'tok' }, 'aim:', { fetch: fn, now: () => Date.UTC(2026, 11, 15) });
    expect(r).toEqual({ name: 'bot', ok: true, detail: 'OK' });
    expect(calls[0].url).toBe('https://bot-db.example.io');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(String(calls[0].init.body))).toEqual(['SET', `aim:${KEEPALIVE_KEY}`, '2026-12-15T00:00:00.000Z', 'EX', String(KEEPALIVE_TTL_SECONDS)]);
  });

  it('turns HTTP errors, Redis errors and network failures into plain details', async () => {
    const t = { name: 'bot', url: 'https://x', token: 't' };
    expect(await pingRedis(t, '', { fetch: fakeFetch(() => json({}, 401)).fn })).toMatchObject({ ok: false, detail: 'HTTP 401' });
    expect(await pingRedis(t, '', { fetch: fakeFetch(() => json({ error: 'WRONGPASS secret detail' })).fn })).toMatchObject({ ok: false, detail: 'Redis error' });
    expect(await pingRedis(t, '', { fetch: fakeFetch(() => { throw new TypeError('fetch failed'); }).fn })).toMatchObject({ ok: false, detail: 'could not connect' });
  });
});

describe('runKeepAlive', () => {
  it('sends no alert when every database answers', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { fn, calls } = fakeFetch(() => json({ result: 'OK' }));
    const report = await runKeepAlive({ ...BOT, TELEGRAM_BOT_TOKEN: 'bt', AGY_ACK_CHAT_ID: '111' }, { fetch: fn });
    expect(report.alerted).toBe(false);
    expect(calls.some((c) => c.url.includes('api.telegram.org'))).toBe(false);
  });

  it('alerts the ops chat on a failure, naming the database but never its URL or token', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { fn, calls } = fakeFetch((url) => {
      if (url.includes('api.telegram.org')) return json({ ok: true });
      if (url.includes('bot-db')) return json({}, 404);
      return json({ result: 'OK' });
    });
    const report = await runKeepAlive(
      { ...BOT, KEEPALIVE_REDIS_TARGETS: JSON.stringify([{ name: 'expan', url: 'https://expan.example.io', token: 'x' }]), TELEGRAM_BOT_TOKEN: 'bt', OPS_ALERT_CHAT_ID: '999', AGY_ACK_CHAT_ID: '111' },
      { fetch: fn },
    );
    expect(report.results.map((r) => [r.name, r.ok])).toEqual([['bot', false], ['expan', true]]);
    expect(report.alerted).toBe(true);
    const tg = calls.find((c) => c.url.includes('api.telegram.org'))!;
    const sent = JSON.parse(String(tg.init.body));
    expect(sent.chat_id).toBe('999');
    expect(sent.text).toContain('bot: HTTP 404');
    const everything = sent.text + errors.mock.calls.flat().join(' ');
    expect(everything).not.toContain('bot-token-secret');
    expect(everything).not.toContain('bot-db.example.io');
  });

  it('alerts when the bot database is not configured, using the first ack chat', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { fn, calls } = fakeFetch(() => json({ ok: true }));
    const report = await runKeepAlive({ TELEGRAM_BOT_TOKEN: 'bt', AGY_ACK_CHAT_ID: ' 111 , 222' }, { fetch: fn });
    expect(report.alerted).toBe(true);
    expect(JSON.parse(String(calls[0].init.body)).chat_id).toBe('111');
    expect(alertChatId({})).toBeUndefined();
  });
});

describe('worker.scheduled', () => {
  it('runs the keep-alive from the cron trigger', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { fn, calls } = fakeFetch(() => json({ result: 'OK' }));
    vi.stubGlobal('fetch', fn);
    try {
      // The export is wrapped by Sentry, which needs a context with waitUntil.
      const pending: Promise<unknown>[] = [];
      const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException: () => undefined, props: {} };
      await worker.scheduled!({ cron: '17 5 * * *', scheduledTime: Date.now(), noRetry: () => undefined } as ScheduledController, { ...BOT } as never, ctx as unknown as ExecutionContext);
      await Promise.allSettled(pending);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls.map((c) => c.url)).toEqual(['https://bot-db.example.io']);
  });
});

describe('keep-alive safety', () => {
  it('pairs the URL and token from one source, and skips a URL that is not https', () => {
    const mixed = keepAliveTargets({ UPSTASH_REDIS_REST_URL: 'https://a.example.io', KV_REST_API_URL: 'https://b.example.io', KV_REST_API_TOKEN: 'kv' });
    expect(mixed.targets).toEqual([{ name: 'bot', url: 'https://b.example.io', token: 'kv' }]);

    const plain = keepAliveTargets({ UPSTASH_REDIS_REST_URL: 'http://a.example.io', UPSTASH_REDIS_REST_TOKEN: 't' });
    expect(plain.targets).toEqual([]);
    expect(plain.problems[0]).toContain('not https');
  });

  it('never shows a target name that could hold a URL or token', () => {
    const { targets } = keepAliveTargets({
      KEEPALIVE_REDIS_TARGETS: JSON.stringify([{ name: 'https://x.example.io?token=abc', url: 'https://x.example.io', token: 't' }]),
    });
    expect(targets[0]?.name).toBe('target 1');
  });

  it('never shows a target name that holds a configured token or a piece of one', () => {
    const token = 'AbCdEfGh1234567890IjKlMnOpQrStUv';
    const { targets } = keepAliveTargets({
      ...BOT,
      KEEPALIVE_REDIS_TARGETS: JSON.stringify([
        { name: token, url: 'https://a.example.io', token },
        { name: 'db 1234567890Ij', url: 'https://b.example.io', token: 'other-secret-value' },
        { name: 'my bot-token-secret', url: 'https://c.example.io', token: 'third-secret-value' },
        { name: 'expan press', url: 'https://d.example.io', token: 'fourth-secret-value' },
      ]),
    });
    expect(targets.map((t) => t.name)).toEqual(['bot', 'target 1', 'target 2', 'target 3', 'expan press']);
    expect(isSafeName('ExpanPress prod', [token])).toBe(true);
    const tg = keepAliveTargets({
      ...BOT,
      TELEGRAM_BOT_TOKEN: '123456:TelegramSecretPart',
      KEEPALIVE_REDIS_TARGETS: JSON.stringify([{ name: 'db TelegramSecret', url: 'https://e.example.io', token: 'fifth-secret-value' }]),
    });
    expect(tg.targets[1]?.name).toBe('target 1');
  });

  it('throws when Telegram answers HTTP 200 with ok false, so the alert counts as not delivered', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { fn } = fakeFetch((url) =>
      url.includes('api.telegram.org')
        ? json({ ok: false, description: 'Forbidden' })
        : json({}, 503),
    );
    await expect(runKeepAlive({ ...BOT, TELEGRAM_BOT_TOKEN: 'bt', OPS_ALERT_CHAT_ID: '999' }, { fetch: fn })).rejects.toThrow('alert could not be sent');
  });

  it('throws when the alert cannot be sent, so the failed run is reported to Sentry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(runKeepAlive({ UPSTASH_REDIS_REST_URL: 'https://a.example.io', UPSTASH_REDIS_REST_TOKEN: 't' }, {
      fetch: (async () => new Response('down', { status: 503 })) as typeof fetch,
    })).rejects.toThrow('alert could not be sent');
  });
});
