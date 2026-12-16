import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SettingsManager } from '@hex-aim/core';
import { StorageFactory } from '../src/storage/StorageFactory.js';

describe('StorageFactory fallback is visible', () => {
  beforeEach(() => {
    StorageFactory.reset();
    const s = SettingsManager.getInstance();
    s.set('storage.provider', 'upstash');
    s.set('UPSTASH_REDIS_REST_URL', '');
    s.set('UPSTASH_REDIS_REST_TOKEN', '');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    StorageFactory.reset();
  });

  it('logs an error and reports memory when Upstash credentials are missing', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    StorageFactory.getStorage();
    expect(StorageFactory.activeBackend).toBe('memory');
    expect(err).toHaveBeenCalledWith(expect.stringContaining('NOT persisted'));
  });

  it('reports upstash when both credentials are set', () => {
    const s = SettingsManager.getInstance();
    s.set('UPSTASH_REDIS_REST_URL', 'https://example.upstash.io');
    s.set('UPSTASH_REDIS_REST_TOKEN', 'test-token');
    StorageFactory.getStorage();
    expect(StorageFactory.activeBackend).toBe('upstash');
  });

  it('reports null before the first call', () => {
    expect(StorageFactory.activeBackend).toBeNull();
  });
});
