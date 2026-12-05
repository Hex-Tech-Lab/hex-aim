import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { processAssessmentJob } from '../src/jobs/processAssessment.js';
import { SettingsManager } from '@hex-aim/core';

vi.mock('../src/jobs/processAssessment.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/jobs/processAssessment.js')>()),
  processAssessmentJob: vi.fn(async () => undefined),
}));
import { InMemoryStorageAdapter } from '@hex-aim/adapters';
import type { PendingIntakeRecord } from '@hex-aim/types';
import { handleIntakeCallback, handleIntakeLifecycleJob } from '../src/handlers/intakeConfirmation.js';
import { pendingIntakeStore, redactBotToken, restoreBotToken } from '../src/jobs/pendingIntakeStore.js';

const CHAT = '424242';
const LARA = 'stu_aaaaaaaaaaaa';
const MAYA = 'stu_bbbbbbbbbbbb';
const HOURS = 3600 * 1000;

const record = (token: string, overrides: Partial<PendingIntakeRecord> = {}): PendingIntakeRecord => ({
  token,
  chatId: CHAT,
  guardianId: `guardian_${CHAT}`,
  allowedStudentIds: [LARA, MAYA],
  payload: { chatId: CHAT, guardianId: `guardian_${CHAT}`, imageUrls: ['https://api.telegram.org/file/bot{TELEGRAM_BOT_TOKEN}/photos/p1.jpg'], subjectId: 'maths' },
  createdAt: new Date().toISOString(),
  ...overrides,
});

beforeAll(() => {
  // These tests exercise the held flow on the in-memory adapter. The refusal below turns the guard back on.
  SettingsManager.getInstance().set('intake.require_persistent_storage', false);
});

describe('intake confirmation callbacks', () => {
  let storage: InMemoryStorageAdapter;
  let sendMessage: ReturnType<typeof vi.fn>;
  let ctx: { storage: InMemoryStorageAdapter; messaging: { sendMessage: ReturnType<typeof vi.fn> } };

  beforeEach(() => {
    storage = new InMemoryStorageAdapter();
    sendMessage = vi.fn(async () => undefined);
    ctx = { storage, messaging: { sendMessage } };
  });

  it('replies that the confirmation expired when the token is unknown', async () => {
    await handleIntakeCallback(`intake_confirm:nope00000000:${MAYA}`, CHAT, ctx as any);
    expect(sendMessage).toHaveBeenCalledWith(CHAT, expect.stringContaining('expired'));
  });

  it('refuses a confirmation from a different chat and keeps the held intake', async () => {
    await storage.savePendingIntake(record('tok111111111'), 3600);
    await handleIntakeCallback(`intake_confirm:tok111111111:${MAYA}`, '999999', ctx as any);
    expect(sendMessage).toHaveBeenCalledWith('999999', expect.stringContaining('expired'));
    expect(await storage.getPendingIntake('tok111111111')).not.toBeNull();
  });

  it('a cancel from a different chat does not consume the held intake', async () => {
    await storage.savePendingIntake(record('tokcross00000'), 3600);
    await handleIntakeCallback('intake_cancel:tokcross00000', '999999', ctx as any);
    expect(await storage.getPendingIntake('tokcross00000')).not.toBeNull();
  });

  it('cancels a held intake and removes it, so it cannot be confirmed later', async () => {
    await storage.savePendingIntake(record('tokcancel0000'), 3600);
    await handleIntakeCallback('intake_cancel:tokcancel0000', CHAT, ctx as any);
    expect(sendMessage).toHaveBeenCalledWith(CHAT, expect.stringContaining('Cancelled'));
    expect(await storage.getPendingIntake('tokcancel0000')).toBeNull();
  });

  it('cancelling releases the photo duplicate marks, so a resent photo is not a duplicate', async () => {
    await storage.recordFileHash(`guardian_${CHAT}`, 'fp-photo-1', { timestamp: new Date().toISOString() });
    await storage.savePendingIntake(record('tokfp00000000', { payload: { chatId: CHAT, guardianId: `guardian_${CHAT}`, imageUrls: [], dedupFingerprints: ['fp-photo-1'] } }), 3600);
    await handleIntakeCallback('intake_cancel:tokfp00000000', CHAT, ctx as any);
    expect(await storage.hasSeenFileHash(`guardian_${CHAT}`, 'fp-photo-1')).toBe(false);
  });

  it('refuses a child who is not linked to this account and keeps the held intake', async () => {
    await storage.savePendingIntake(record('tokother0000', { allowedStudentIds: [LARA] }), 3600);
    await handleIntakeCallback(`intake_confirm:tokother0000:${MAYA}`, CHAT, ctx as any);
    expect(sendMessage).toHaveBeenCalledWith(CHAT, expect.stringContaining('not available'));
    expect(await storage.getPendingIntake('tokother0000')).not.toBeNull();
  });

  it('treats a malformed callback as expired and changes nothing', async () => {
    await handleIntakeCallback('intake_bogus', CHAT, ctx as any);
    expect(sendMessage).toHaveBeenCalledWith(CHAT, expect.stringContaining('expired'));
  });
});

describe('held-intake storage', () => {
  it('claims a held intake exactly once', async () => {
    const storage = new InMemoryStorageAdapter();
    await storage.savePendingIntake(record('tokclaim00000'), 3600);
    const first = await storage.claimPendingIntake('tokclaim00000');
    const second = await storage.claimPendingIntake('tokclaim00000');
    expect(first?.token).toBe('tokclaim00000');
    expect(second).toBeNull();
  });

  it('expires a held intake after its TTL', async () => {
    const storage = new InMemoryStorageAdapter();
    await storage.savePendingIntake(record('tokttl0000000'), 0);
    expect(await storage.getPendingIntake('tokttl0000000')).toBeNull();
  });

  it('refuses a storage adapter that cannot hold intakes, loudly', () => {
    expect(() => pendingIntakeStore({} as any)).toThrow(/cannot hold pending intakes/);
  });
});

describe('bot token is never stored in a held intake', () => {
  it('redacts the token in a Telegram file URL', () => {
    const token = '123456:SECRET-TOKEN';
    const url = `https://api.telegram.org/file/bot${token}/photos/file_9.jpg`;
    expect(redactBotToken(url, token)).not.toContain('SECRET-TOKEN');
    expect(redactBotToken(url, token)).toContain('{TELEGRAM_BOT_TOKEN}');
  });
});

describe('reminder and expiry jobs', () => {
  let storage: InMemoryStorageAdapter;
  let sendMessage: ReturnType<typeof vi.fn>;
  let ctx: { storage: InMemoryStorageAdapter; messaging: { sendMessage: ReturnType<typeof vi.fn> } };

  beforeEach(() => {
    storage = new InMemoryStorageAdapter();
    sendMessage = vi.fn(async () => undefined);
    ctx = { storage, messaging: { sendMessage } };
  });

  it('asks QStash to retry, and does not expire, when the expiry job arrives before the intake is due', async () => {
    await storage.savePendingIntake(record('tokearly00000'), 3600);
    await expect(handleIntakeLifecycleJob('intake-expire', { token: 'tokearly00000', chatId: CHAT }, ctx as any))
      .rejects.toThrow(/not due yet/);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await storage.getPendingIntake('tokearly00000')).not.toBeNull();
  });

  it('restores the hold when the expiry notice cannot be sent, so the retry still notifies', async () => {
    await storage.savePendingIntake(record('tokfail000000', { createdAt: new Date(Date.now() - 25 * HOURS).toISOString() }), 3600);
    sendMessage.mockRejectedValueOnce(new Error('telegram down'));
    await expect(handleIntakeLifecycleJob('intake-expire', { token: 'tokfail000000', chatId: CHAT }, ctx as any)).rejects.toThrow('telegram down');
    expect(await storage.getPendingIntake('tokfail000000')).not.toBeNull();
    expect(await handleIntakeLifecycleJob('intake-expire', { token: 'tokfail000000', chatId: CHAT }, ctx as any)).toBe('sent');
  });

  it('tells the parent when a held intake expires, and removes it', async () => {
    await storage.savePendingIntake(record('tokdue0000000', { createdAt: new Date(Date.now() - 25 * HOURS).toISOString() }), 3600);
    expect(await handleIntakeLifecycleJob('intake-expire', { token: 'tokdue0000000', chatId: CHAT }, ctx as any)).toBe('sent');
    expect(sendMessage).toHaveBeenCalledWith(CHAT, expect.stringContaining('was not saved'));
    expect(await storage.getPendingIntake('tokdue0000000')).toBeNull();
  });

  it('sends a reminder with the same child buttons once the reminder time has passed', async () => {
    await storage.savePendingIntake(record('tokremind0000', { createdAt: new Date(Date.now() - 13 * HOURS).toISOString() }), 3600);
    expect(await handleIntakeLifecycleJob('intake-reminder', { token: 'tokremind0000', chatId: CHAT }, ctx as any)).toBe('sent');
    const markup = sendMessage.mock.calls[0]?.[3] as { inline_keyboard: Array<Array<{ callback_data: string }>> };
    expect(markup.inline_keyboard.flat().map((b) => b.callback_data)).toEqual(
      expect.arrayContaining([`intake_confirm:tokremind0000:${LARA}`, `intake_confirm:tokremind0000:${MAYA}`, 'intake_cancel:tokremind0000']),
    );
  });

  it('does nothing once the parent has already confirmed or cancelled', async () => {
    expect(await handleIntakeLifecycleJob('intake-expire', { token: 'toknone00000', chatId: CHAT }, ctx as any)).toBe('noop');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('fails loudly on a job it does not know', async () => {
    await expect(handleIntakeLifecycleJob('intake-other', { token: 'x', chatId: CHAT }, ctx as any)).rejects.toThrow(/Unknown intake lifecycle job/);
  });
});

describe('restoring the bot token only at the image fetch', () => {
  it('restores a redacted URL with the configured token', () => {
    const url = 'https://api.telegram.org/file/bot{TELEGRAM_BOT_TOKEN}/photos/p1.jpg';
    expect(restoreBotToken(url, '123:ABC')).toBe('https://api.telegram.org/file/bot123:ABC/photos/p1.jpg');
  });

  it('fails loudly rather than fetching a malformed URL when no token is configured', () => {
    expect(() => restoreBotToken('https://api.telegram.org/file/bot{TELEGRAM_BOT_TOKEN}/p.jpg', '')).toThrow(/bot token is not configured/);
  });
});

describe('confirming a child runs the held intake once', () => {
  const run = vi.mocked(processAssessmentJob);
  let storage: InMemoryStorageAdapter;
  let sendMessage: ReturnType<typeof vi.fn>;
  let ctx: { storage: InMemoryStorageAdapter; messaging: { sendMessage: ReturnType<typeof vi.fn> } };

  beforeEach(() => {
    run.mockReset();
    run.mockResolvedValue(undefined);
    storage = new InMemoryStorageAdapter();
    sendMessage = vi.fn(async () => undefined);
    ctx = { storage, messaging: { sendMessage } };
  });

  it('runs the intake for the chosen child and removes the hold', async () => {
    await storage.savePendingIntake(record('tokrun0000000'), 3600);
    await handleIntakeCallback(`intake_confirm:tokrun0000000:${MAYA}`, CHAT, ctx as any);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).toMatchObject({ studentId: MAYA, confirmedStudentId: MAYA });
    expect(await storage.getPendingIntake('tokrun0000000')).toBeNull();
  });

  it('restores the hold and tells the parent to retry when the run fails, without rethrowing', async () => {
    await storage.savePendingIntake(record('tokfail1111'), 3600);
    run.mockRejectedValueOnce(new Error('vision down'));
    await expect(handleIntakeCallback(`intake_confirm:tokfail1111:${LARA}`, CHAT, ctx as any)).resolves.toBeUndefined();
    expect(await storage.getPendingIntake('tokfail1111')).not.toBeNull();
    expect(sendMessage).toHaveBeenCalledWith(CHAT, expect.stringContaining('tap the child again'));
  });
});

describe('held-intake recovery: restores, committed saves, late taps', () => {
  const run = vi.mocked(processAssessmentJob);
  let storage: InMemoryStorageAdapter;
  let sendMessage: ReturnType<typeof vi.fn>;
  let ctx: { storage: InMemoryStorageAdapter; messaging: { sendMessage: ReturnType<typeof vi.fn> } };

  beforeEach(() => {
    run.mockReset();
    run.mockResolvedValue(undefined);
    storage = new InMemoryStorageAdapter();
    sendMessage = vi.fn(async () => undefined);
    ctx = { storage, messaging: { sendMessage } };
  });

  it('gives a restored hold its own deadline, so the first expiry job cannot end it', async () => {
    // Hold created 23h59m ago, run fails now: the restore keeps about one minute. The first expiry job fires at the old deadline.
    await storage.savePendingIntake(record('tokrestore001', { createdAt: new Date(Date.now() - (24 * HOURS - 90_000)).toISOString() }), 3600);
    run.mockRejectedValueOnce(new Error('vision down'));
    await handleIntakeCallback(`intake_confirm:tokrestore001:${LARA}`, CHAT, ctx as any);
    const restored = await storage.getPendingIntake('tokrestore001');
    expect(restored?.expiresAt).toBeDefined();
    expect(Date.parse(restored!.expiresAt!)).toBeGreaterThan(Date.now() + 30_000);
    // The old expiry job runs while the restored hold is still live: it must not expire it.
    await expect(handleIntakeLifecycleJob('intake-expire', { token: 'tokrestore001', chatId: CHAT }, ctx as any))
      .rejects.toThrow(/not due yet/);
    expect(await storage.getPendingIntake('tokrestore001')).not.toBeNull();
  });

  it('does not restore the hold after the worksheet was saved, and says the reply was partly lost', async () => {
    const { CommittedDeliveryError } = await import('../src/jobs/processAssessment.js');
    await storage.savePendingIntake(record('tokcommit0001'), 3600);
    run.mockRejectedValueOnce(new CommittedDeliveryError(new Error('telegram 500')));
    await handleIntakeCallback(`intake_confirm:tokcommit0001:${LARA}`, CHAT, ctx as any);
    expect(await storage.getPendingIntake('tokcommit0001')).toBeNull();
    expect(sendMessage).toHaveBeenCalledWith(CHAT, expect.stringContaining('could not be sent'));
    expect(sendMessage).not.toHaveBeenCalledWith(CHAT, expect.stringContaining('tap the child again'));
  });

  it('frees the photos and says the worksheet was not saved when the hold cannot be restored', async () => {
    await storage.recordFileHash(`guardian_${CHAT}`, 'fp-restore-1', { timestamp: new Date().toISOString() });
    await storage.savePendingIntake(record('tokrestorefail', { payload: { chatId: CHAT, guardianId: `guardian_${CHAT}`, imageUrls: [], dedupFingerprints: ['fp-restore-1'] } }), 3600);
    run.mockRejectedValueOnce(new Error('vision down'));
    const realSave = storage.savePendingIntake.bind(storage);
    storage.savePendingIntake = vi.fn(async () => { throw new Error('redis write failed'); }) as any;
    await handleIntakeCallback(`intake_confirm:tokrestorefail:${LARA}`, CHAT, ctx as any);
    storage.savePendingIntake = realSave as any;
    expect(sendMessage).toHaveBeenCalledWith(CHAT, expect.stringContaining('was not saved'));
    expect(sendMessage).not.toHaveBeenCalledWith(CHAT, expect.stringContaining('tap the child again'));
    expect(await storage.hasSeenFileHash(`guardian_${CHAT}`, 'fp-restore-1')).toBe(false);
  });

  it('expires a late tap past the deadline without running the intake', async () => {
    await storage.savePendingIntake(record('toklate000001', { createdAt: new Date(Date.now() - 25 * HOURS).toISOString() }), 3600);
    await handleIntakeCallback(`intake_confirm:toklate000001:${LARA}`, CHAT, ctx as any);
    expect(run).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(CHAT, expect.stringContaining('expired'));
    expect(await storage.getPendingIntake('toklate000001')).toBeNull();
  });

  it('expires a hold that passes its deadline between the check and the claim, and frees its photos', async () => {
    run.mockClear();
    const fingerprint = 'fp-race-1';
    await storage.recordFileHash(`guardian_${CHAT}`, fingerprint, { timestamp: new Date().toISOString() });
    await storage.savePendingIntake(record('tokracewin001', { payload: { chatId: CHAT, guardianId: `guardian_${CHAT}`, imageUrls: [], dedupFingerprints: [fingerprint] } }), 3600);
    // The first read sees a live hold. The atomic claim then returns that same hold after its deadline.
    const realClaim = storage.claimPendingIntake.bind(storage);
    storage.claimPendingIntake = vi.fn(async (token: string) => {
      const taken = await realClaim(token);
      return taken ? { ...taken, createdAt: new Date(Date.now() - 25 * HOURS).toISOString() } : taken;
    }) as any;
    await handleIntakeCallback(`intake_confirm:tokracewin001:${LARA}`, CHAT, ctx as any);
    storage.claimPendingIntake = realClaim as any;
    expect(run).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(CHAT, expect.stringContaining('expired'));
    expect(await storage.hasSeenFileHash(`guardian_${CHAT}`, fingerprint)).toBe(false);
  });

  it('a failed cancel notice does not send the "tap again" reply after the cancel', async () => {
    await storage.savePendingIntake(record('tokcancelfail'), 3600);
    sendMessage.mockRejectedValueOnce(new Error('telegram timeout'));
    await handleIntakeCallback('intake_cancel:tokcancelfail', CHAT, ctx as any);
    expect(await storage.getPendingIntake('tokcancelfail')).toBeNull();
    expect(sendMessage).not.toHaveBeenCalledWith(CHAT, expect.stringContaining('tap the child again'));
  });
});

describe('held intakes refuse the per-isolate in-memory adapter', () => {
  it('throws loudly when the held flow would run on memory storage', () => {
    SettingsManager.getInstance().set('intake.require_persistent_storage', true);
    try {
      expect(() => pendingIntakeStore(new InMemoryStorageAdapter())).toThrow(/Held intakes need persistent storage/);
    } finally {
      SettingsManager.getInstance().set('intake.require_persistent_storage', false);
    }
  });
});

