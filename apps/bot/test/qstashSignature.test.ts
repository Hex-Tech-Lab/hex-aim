import { describe, it, expect, beforeEach, vi } from 'vitest';

// Mock the SDK Receiver so no signature is verified over the network or with real keys.
// The real-SDK path is covered in qstashSignature.sdk.test.ts.
const { verifyMock } = vi.hoisted(() => ({ verifyMock: vi.fn() }));
vi.mock('@upstash/qstash', () => ({
  Receiver: class {
    verify = verifyMock;
    constructor(_config: unknown) {}
  },
}));

// Stub the job itself so a valid request does not run the real assessment pipeline.
const { processJobMock } = vi.hoisted(() => ({ processJobMock: vi.fn(async () => ({ stubbed: true })) }));
vi.mock('../src/jobs/processAssessment.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/jobs/processAssessment.js')>()),
  processAssessmentJob: processJobMock,
}));

import worker from '../src/worker.js';
import { verifyQStashRequest } from '../src/qstashSignature.js';
import { SettingsManager } from '@hex-aim/core';
import { StorageFactory } from '@hex-aim/adapters';

// The verifier fails closed without a destination URL (AIM_WORKER_URL has no default). Set it for this suite.
SettingsManager.getInstance().set('AIM_WORKER_URL', 'https://test.invalid/api/jobs/process-assessment');

// Placeholder test values only, never real signing keys.
const TEST_ENV = {
  QSTASH_CURRENT_SIGNING_KEY: 'test-current-signing-key',
  QSTASH_NEXT_SIGNING_KEY: 'test-next-signing-key',
} as any;
const DEST = 'https://test.invalid/api/jobs/process-assessment';
const KEYS = {
  currentSigningKey: 'test-current-signing-key',
  nextSigningKey: 'test-next-signing-key',
  destinationUrl: DEST,
};
const BODY = JSON.stringify({ payload: { source: 'test' } });

describe('verifyQStashRequest', () => {
  beforeEach(() => {
    verifyMock.mockReset();
  });

  it('passes when the SDK verifies body, signature and destination URL', async () => {
    verifyMock.mockResolvedValue(true);
    const verdict = await verifyQStashRequest({ body: BODY, signature: 'good.jwt', ...KEYS });
    expect(verdict).toEqual({ ok: true });
    expect(verifyMock).toHaveBeenCalledWith({ body: BODY, signature: 'good.jwt', url: DEST });
  });

  it('returns 401 Unauthorized when the SDK rejects the signature', async () => {
    verifyMock.mockRejectedValue(new Error('invalid signature'));
    const verdict = await verifyQStashRequest({ body: BODY, signature: 'bad.jwt', ...KEYS });
    expect(verdict).toEqual({ ok: false, status: 401, reason: 'invalid_signature', error: '401 Unauthorized' });
  });

  it('returns 401 without calling verify when the Upstash-Signature header is missing', async () => {
    const verdict = await verifyQStashRequest({ body: BODY, signature: null, ...KEYS });
    expect(verdict).toEqual({ ok: false, status: 401, reason: 'missing_signature', error: '401 Unauthorized' });
    expect(verifyMock).not.toHaveBeenCalled();
  });

  it('returns 500 and never verifies when a signing key is not configured (fail closed)', async () => {
    const verdict = await verifyQStashRequest({
      body: BODY,
      signature: 'good.jwt',
      ...KEYS,
      currentSigningKey: undefined,
    });
    expect(verdict).toEqual({
      ok: false,
      status: 500,
      reason: 'signing_keys_missing',
      error: '500 Internal Server Error',
    });
    expect(verifyMock).not.toHaveBeenCalled();
  });

  it('returns 500 and never verifies when the destination URL is not configured (fail closed)', async () => {
    const verdict = await verifyQStashRequest({ body: BODY, signature: 'good.jwt', ...KEYS, destinationUrl: undefined });
    expect(verdict).toEqual({
      ok: false,
      status: 500,
      reason: 'destination_url_missing',
      error: '500 Internal Server Error',
    });
    expect(verifyMock).not.toHaveBeenCalled();
  });
});

describe('POST /jobs/process-assessment signature gate', () => {
  const url = 'https://worker/jobs/process-assessment';

  beforeEach(() => {
    verifyMock.mockReset();
    processJobMock.mockClear();
    // The replay guard trusts only an in-memory store asked for by name; the silent fallback answers 503.
    StorageFactory.reset();
    StorageFactory.getStorage('memory');
  });

  it('valid signature passes, verifies against the registry destination URL, and runs the job', async () => {
    verifyMock.mockResolvedValue(true);
    const req = new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Upstash-Signature': 'good.jwt', 'Upstash-Message-Id': 'msg_signature_test' },
      body: BODY,
    });
    const res = await worker.fetch(req, TEST_ENV, {} as any);
    expect(res.status).toBe(200);
    expect(verifyMock).toHaveBeenCalledWith(
      expect.objectContaining({ url: SettingsManager.getInstance().get<string>('AIM_WORKER_URL') }),
    );
    expect(processJobMock).toHaveBeenCalledTimes(1);
  });

  it('invalid signature returns 401 Unauthorized and does not run the job', async () => {
    verifyMock.mockRejectedValue(new Error('invalid signature'));
    const req = new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Upstash-Signature': 'bad.jwt' },
      body: BODY,
    });
    const res = await worker.fetch(req, TEST_ENV, {} as any);
    expect(res.status).toBe(401);
    expect(((await res.json()) as any).error).toBe('401 Unauthorized');
    expect(processJobMock).not.toHaveBeenCalled();
  });

  it('missing Upstash-Signature header returns 401 Unauthorized and does not run the job', async () => {
    const req = new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: BODY,
    });
    const res = await worker.fetch(req, TEST_ENV, {} as any);
    expect(res.status).toBe(401);
    expect(verifyMock).not.toHaveBeenCalled();
    expect(processJobMock).not.toHaveBeenCalled();
  });

  it('missing signing keys returns 500 Internal Server Error and does not run the job', async () => {
    verifyMock.mockResolvedValue(true);
    const req = new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Upstash-Signature': 'good.jwt' },
      body: BODY,
    });
    const res = await worker.fetch(req, {} as any, {} as any);
    expect(res.status).toBe(500);
    expect(((await res.json()) as any).error).toBe('500 Internal Server Error');
    expect(verifyMock).not.toHaveBeenCalled();
    expect(processJobMock).not.toHaveBeenCalled();
  });
});
