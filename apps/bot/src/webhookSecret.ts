import { timingSafeEqual } from 'node:crypto';

/** Telegram sends this header on every webhook call when a secret_token was set with setWebhook. */
export const TELEGRAM_SECRET_HEADER = 'x-telegram-bot-api-secret-token';

/**
 * True only when the presented value equals the configured secret.
 * Fails closed: a missing secret or a missing value is rejected.
 * Constant-time comparison (crypto.timingSafeEqual) so the check does not leak the secret through timing.
 */
export function isValidSharedSecret(presented: string | null | undefined, expected: string | undefined): boolean {
  if (!expected || !presented) return false;
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Telegram webhook check: the presented X-Telegram-Bot-Api-Secret-Token must equal the setWebhook secret_token. */
export function isValidTelegramSecret(presented: string | null | undefined, expected: string | undefined): boolean {
  return isValidSharedSecret(presented, expected);
}
