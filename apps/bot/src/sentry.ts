import * as Sentry from '@sentry/cloudflare';

/** Worker env keys read for error reporting. SENTRY_DSN is a Worker secret, never committed. */
export interface SentryEnv {
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT?: string;
  /** Cloudflare version metadata binding (wrangler.jsonc "version_metadata"); its id tags each event's release. */
  CF_VERSION_METADATA?: { id?: string };
}

let warnedMissingDsn = false;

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
    // Full tracing, as the ADR proposes: the bot's traffic is low, and a trace links each error to its request.
    tracesSampleRate: 1.0,
  };
}
