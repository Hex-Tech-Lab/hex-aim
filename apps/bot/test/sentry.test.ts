import { describe, it, expect, vi, afterEach } from 'vitest';
import * as Sentry from '@sentry/cloudflare';
import { sentryOptions, SENTRY_CONSOLE_LEVELS, scrubUrl, scrubLogText } from '../src/sentry.js';

// A DSN in the documented example shape; no event leaves the test, the transport below keeps them.
const TEST_DSN = 'https://public@o0.ingest.sentry.io/0';

function captureTransport(sent: string[]) {
  return () => Sentry.createTransport({ recordDroppedEvent: () => undefined }, async (req) => {
    sent.push(typeof req.body === 'string' ? req.body : new TextDecoder().decode(req.body));
    return { statusCode: 200 };
  });
}

function fakeCtx() {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException: () => undefined, props: {} } as any,
    settle: () => Promise.allSettled(pending),
  };
}

// One wrapped handler for the whole file, as in production, where the Worker module is wrapped once.
const sent: string[] = [];
let behaviour: (req: Request) => Promise<Response> = async () => new Response('ok');
const wrapped = Sentry.withSentry(
  (env: { SENTRY_DSN?: string }) => ({ ...sentryOptions(env), transport: captureTransport(sent) }),
  { fetch: (req: Request) => behaviour(req) } satisfies ExportedHandler<{ SENTRY_DSN?: string }>,
);

async function runWrapped(fetch: (req: Request) => Promise<Response>) {
  sent.length = 0;
  behaviour = fetch;
  const { ctx, settle } = fakeCtx();
  let thrown: unknown;
  try {
    await wrapped.fetch!(new Request('https://aim.example/api/test') as any, { SENTRY_DSN: TEST_DSN }, ctx);
  } catch (err) {
    thrown = err;
  }
  await settle();
  await Sentry.flush(2000);
  return thrown;
}

describe('Sentry reporting for aim-bot-worker', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is off when no DSN is set, so the Worker runs as before', () => {
    expect(sentryOptions({}).enabled).toBe(false);
    expect(sentryOptions({ SENTRY_DSN: '   ' }).dsn).toBeUndefined();
    expect(sentryOptions({ SENTRY_DSN: TEST_DSN }).enabled).toBe(true);
  });

  it('says once that reporting is off when the DSN is missing', async () => {
    vi.resetModules();
    const fresh = await import('../src/sentry');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fresh.sentryOptions({});
    fresh.sentryOptions({});
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('SENTRY_DSN is not set');
    warn.mockClear();
    fresh.sentryOptions({ SENTRY_DSN: TEST_DSN });
    expect(warn).not.toHaveBeenCalled();
  });

  it('tags each event with the deployed version and traces every request but health checks', () => {
    const opts = sentryOptions({ SENTRY_DSN: TEST_DSN, CF_VERSION_METADATA: { id: 'v-123' } });
    expect(opts.release).toBe('v-123');
    expect(opts.tracesSampler!({ name: 'POST /jobs/process-assessment' } as any)).toBe(1);
    expect(sentryOptions({ SENTRY_DSN: TEST_DSN }).release).toBeUndefined();
  });

  it('sends no request bodies, headers, cookies, query strings or user data', () => {
    const dc = sentryOptions({ SENTRY_DSN: TEST_DSN }).dataCollection!;
    expect(dc.httpBodies).toEqual([]);
    expect(dc.httpHeaders).toBe(false);
    expect(dc.cookies).toBe(false);
    expect(dc.urlQueryParams).toBe(false);
    expect(dc.userInfo).toBe(false);
    expect(dc.stackFrameVariables).toBe(false);
  });

  it('captures console errors and warnings, where every caught failure is logged', () => {
    expect(SENTRY_CONSOLE_LEVELS).toEqual(expect.arrayContaining(['error', 'warn']));
  });

  it('reports an uncaught error thrown by the handler', async () => {
    const thrown = await runWrapped(async () => { throw new Error('uncaught boom'); });
    expect(String(thrown)).toContain('uncaught boom');
    const body = sent.join('\n');
    expect(body).toContain('"type":"Error"');
    expect(body).not.toContain('uncaught boom');
  });

  it('reports a caught failure that the handler logs and turns into a 500', async () => {
    // console.error is left real: the SDK reports through its own wrapper around it.
    await runWrapped(async () => {
      try {
        throw new Error('caught redis failure');
      } catch (err) {
        console.error('[Worker] QStash assessment processing error:', err);
        return new Response('error', { status: 500 });
      }
    });
    const body = sent.join('\n');
    expect(body).toContain('"type":"Error"');
    expect(body).toContain('[Worker] [redacted]');
    expect(body).not.toContain('caught redis failure');
    expect(body).not.toContain('QStash assessment processing error');
  });

  it('never sends a child name or message text from a logged argument', async () => {
    const childText = 'Lara Bakri wrote: my homework is attached';
    await runWrapped(async () => {
      console.error('[Worker] Batch processing error:', childText);
      console.warn(`[Worker] Photo from ${'Maya Bakri'} could not be read`);
      console.error(new Error(`Vision failed for Maya Bakri: ${childText}`));
      console.error('free text naming Lara Bakri');
      return new Response('ok');
    });
    const body = sent.join('\n');
    expect(sent.length).toBeGreaterThanOrEqual(3);
    expect(body).not.toMatch(/Lara|Maya|Bakri|homework/);
    expect(body).toContain('[Worker] [redacted]');
  });

  it('keeps only the code\'s own log tags, so a bracketed child name is redacted too', () => {
    expect(scrubLogText('[Worker] Batch failed for Maya')).toBe('[Worker] [redacted]');
    expect(scrubLogText('[Lara] could not be read')).toBe('[redacted]');
    expect(scrubLogText(' [Maya_B] page 2')).toBe('[redacted]');
  });

  it('scrubs the bot token and query from streamed spans, which beforeSendTransaction never sees', () => {
    const options = sentryOptions({ SENTRY_DSN: TEST_DSN });
    expect(options.traceLifecycle).toBe('stream');
    const span = options.beforeSendSpan!({
      trace_id: '1'.repeat(32),
      span_id: '2'.repeat(16),
      name: 'POST https://api.telegram.org/bot123456:AAH-secret_X/sendMessage',
      start_timestamp: 1,
      end_timestamp: 2,
      status: 'ok',
      is_segment: false,
      attributes: {
        'url.full': 'https://api.telegram.org/bot123456:AAH-secret_X/sendMessage?chat_id=42',
        'url.query': 'chat_id=42',
      },
    });
    expect(String(span.attributes['url.full'])).not.toContain('AAH-secret');
    expect(String(span.attributes['url.full'])).toContain('/sendMessage');
    expect(span.attributes['url.query']).toBeUndefined();
    expect(span.name).not.toContain('AAH-secret');
  });

  it('does not trace public health checks', () => {
    const sampler = sentryOptions({ SENTRY_DSN: TEST_DSN }).tracesSampler!;
    expect(sampler({ name: 'GET /health' } as any)).toBe(0);
    expect(sampler({ name: 'POST /webhook/telegram' } as any)).toBe(1);
  });

  it('keeps the bot token and query strings out of URLs', () => {
    expect(scrubUrl('https://api.telegram.org/bot123456:AAH-secret_X/sendMessage?chat_id=42'))
      .toBe('https://api.telegram.org/bot[redacted]/sendMessage');
    expect(scrubUrl('https://api.telegram.org/file/bot123:abc/photos/p.jpg'))
      .toBe('https://api.telegram.org/file/bot[redacted]/photos/p.jpg');
  });
});
