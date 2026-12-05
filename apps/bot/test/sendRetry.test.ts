import { describe, it, expect, vi } from 'vitest';
import { sendOnceMoreOnFailure } from '../src/jobs/processAssessment.js';

describe('scorecard send retry (one retry after a failed send)', () => {
  it('returns the result without retrying when the first send succeeds', async () => {
    const send = vi.fn(async () => 'sent');
    await expect(sendOnceMoreOnFailure(send, 'scorecard', 0)).resolves.toBe('sent');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('retries once and succeeds when the first send fails', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('telegram timeout')).mockResolvedValueOnce('sent');
    await expect(sendOnceMoreOnFailure(send, 'scorecard', 0)).resolves.toBe('sent');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('throws the second failure after exactly two attempts, so the caller reports a delivery failure', async () => {
    const send = vi.fn().mockRejectedValue(new Error('telegram 500'));
    await expect(sendOnceMoreOnFailure(send, 'scorecard', 0)).rejects.toThrow('telegram 500');
    expect(send).toHaveBeenCalledTimes(2);
  });
});
