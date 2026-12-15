import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { InMemoryStorageAdapter, GitStateStorageAdapter, UpstashRedisStorageAdapter } from '@hex-aim/adapters';

const T1 = '2026-12-15T08:00:00.000Z';
const T2 = '2026-12-15T08:05:00.000Z';

describe('forgetFileHash is a compare-and-delete on the record time', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  const stores = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-forget-'));
    dirs.push(dir);
    return [
      ['memory', new InMemoryStorageAdapter()],
      ['git-state', new GitStateStorageAdapter(dir)],
    ] as const;
  };

  it('forgets a record made at or before the cutoff', async () => {
    for (const [name, store] of stores()) {
      await store.recordFileHash('g', 'h', { timestamp: T1 });
      expect(await store.forgetFileHash('g', 'h', T1), name).toBe(true);
      expect(await store.hasSeenFileHash('g', 'h'), name).toBe(false);
    }
  });

  it('keeps a record made after the cutoff (a newer upload of the same file)', async () => {
    for (const [name, store] of stores()) {
      await store.recordFileHash('g', 'h', { timestamp: T2 });
      expect(await store.forgetFileHash('g', 'h', T1), name).toBe(false);
      expect(await store.hasSeenFileHash('g', 'h'), name).toBe(true);
    }
  });

  it('reports false when there is nothing to forget', async () => {
    for (const [name, store] of stores()) {
      expect(await store.forgetFileHash('g', 'missing', T1), name).toBe(false);
    }
  });

  it('Redis: with a cutoff, forgetting runs one compare-and-delete script and never a plain DEL', async () => {
    const store = new UpstashRedisStorageAdapter({ url: 'https://redis.invalid', token: 't', prefix: 'p:' });
    const fake = { del: vi.fn(), eval: vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0) };
    (store as any).redis = fake;

    expect(await store.forgetFileHash('g', 'h', T1)).toBe(true);
    expect(await store.forgetFileHash('g', 'h', T1)).toBe(false);
    const [script, keys, args] = fake.eval.mock.calls[0];
    expect(script).toContain('string.match');
    expect(script).toContain('ts <= ARGV[1]');
    expect(keys).toEqual(['p:seen_files:g:h']);
    expect(args).toEqual([T1]);
    expect(fake.del).not.toHaveBeenCalled();
  });
});
