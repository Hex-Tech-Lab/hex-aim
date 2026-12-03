import type { IStoragePort, IMessagingPort, PendingIntakeRecord } from '@hex-aim/types';
import { SettingsManager } from '@hex-aim/core';
import { processAssessmentJob, CommittedDeliveryError, UnresolvedStudentError, type ProcessAssessmentPayload } from '../jobs/processAssessment.js';
import { pendingIntakeStore, releaseHeldFingerprints } from '../jobs/pendingIntakeStore.js';
import { confirmationKeyboard } from '../keyboards.js';
import { QueueFactory } from '@hex-aim/adapters';
import { intakeCopy } from '../jobs/intakeCopy.js';
import { getChatLanguage } from '../chatLanguage.js';

/**
 * Parent taps on a held intake (intake_confirm:<token>:<studentId> or intake_cancel:<token>), and the
 * reminder and expiry jobs that QStash runs later. Nothing is stored before a child is confirmed.
 */

/**
 * Absolute deadline of a held intake, in epoch milliseconds. A restored hold carries its own expiresAt, so the
 * expiry job from its first hold cannot end it early. Records written before expiresAt existed use createdAt + TTL.
 */
function heldDeadlineMs(held: PendingIntakeRecord, ttlSeconds: number): number {
  return held.expiresAt ? Date.parse(held.expiresAt) : Date.parse(held.createdAt) + ttlSeconds * 1000;
}

/**
 * A reply to a tap. A failed send is logged and not rethrown: a rethrow would reach the catch-all, which sends
 * "tap again" for a hold that is already expired or cancelled.
 */
async function say(ctx: { messaging: IMessagingPort }, chatId: string, text: string): Promise<void> {
  await ctx.messaging.sendMessage(chatId, text)
    .catch((sendErr) => console.error('[intakeConfirmation] a reply to the parent was not delivered:', sendErr));
}

async function runIntakeCallback(
  data: string,
  chatId: string,
  ctx: { storage: IStoragePort; messaging: IMessagingPort; telegramBotToken?: string },
): Promise<void> {
  const storage = pendingIntakeStore(ctx.storage);
  const lang = await getChatLanguage(ctx.storage, chatId);
  const copy = intakeCopy(lang);
  const [action, token, studentId] = data.split(':');

  if (!token || (action !== 'intake_confirm' && action !== 'intake_cancel')) {
    console.error(`[intakeConfirmation] malformed callback "${action}". Nothing was changed.`);
    await say(ctx, chatId, copy.expired);
    return;
  }

  if (action === 'intake_cancel') {
    // Peek first: a cancel from another chat must not consume the held intake.
    const held = await storage.getPendingIntake(token);
    const cancelled = held && held.chatId === chatId ? await storage.claimPendingIntake(token) : null;
    if (!cancelled) {
      console.error('[intakeConfirmation] cancel for no live held intake in this chat. Nothing was stored.');
      await say(ctx, chatId, copy.expired);
      return;
    }
    await releaseHeldFingerprints(storage, cancelled.guardianId, (cancelled.payload as { dedupFingerprints?: string[] }).dedupFingerprints)
      .catch((releaseErr) => console.error('[intakeConfirmation] releasing marks after cancel failed; the cancel is still confirmed:', releaseErr));
    console.log('[intakeConfirmation] parent cancelled the held intake. Nothing was stored.');
    // The cancel is already done. A failed notice is logged, and must not fall through to the "tap again" reply.
    await ctx.messaging.sendMessage(chatId, copy.cancelled)
      .catch((sendErr) => console.error('[intakeConfirmation] the cancel notice was not delivered; the cancel is still confirmed:', sendErr));
    return;
  }

  // Peek first: a choice the account does not own must not consume the held intake.
  const pending = await storage.getPendingIntake(token);
  if (!pending || pending.chatId !== chatId) {
    console.error('[intakeConfirmation] no live held intake for this chat (expired, already used, or another chat). Nothing was stored.');
    await say(ctx, chatId, copy.expired);
    return;
  }
  if (!studentId || !pending.allowedStudentIds.includes(studentId)) {
    console.error('[intakeConfirmation] confirmation named a child not linked to this account. Nothing was stored.');
    await say(ctx, chatId, copy.notLinked);
    return;
  }

  const settings = SettingsManager.getInstance();
  const ttlSeconds = settings.get<number>('intake.confirm.ttl_seconds');
  if (Date.now() >= heldDeadlineMs(pending, ttlSeconds)) {
    // Past its deadline but not yet cleared by the expiry job (or its retry). Expire it now, and do not process it.
    const expired = await storage.claimPendingIntake(token);
    if (expired) {
      await releaseHeldFingerprints(storage, expired.guardianId, (expired.payload as { dedupFingerprints?: string[] }).dedupFingerprints)
        .catch((releaseErr) => console.error('[intakeConfirmation] releasing marks for a late tap failed:', releaseErr));
    }
    console.error('[intakeConfirmation] tap arrived after the held intake expired. Nothing was stored.');
    await say(ctx, chatId, copy.expired);
    return;
  }

  // Claim is atomic: a double tap or a webhook retry cannot both run the intake.
  const claimed = await storage.claimPendingIntake(token);
  if (!claimed) {
    console.log('[intakeConfirmation] held intake already claimed by a concurrent tap. Nothing re-run.');
    return;
  }

  // The held payload keeps redacted URLs and the extraction taken at hold time, so no token is needed here.
  const payload = claimed.payload as unknown as ProcessAssessmentPayload;
  try {
    await processAssessmentJob({
      ...payload,
      studentId,
      confirmedStudentId: studentId,
    });
  } catch (err) {
    if (err instanceof UnresolvedStudentError) return; // already logged and answered in chat

    if (err instanceof CommittedDeliveryError) {
      // The worksheet was saved before the failing step. Restoring the hold would file it again under either child.
      console.error('[intakeConfirmation] worksheet saved, but a delivery step failed. The hold was not restored.', err);
      await ctx.messaging.sendMessage(chatId, copy.deliveryFailed)
        .catch((sendErr) => console.error('[intakeConfirmation] the delivery-failed notice was not delivered:', sendErr));
      return;
    }

    // The run failed before anything was stored. Put the hold back for the time it has left, with its own deadline.
    const nowMs = Date.now();
    const remaining = Math.max(
      settings.get<number>('intake.confirm.min_restore_seconds'),
      (heldDeadlineMs(claimed, ttlSeconds) - nowMs) / 1000,
    );
    const restoreSeconds = Math.ceil(remaining);
    const restored: PendingIntakeRecord = { ...claimed, expiresAt: new Date(nowMs + restoreSeconds * 1000).toISOString() };
    try {
      await storage.savePendingIntake(restored, restoreSeconds + settings.get<number>('intake.confirm.grace_seconds'));
    } catch (restoreErr) {
      // The hold could not be restored, so it is gone. Free the photos so a resend works, and say the worksheet was not saved.
      console.error('[intakeConfirmation] the held intake could not be restored after a failed run; nothing was stored.', restoreErr);
      await releaseHeldFingerprints(storage, claimed.guardianId, (claimed.payload as { dedupFingerprints?: string[] }).dedupFingerprints)
        .catch((releaseErr) => console.error('[intakeConfirmation] releasing marks after a lost hold failed:', releaseErr));
      await ctx.messaging.sendMessage(chatId, copy.setupFailed)
        .catch((sendErr) => console.error('[intakeConfirmation] the not-saved notice was not delivered:', sendErr));
      return;
    }
    // Re-arm expiry before the parent is told to tap again, so the reply cannot fail before the expiry is armed.
    await QueueFactory.getQueue().enqueueJob('intake-expire', { token: claimed.token, chatId }, restoreSeconds)
      .catch((enqueueErr) => console.error('[intakeConfirmation] could not re-arm the expiry job; the hold will be cleared by its storage TTL without a notice:', enqueueErr));
    await ctx.messaging.sendMessage(chatId, copy.retry)
      .catch((sendErr) => console.error('[intakeConfirmation] the retry notice was not delivered:', sendErr));
    // Returned, not rethrown: a rethrow makes Telegram redeliver the tap, and the parent has already been told.
    console.error('[intakeConfirmation] confirmed intake failed; the hold was restored so the parent can retry.', err);
    return;
  }
}

/** Any failure in a tap is logged and answered in chat, so the parent is never left without a reply. */
export async function handleIntakeCallback(
  data: string,
  chatId: string,
  ctx: { storage: IStoragePort; messaging: IMessagingPort; telegramBotToken?: string },
): Promise<void> {
  try {
    await runIntakeCallback(data, chatId, ctx);
  } catch (err) {
    console.error('[intakeConfirmation] the tap could not be handled. The parent was asked to try again.', err);
    const lang = await getChatLanguage(ctx.storage, chatId).catch(() => 'en' as const);
    await ctx.messaging.sendMessage(chatId, intakeCopy(lang).retry)
      .catch((sendErr) => console.error('[intakeConfirmation] the retry notice was not delivered:', sendErr));
  }
}

/**
 * Runs the reminder and expiry jobs that QStash delivers. Both check timing first, so a
 * job that arrives early does nothing. Expiry claims the intake, so it cannot race a tap.
 */
/** A lifecycle job arrived before its time. The worker answers non-2xx so QStash retries it later. */
export class IntakeLifecycleNotDueError extends Error {
  constructor(jobName: string) {
    super(`${jobName} is not due yet; QStash will retry it`);
    this.name = 'IntakeLifecycleNotDueError';
  }
}

export async function handleIntakeLifecycleJob(
  jobName: string,
  body: { token?: string; chatId?: string },
  ctx: { storage: IStoragePort; messaging: IMessagingPort },
): Promise<'sent' | 'noop'> {
  if (!body.token || !body.chatId) {
    throw new Error(`${jobName} job is missing its token or chat`);
  }
  if (jobName !== 'intake-reminder' && jobName !== 'intake-expire') {
    throw new Error(`Unknown intake lifecycle job: ${jobName}`);
  }
  const { token, chatId } = body;
  const storage = pendingIntakeStore(ctx.storage);
  const pending = await storage.getPendingIntake(token);
  if (!pending) {
    console.log(`[intakeConfirmation] ${jobName}: no held intake (confirmed, cancelled, or cleared by its storage TTL). Nothing sent.`);
    return 'noop';
  }
  if (pending.chatId !== chatId) {
    console.error(`[intakeConfirmation] ${jobName}: the job's chat does not match the held intake. Nothing sent.`);
    return 'noop';
  }

  const settings = SettingsManager.getInstance();
  const lang = await getChatLanguage(ctx.storage, chatId);
  const copy = intakeCopy(lang);

  if (jobName === 'intake-reminder') {
    if (Date.now() >= heldDeadlineMs(pending, settings.get<number>('intake.confirm.ttl_seconds'))) return 'noop'; // past its deadline: expiry owns it now
    const ageSeconds = (Date.now() - Date.parse(pending.createdAt)) / 1000;
    if (ageSeconds < settings.get<number>('intake.confirm.reminder_seconds')) throw new IntakeLifecycleNotDueError(jobName);
    await ctx.messaging.sendMessage(
      chatId,
      copy.remind,
      undefined,
      confirmationKeyboard(token, pending.allowedStudentIds, lang, copy.cancel),
    );
    return 'sent';
  }

  const ttlSeconds = settings.get<number>('intake.confirm.ttl_seconds');
  if (Date.now() < heldDeadlineMs(pending, ttlSeconds)) throw new IntakeLifecycleNotDueError(jobName);
  const expired = await storage.claimPendingIntake(token);
  if (!expired) return 'noop'; // a tap claimed it first
  try {
    await ctx.messaging.sendMessage(chatId, copy.expiredNotice);
  } catch (err) {
    // Put the hold back so the QStash retry can claim it and send the notice. A failed restore is logged, and the
    // original send error is still the one thrown.
    await storage.savePendingIntake(expired, settings.get<number>('intake.confirm.grace_seconds'))
      .catch((restoreErr) => console.error('[intakeConfirmation] the expiry hold could not be restored after a failed notice; the notice will not be retried:', restoreErr));
    throw err;
  }
  // The notice is delivered. Releasing the photo marks is bookkeeping: a failure here must not resend the notice.
  await releaseHeldFingerprints(storage, expired.guardianId, (expired.payload as { dedupFingerprints?: string[] }).dedupFingerprints)
    .catch((releaseErr) => console.error('[intakeConfirmation] releasing duplicate marks failed after the expiry notice:', releaseErr));
  console.log('[intakeConfirmation] held intake expired with no child chosen. Nothing was stored; parent notified.');
  return 'sent';
}
