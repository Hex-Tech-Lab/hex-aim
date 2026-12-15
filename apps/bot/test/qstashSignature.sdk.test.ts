import { describe, it, expect } from 'vitest';
import { verifyQStashRequest } from '../src/qstashSignature.js';

// No SDK mock in this file: the real @upstash/qstash Receiver runs. Test keys are placeholders.
const KEYS = {
  currentSigningKey: 'test-current-signing-key',
  nextSigningKey: 'test-next-signing-key',
  destinationUrl: 'https://test.invalid/api/jobs/process-assessment',
};
const BODY = JSON.stringify({ payload: { source: 'test' } });

describe('verifyQStashRequest with the real SDK Receiver', () => {
  it('rejects a forged signature that is not a JWT with 401 Unauthorized', async () => {
    const verdict = await verifyQStashRequest({ body: BODY, signature: 'not-a-jwt', ...KEYS });
    expect(verdict).toEqual({ ok: false, status: 401, reason: 'invalid_signature', error: '401 Unauthorized' });
  });

  it('rejects a malformed JWT with a JWT-shaped header and an altered body with 401 Unauthorized', async () => {
    const verdict = await verifyQStashRequest({
      body: JSON.stringify({ payload: { source: 'tampered' } }),
      signature: 'eyJhbGciOiJIUzI1NiJ9.e30.forged',
      ...KEYS,
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.ok === false && verdict.status).toBe(401);
  });
});
