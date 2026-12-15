import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import worker from '../src/worker.js';
import { StorageFactory, InMemoryStorageAdapter, UpstashRedisStorageAdapter } from '@hex-aim/adapters';
import { SettingsManager, DEFAULT_AIM_REGISTRY } from '@hex-aim/core';

// Replay guard on /jobs/process-assessment. The SDK Receiver is mocked so only this signature verifies.
const TEST_QSTASH_SIGNATURE = 'test-qstash-signature';
const QSTASH_ENV = {
  QSTASH_CURRENT_SIGNING_KEY: 'test-current-signing-key',
  QSTASH_NEXT_SIGNING_KEY: 'test-next-signing-key',
} as any;

vi.mock('@upstash/qstash', () => ({
  Receiver: class {
    verify = async ({ signature }: { signature: string }) => {
      if (signature !== TEST_QSTASH_SIGNATURE) throw new Error('invalid signature');
      return true;
    };
  },
}));

// The job itself is replaced: these tests cover the guard, not the assessment pipeline.
const { processJobMock } = vi.hoisted(() => ({ processJobMock: vi.fn() }));
vi.mock('../src/jobs/processAssessment.js', () => ({
  processAssessmentJob: processJobMock,
  processBatchAssessmentJob: vi.fn(),
}));

const WORKER_URL = 'https://test.invalid/api/jobs/process-assessment';
const BODY = JSON.stringify({ studentId: 'student_pilot_01', chatId: '987654', imageUrls: [] });

function deliver(messageId: string | null): Request {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Upstash-Signature': TEST_QSTASH_SIGNATURE,
  };
  if (messageId !== null) headers['Upstash-Message-Id'] = messageId;
  return new Request('https://worker/jobs/process-assessment', { method: 'POST', headers, body: BODY });
}

describe('QStash replay guard on /jobs/process-assessment', () => {
  const settings = SettingsManager.getInstance();

  beforeEach(() => {
    // Fresh in-memory storage per test; the claim lives in that adapter.
    StorageFactory.reset();
    StorageFactory.getStorage('memory');
    settings.set('AIM_WORKER_URL', WORKER_URL);
    settings.set('qstash.replay.ttl_seconds', DEFAULT_AIM_REGISTRY['qstash.replay.ttl_seconds']);
    processJobMock.mockReset();
    processJobMock.mockResolvedValue({ sprintId: 'sprint_1', guideId: 'guide_1' });
  });

  afterEach(() => {
    settings.set('qstash.replay.ttl_seconds', DEFAULT_AIM_REGISTRY['qstash.replay.ttl_seconds']);
    settings.set('qstash.replay.pending_ttl_seconds', DEFAULT_AIM_REGISTRY['qstash.replay.pending_ttl_seconds']);
    vi.useRealTimers();
  });

  it('a job that fails after its first write or message is not retried: 489 with Upstash-NonRetryable-Error, and a later delivery is a duplicate', async () => {
    processJobMock.mockImplementationOnce(async (_payload: unknown, hooks?: { onSideEffectsStart?: () => void }) => {
      hooks?.onSideEffectsStart?.();
      throw new Error('simulated failure after the scorecard was sent');
    });

    const failed = await worker.fetch(deliver('msg_partial'), QSTASH_ENV, {} as any);
    expect(failed.status).toBe(489);
    expect(failed.headers.get('Upstash-NonRetryable-Error')).toBe('true');
    expect(processJobMock).toHaveBeenCalledTimes(1);

    const again = await worker.fetch(deliver('msg_partial'), QSTASH_ENV, {} as any);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true, duplicate: true });
    expect(processJobMock).toHaveBeenCalledTimes(1);
  });

  it('a job that fails before any write still returns 500, so QStash retries it', async () => {
    processJobMock.mockImplementationOnce(async () => {
      throw new Error('simulated vision failure');
    });
    const failed = await worker.fetch(deliver('msg_before_writes'), QSTASH_ENV, {} as any);
    expect(failed.status).toBe(500);
    expect(failed.headers.get('Upstash-NonRetryable-Error')).toBeNull();
  });

  it('the in-flight claim is a short lease: after a crash, a retry inside QStash\'s window runs the job instead of getting 409 until the message is lost', async () => {
    const pendingTtl = DEFAULT_AIM_REGISTRY['qstash.replay.pending_ttl_seconds'] as number;
    // Default QStash schedule with 3 retries: about 12 s, 2 min 28 s and 30 min 8 s after the failure.
    const thirdRetryAfterSeconds = 12 + 148 + 1808;
    expect(pendingTtl).toBeLessThan(thirdRetryAfterSeconds);

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T10:00:00Z'));
    // The first attempt claimed the message and then the isolate died: no release, no done mark.
    await StorageFactory.getStorage().claimQStashDelivery('msg_crashed', pendingTtl);

    const early = await worker.fetch(deliver('msg_crashed'), QSTASH_ENV, {} as any);
    expect(early.status).toBe(409);
    expect(processJobMock).not.toHaveBeenCalled();

    vi.setSystemTime(new Date(Date.parse('2026-12-13T10:00:00Z') + thirdRetryAfterSeconds * 1000));
    const late = await worker.fetch(deliver('msg_crashed'), QSTASH_ENV, {} as any);
    expect(late.status).toBe(200);
    expect(processJobMock).toHaveBeenCalledTimes(1);
  });

  it('a finished delivery stays done for the full replay TTL, past the lease', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T10:00:00Z'));
    const first = await worker.fetch(deliver('msg_done_ttl'), QSTASH_ENV, {} as any);
    expect(first.status).toBe(200);

    vi.setSystemTime(new Date(Date.parse('2026-12-13T10:00:00Z') + 2 * 3600 * 1000));
    const dup = await worker.fetch(deliver('msg_done_ttl'), QSTASH_ENV, {} as any);
    expect(await dup.json()).toEqual({ ok: true, duplicate: true });
    expect(processJobMock).toHaveBeenCalledTimes(1);
  });

  it('a pending lease longer than the replay TTL fails loudly with 500 and does not process', async () => {
    settings.set('qstash.replay.pending_ttl_seconds', 90000);
    const res = await worker.fetch(deliver('msg_bad_lease'), QSTASH_ENV, {} as any);
    expect(res.status).toBe(500);
    expect(processJobMock).not.toHaveBeenCalled();
  });

  it('processes a new message once; a second delivery with the same Upstash-Message-Id is a duplicate and is not re-run', async () => {
    const first = await worker.fetch(deliver('msg_once'), QSTASH_ENV, {} as any);
    expect(first.status).toBe(200);
    expect((await first.json() as any).ok).toBe(true);
    expect(processJobMock).toHaveBeenCalledTimes(1);

    const second = await worker.fetch(deliver('msg_once'), QSTASH_ENV, {} as any);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: true, duplicate: true });
    expect(processJobMock).toHaveBeenCalledTimes(1);
  });

  it('a failed first attempt releases the claim, so the QStash retry (same message id) runs the job', async () => {
    processJobMock.mockRejectedValueOnce(new Error('simulated assessment failure'));

    const failed = await worker.fetch(deliver('msg_retry'), QSTASH_ENV, {} as any);
    expect(failed.status).toBe(500);
    expect(processJobMock).toHaveBeenCalledTimes(1);

    const retried = await worker.fetch(deliver('msg_retry'), QSTASH_ENV, {} as any);
    expect(retried.status).toBe(200);
    expect((await retried.json() as any).ok).toBe(true);
    expect(processJobMock).toHaveBeenCalledTimes(2);
  });

  it('a delivery arriving while the first attempt is still in flight gets 409 Conflict and is not processed', async () => {
    await StorageFactory.getStorage().claimQStashDelivery('msg_inflight', 86400);

    const res = await worker.fetch(deliver('msg_inflight'), QSTASH_ENV, {} as any);
    expect(res.status).toBe(409);
    expect(processJobMock).not.toHaveBeenCalled();
  });

  it('a request with no Upstash-Message-Id returns 400 Bad Request and is not processed', async () => {
    const res = await worker.fetch(deliver(null), QSTASH_ENV, {} as any);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: '400 Bad Request' });
    expect(processJobMock).not.toHaveBeenCalled();
  });

  it('non-atomic claim storage returns 503 Service Unavailable, does not process, and writes no claim', async () => {
    const storage = StorageFactory.getStorage() as { atomicClaims: boolean };
    storage.atomicClaims = false;

    const res = await worker.fetch(deliver('msg_unatomic'), QSTASH_ENV, {} as any);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: '503 Service Unavailable' });
    expect(processJobMock).not.toHaveBeenCalled();

    // Nothing was claimed, so a later delivery against atomic storage starts clean.
    storage.atomicClaims = true;
    expect(await StorageFactory.getStorage().claimQStashDelivery('msg_unatomic', 86400)).toEqual({ claimed: true });
  });

  it('a missing replay TTL in the settings registry fails loudly with 500 and does not process', async () => {
    settings.set('qstash.replay.ttl_seconds', undefined);

    const res = await worker.fetch(deliver('msg_no_ttl'), QSTASH_ENV, {} as any);
    expect(res.status).toBe(500);
    expect(processJobMock).not.toHaveBeenCalled();
  });

  it('a non-numeric QSTASH_REPLAY_TTL_SECONDS fails loudly with 500 instead of falling back to the default', async () => {
    settings.set('qstash.replay.ttl_seconds', undefined);
    const previous = process.env.QSTASH_REPLAY_TTL_SECONDS;
    process.env.QSTASH_REPLAY_TTL_SECONDS = 'abc';
    try {
      const res = await worker.fetch(deliver('msg_bad_ttl'), QSTASH_ENV, {} as any);
      expect(res.status).toBe(500);
      expect(processJobMock).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.QSTASH_REPLAY_TTL_SECONDS;
      else process.env.QSTASH_REPLAY_TTL_SECONDS = previous;
    }
  });

  it('the silent in-memory fallback (Redis not configured) is not trusted: 503, job not processed', async () => {
    StorageFactory.reset();
    const fallback = StorageFactory.getStorage();
    if (fallback instanceof InMemoryStorageAdapter) {
      expect(fallback.atomicClaims).toBe(false);
      const res = await worker.fetch(deliver('msg_fallback'), QSTASH_ENV, {} as any);
      expect(res.status).toBe(503);
      expect(processJobMock).not.toHaveBeenCalled();
    }
  });
});

describe('InMemoryStorageAdapter QStash claims', () => {
  it('is not atomic unless asked, and sweeps expired claims', async () => {
    expect(new InMemoryStorageAdapter().atomicClaims).toBe(false);
    const store = new InMemoryStorageAdapter({ atomicClaims: true });
    expect(store.atomicClaims).toBe(true);

    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-13T00:00:00Z'));
      await store.claimQStashDelivery('old_a', 1);
      await store.completeQStashDelivery('old_a', 1);
      await store.claimQStashDelivery('old_b', 1);
      vi.setSystemTime(new Date('2026-12-13T00:00:05Z'));
      await store.claimQStashDelivery('new_c', 60);
      const deliveries = (store as unknown as { qstashDeliveries: Map<string, unknown> }).qstashDeliveries;
      expect([...deliveries.keys()]).toEqual(['new_c']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('QStash claim ownership and minimum lease', () => {
  const settings = SettingsManager.getInstance();

  beforeEach(() => {
    StorageFactory.reset();
    StorageFactory.getStorage('memory');
    settings.set('AIM_WORKER_URL', WORKER_URL);
    processJobMock.mockReset();
    processJobMock.mockResolvedValue({ sprintId: 'sprint_1', guideId: 'guide_1' });
  });

  afterEach(() => {
    settings.set('qstash.replay.pending_ttl_seconds', DEFAULT_AIM_REGISTRY['qstash.replay.pending_ttl_seconds']);
    vi.useRealTimers();
  });

  it('a pending lease shorter than 60 seconds fails loudly with 500 and does not process', async () => {
    settings.set('qstash.replay.pending_ttl_seconds', 1);
    const res = await worker.fetch(deliver('msg_short_lease'), QSTASH_ENV, {} as any);
    expect(res.status).toBe(500);
    expect(processJobMock).not.toHaveBeenCalled();
  });

  it('in memory: a slow attempt whose lease ended can neither mark done nor free the next attempt\'s claim', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T10:00:00Z'));
    const store = new InMemoryStorageAdapter();
    expect(await store.claimQStashDelivery('m1', 600, 'A')).toEqual({ claimed: true });

    vi.setSystemTime(new Date(Date.parse('2026-12-15T10:00:00Z') + 601 * 1000));
    expect(await store.claimQStashDelivery('m1', 600, 'B')).toEqual({ claimed: true });

    expect(await store.completeQStashDelivery('m1', 86400, 'A')).toBe(false);
    expect(await store.releaseQStashDelivery('m1', 'A')).toBe(false);
    expect(await store.claimQStashDelivery('m1', 600, 'C')).toEqual({ claimed: false, state: 'pending' });

    expect(await store.completeQStashDelivery('m1', 86400, 'B')).toBe(true);
    expect(await store.claimQStashDelivery('m1', 600, 'C')).toEqual({ claimed: false, state: 'done' });
  });

  it('in memory: the owner can release its own claim, after which a new attempt can claim and finish it', async () => {
    const store = new InMemoryStorageAdapter();
    await store.claimQStashDelivery('m2', 600, 'A');
    expect(await store.releaseQStashDelivery('m2', 'A')).toBe(true);
    expect(await store.claimQStashDelivery('m2', 600, 'B')).toEqual({ claimed: true });
    expect(await store.completeQStashDelivery('m2', 86400, 'B')).toBe(true);
    expect(await store.claimQStashDelivery('m2', 600, 'C')).toEqual({ claimed: false, state: 'done' });
  });

  it('a pending lease past the last QStash retry (over 1800 s) fails with 500 and does not process', async () => {
    settings.set('qstash.replay.pending_ttl_seconds', 3600);
    const res = await worker.fetch(deliver('msg_long_lease'), QSTASH_ENV, {} as any);
    expect(res.status).toBe(500);
    expect(processJobMock).not.toHaveBeenCalled();
  });

  it('reads the lease override from the Worker binding, not only process.env', async () => {
    const res = await worker.fetch(deliver('msg_binding_lease'), { ...QSTASH_ENV, QSTASH_REPLAY_PENDING_TTL_SECONDS: '30' }, {} as any);
    expect(res.status).toBe(500);
    const ok = await worker.fetch(deliver('msg_binding_lease_ok'), { ...QSTASH_ENV, QSTASH_REPLAY_PENDING_TTL_SECONDS: '900' }, {} as any);
    expect(ok.status).toBe(200);
  });

  it('Redis: claim stores the owner, and complete and release are compare-and-set scripts on that value', async () => {
    const store = new UpstashRedisStorageAdapter({ url: 'https://redis.invalid', token: 't', prefix: 'p:' });
    const fake = {
      set: vi.fn().mockResolvedValue('OK'),
      get: vi.fn(),
      del: vi.fn(),
      eval: vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0),
    };
    (store as any).redis = fake;

    expect(await store.claimQStashDelivery('m3', 600, 'A')).toEqual({ claimed: true });
    expect(fake.set).toHaveBeenCalledWith('p:qstash_delivery:m3', 'pending:A', { nx: true, ex: 600 });

    expect(await store.completeQStashDelivery('m3', 86400, 'A')).toBe(true);
    const [completeScript, completeKeys, completeArgs] = fake.eval.mock.calls[0];
    expect(completeScript).toContain("redis.call('GET', KEYS[1]) == ARGV[1]");
    expect(completeScript).toContain("'done', 'EX', ARGV[2]");
    expect(completeKeys).toEqual(['p:qstash_delivery:m3']);
    expect(completeArgs).toEqual(['pending:A', '86400']);

    expect(await store.releaseQStashDelivery('m3', 'A')).toBe(false);
    const [releaseScript, , releaseArgs] = fake.eval.mock.calls[1];
    expect(releaseScript).toContain("redis.call('DEL', KEYS[1])");
    expect(releaseArgs).toEqual(['pending:A']);
    expect(fake.del).not.toHaveBeenCalled();
  });

  it('the route passes one owner token to claim and complete', async () => {
    const store = StorageFactory.getStorage('memory');
    const claimSpy = vi.spyOn(store, 'claimQStashDelivery');
    const completeSpy = vi.spyOn(store, 'completeQStashDelivery');
    const res = await worker.fetch(deliver('msg_owner'), QSTASH_ENV, {} as any);
    expect(res.status).toBe(200);
    const owner = claimSpy.mock.calls[0][2];
    expect(typeof owner).toBe('string');
    expect(completeSpy.mock.calls[0][2]).toBe(owner);
  });
});
