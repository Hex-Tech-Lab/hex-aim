import * as Sentry from '@sentry/cloudflare';

/** Worker env keys read for error reporting. SENTRY_DSN is a Worker secret, never committed. */
export interface SentryEnv {
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT?: string;
  /** Cloudflare version metadata binding (wrangler.jsonc "version_metadata"); its id tags each event's release. */
  CF_VERSION_METADATA?: { id?: string };
}

let warnedMissingDsn = false;

const REDACTED = '[redacted]';
const LOG_TAG = /^\s*\[([A-Za-z0-9_.-]{1,40})\]/;
/**
 * Log tags the code itself writes. Only these survive scrubbing: a leading bracketed word could be a
 * child's name (an error message such as "[Lara] ..."), so any other tag is redacted with the rest.
 */
export const KNOWN_LOG_TAGS: ReadonlySet<string> = new Set([
  'Worker', 'Sentry', 'KeepAlive', 'UnreadableChildError', 'processAssessment', 'processBatchAssessmentJob',
  'handleCallbackQuery', 'purgeAndResetSession', 'getChatLanguage', 'setChatLanguage', 'VoiceHandler',
  'TelegramMessagingAdapter', 'WhatsAppMessagingAdapter', 'OpenRouterVisionAdapter', 'GeminiVisionAdapter',
  'DirectExecutionQueueAdapter', 'WarmBrowserPool', 'PdfPackCompiler', 'CanonicalTemplateGenerator',
  'MessagingFactory', 'VisionFactory', 'StorageFactory', 'QueueFactory', 'AudioFactory', 'PilotBatchIngestor',
]);
const BOT_TOKEN_IN_PATH = /\/bot[^/?#\s]+/g;

/**
 * Console arguments and error messages can carry children's names, family messages and model
 * output, so none of that text leaves the Worker. A console event keeps only the leading log tag,
 * such as "[Worker]"; the stack trace (code locations, no variables) shows which call fired.
 */
export function scrubLogText(text: unknown): string {
  if (typeof text !== 'string') return REDACTED;
  const tag = LOG_TAG.exec(text)?.[1];
  return tag && KNOWN_LOG_TAGS.has(tag) ? `[${tag}] ${REDACTED}` : REDACTED;
}

/** Telegram API URLs carry the bot token in the path (/bot<token>/...); query strings may carry ids. */
export function scrubUrl(url: unknown): unknown {
  if (typeof url !== 'string') return url;
  return (url.split(/[?#]/)[0] ?? '').replace(BOT_TOKEN_IN_PATH, `/bot${REDACTED}`);
}

type AnyRecord = Record<string, unknown>;

function scrubUrlFields(data: AnyRecord | undefined): void {
  if (!data) return;
  for (const key of ['url', 'http.url', 'url.full', 'http.target', 'url.path', 'server.address']) {
    if (key in data) data[key] = scrubUrl(data[key]);
  }
  for (const key of ['http.query', 'url.query']) delete data[key];
}

export function scrubBreadcrumb(crumb: Sentry.Breadcrumb): Sentry.Breadcrumb | null {
  if (crumb.category === 'console') {
    return { ...crumb, message: scrubLogText(crumb.message), data: undefined };
  }
  const data = crumb.data ? { ...crumb.data } : undefined;
  scrubUrlFields(data);
  return { ...crumb, data, message: crumb.message === undefined ? undefined : String(scrubUrl(crumb.message)) };
}

type StreamedSpan = Parameters<NonNullable<Sentry.CloudflareOptions['beforeSendSpan']>>[0];

/**
 * Streamed spans (the SDK default, traceLifecycle 'stream') never pass through beforeSendTransaction,
 * so each span's URL attributes and name are scrubbed here instead.
 */
export function scrubStreamedSpan(span: StreamedSpan): StreamedSpan {
  scrubUrlFields(span.attributes as AnyRecord | undefined);
  span.name = String(scrubUrl(span.name));
  return span;
}

/** Applied to every error, message and transaction event before it is sent. */
export function scrubEvent<E extends Sentry.Event>(event: E): E {
  const consoleArgs = (event.extra as AnyRecord | undefined)?.arguments;
  if (event.extra) delete (event.extra as AnyRecord).arguments;
  if (event.logger === 'console') {
    const first = Array.isArray(consoleArgs) ? consoleArgs[0] : event.message;
    event.message = scrubLogText(first);
  } else if (event.message !== undefined) {
    event.message = scrubLogText(event.message);
  }
  if (event.logentry) event.logentry = { message: scrubLogText(event.logentry.message) };
  for (const ex of event.exception?.values ?? []) {
    if (ex.value !== undefined) ex.value = scrubLogText(ex.value);
    for (const frame of ex.stacktrace?.frames ?? []) delete frame.vars;
  }
  if (event.request) {
    event.request.url = scrubUrl(event.request.url) as string | undefined;
    delete event.request.query_string;
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.headers;
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map(scrubBreadcrumb).filter((b): b is Sentry.Breadcrumb => b !== null);
  }
  for (const span of event.spans ?? []) {
    scrubUrlFields(span.data as AnyRecord | undefined);
    if (span.description) span.description = String(scrubUrl(span.description));
  }
  const trace = event.contexts?.trace as AnyRecord | undefined;
  scrubUrlFields(trace?.data as AnyRecord | undefined);
  if (event.transaction) event.transaction = String(scrubUrl(event.transaction));
  return event;
}

/**
 * Console levels sent to Sentry. Every caught failure in the bot is logged with console.error
 * (or console.warn for degraded paths, such as a Redis read that falls back), so capturing these
 * levels reports caught failures without a Sentry call in each catch block.
 */
export const SENTRY_CONSOLE_LEVELS = ['warn', 'error'];

/**
 * Sentry options for aim-bot-worker. Uncaught errors in fetch are reported by withSentry;
 * caught failures are reported through the console capture above.
 * With no SENTRY_DSN set, reporting is off and the Worker keeps serving, but it says so once per
 * isolate in the Worker log, so a missing secret is visible rather than silent (ADR-sentry-wiring).
 */
export function sentryOptions(env: SentryEnv): Sentry.CloudflareOptions {
  const dsn = env.SENTRY_DSN?.trim() || undefined;
  if (!dsn && !warnedMissingDsn) {
    warnedMissingDsn = true;
    console.warn('[Sentry] SENTRY_DSN is not set: error reporting is off for aim-bot-worker.');
  }
  return {
    dsn,
    enabled: Boolean(dsn),
    environment: env.SENTRY_ENVIRONMENT?.trim() || 'production',
    release: env.CF_VERSION_METADATA?.id || undefined,
    // Family messages carry children's names and photos, and Telegram and QStash requests carry
    // tokens in headers: send no bodies, headers, cookies, query strings or user data.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
    },
    integrations: [Sentry.captureConsoleIntegration({ levels: SENTRY_CONSOLE_LEVELS })],
    // Message events get the call site's stack trace, since their text is reduced to the log tag.
    attachStacktrace: true,
    beforeSend: (event) => scrubEvent(event),
    beforeSendTransaction: (event) => scrubEvent(event),
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
    // Pinned to streamed spans, the SDK default, so beforeSendSpan below is the span scrubber that runs.
    traceLifecycle: 'stream',
    beforeSendSpan: scrubStreamedSpan,
    // Full tracing, as the ADR proposes: the bot's traffic is low, and a trace links each error to its request.
    // Health checks are public and carry nothing worth tracing, so they are not traced.
    tracesSampler: (ctx) => (/\/health\b/.test(ctx.name ?? '') ? 0 : 1.0),
  };
}
