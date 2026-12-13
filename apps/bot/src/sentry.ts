import * as Sentry from '@sentry/cloudflare';

/** Worker env keys read for error reporting. SENTRY_DSN is a Worker secret, never committed. */
export interface SentryEnv {
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT?: string;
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
 * With no SENTRY_DSN set, reporting is off and the Worker behaves exactly as before.
 */
export function sentryOptions(env: SentryEnv): Sentry.CloudflareOptions {
  const dsn = env.SENTRY_DSN?.trim() || undefined;
  return {
    dsn,
    enabled: Boolean(dsn),
    environment: env.SENTRY_ENVIRONMENT?.trim() || 'production',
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
    tracesSampleRate: 0,
  };
}
