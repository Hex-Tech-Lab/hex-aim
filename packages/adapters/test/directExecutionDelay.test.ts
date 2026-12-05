import { describe, it, expect } from 'vitest';
import { DirectExecutionQueueAdapter } from '../src/queue/DirectExecutionQueueAdapter.js';

describe('DirectExecutionQueueAdapter', () => {
  it('refuses a delayed job instead of running it now or dropping it', async () => {
    const queue = new DirectExecutionQueueAdapter();
    await expect(queue.enqueueJob('intake-expire', { token: 'x' }, 3600)).rejects.toThrow(/cannot delay job intake-expire/);
  });

  it('still accepts an immediate job', async () => {
    const queue = new DirectExecutionQueueAdapter();
    await expect(queue.enqueueJob('intake-expire', { token: 'x' })).resolves.toMatch(/^job_/);
  });
});
