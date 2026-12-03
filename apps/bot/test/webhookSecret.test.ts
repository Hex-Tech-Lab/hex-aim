import { describe, it, expect } from 'vitest';
import { isValidTelegramSecret } from '../src/webhookSecret.js';

describe('isValidTelegramSecret', () => {
  it('accepts the exact configured secret', () => {
    expect(isValidTelegramSecret('s3cret-value', 's3cret-value')).toBe(true);
  });
  it('rejects a missing header (no password sent)', () => {
    expect(isValidTelegramSecret(null, 's3cret-value')).toBe(false);
    expect(isValidTelegramSecret(undefined, 's3cret-value')).toBe(false);
    expect(isValidTelegramSecret('', 's3cret-value')).toBe(false);
  });
  it('rejects a wrong secret, including one that is a prefix or differs in length', () => {
    expect(isValidTelegramSecret('s3cret', 's3cret-value')).toBe(false);
    expect(isValidTelegramSecret('s3cret-valuX', 's3cret-value')).toBe(false);
  });
  it('fails closed when the server secret is not configured', () => {
    expect(isValidTelegramSecret('anything', undefined)).toBe(false);
    expect(isValidTelegramSecret('anything', '')).toBe(false);
  });
});
