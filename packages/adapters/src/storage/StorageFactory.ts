import type { IStoragePort } from '@hex-aim/types';
import { SettingsManager } from '@hex-aim/core';
import { UpstashRedisStorageAdapter } from './UpstashRedisStorageAdapter.js';
import { GitStateStorageAdapter } from './GitStateStorageAdapter.js';
import { InMemoryStorageAdapter } from './InMemoryStorageAdapter.js';

export type StorageBackend = 'upstash' | 'git' | 'memory';

export class StorageFactory {
  private static cachedInstance: IStoragePort | null = null;
  private static cachedBackend: StorageBackend | null = null;

  /** The backend in use right now, or null before the first getStorage call. Shown on /health. */
  public static get activeBackend(): StorageBackend | null {
    return this.cachedBackend;
  }

  public static getStorage(forceProvider?: 'upstash' | 'git' | 'memory'): IStoragePort {
    if (this.cachedInstance && !forceProvider) {
      return this.cachedInstance;
    }

    const settings = SettingsManager.getInstance();
    const provider = forceProvider || settings.get<'upstash' | 'git' | 'memory'>('storage.provider', 'upstash');
    const redisUrl = settings.get<string>('UPSTASH_REDIS_REST_URL', '');
    const redisToken = settings.get<string>('UPSTASH_REDIS_REST_TOKEN', '');
    const prefix = settings.get<string>('redis.prefix', '');

    if (provider === 'upstash' && redisUrl && redisToken) {
      try {
        const adapter = new UpstashRedisStorageAdapter({
          url: redisUrl,
          token: redisToken,
          prefix,
        });
        this.cachedInstance = adapter;
        this.cachedBackend = 'upstash';
        return adapter;
      } catch (err) {
        console.error('[StorageFactory] Upstash adapter failed to start; data is NOT persisted this run:', err);
      }
    } else if (provider === 'upstash') {
      // Missing credentials used to fall back silently to an empty store, so progress showed no data.
      console.error('[StorageFactory] UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN is missing; running on an EMPTY in-memory store, data is NOT persisted.');
    }

    if (provider === 'git') {
      const adapter = new GitStateStorageAdapter();
      this.cachedInstance = adapter;
      this.cachedBackend = 'git';
      return adapter;
    }

    // Default resilient fallback. Replay-guard claims are trusted only when the in-memory store was asked
    // for by name (tests, local dev); the silent fallback keeps atomicClaims false so the job route fails closed.
    const memoryAdapter = new InMemoryStorageAdapter({ atomicClaims: forceProvider === 'memory' });
    this.cachedInstance = memoryAdapter;
    this.cachedBackend = 'memory';
    return memoryAdapter;
  }

  public static reset(): void {
    this.cachedInstance = null;
    this.cachedBackend = null;
  }
}
