import type { IStoragePort, IMessagingPort } from '@hex-aim/types';
import { SettingsManager } from '@hex-aim/core';
import { processAssessmentJob, UnresolvedStudentError, type ProcessAssessmentPayload } from '../jobs/processAssessment.js';
import { pendingIntakeStore, releaseHeldFingerprints } from '../jobs/pendingIntakeStore.js';
import { confirmationKeyboard } from '../keyboards.js';
import { QueueFactory } from '@hex-aim/adapters';
import { intakeCopy } from '../jobs/intakeCopy.js';
import { getChatLanguage } from '../chatLanguage.js';

/**
 * Parent taps on a held intake (intake_confirm:<token>:<studentId> or intake_cancel:<token>), and the
 * reminder and expiry jobs that QStash runs later. Nothing is stored before a child is confirmed.
 */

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
    await ctx.messaging.sendMessage(chatId, copy.expired);
    return;
  }

  if (action === 'intake_cancel') {
    // Peek first: a cancel from another chat must not consume the held intake.
    const held = await storage.getPendingIntake(token);
    const cancelled = held && held.chatId === chatId ? await storage.claimPendingIntake(token) : null;
    if (!cancelled) {
      console.error('[intakeConfirmation] cancel for no live held intake in this chat. Nothing was stored.');
      await ctx.messaging.sendMessage(chatId, copy.expired);
      return;
    }
    await releaseHeldFingerprints(storage, cancelled.guardianId, (cancelled.payload as { dedupFingerprints?: string[] }).dedupFingerprints)
      .catch((releaseErr) => console.error('[intakeConfirmation] releasing marks after cancel failed; the cancel is still confirmed:', releaseErr));
    console.log('[intakeConfirmation] parent cancelled the held intake. Nothing was stored.');
    await ctx.messaging.sendMessage(chatId, copy.cancelled);
    return;
  }

  // Peek first: a choice the account does not own must not consume the held intake.
  const pending = await storage.getPendingIntake(token);
  if (!pending || pending.chatId !== chatId) {
    console.error('[intakeConfirmation] no live held intake for this chat (expired, already used, or another chat). Nothing was stored.');
    await ctx.messaging.sendMessage(chatId, copy.expired);
    return;
  }
  if (!studentId || !pending.allowedStudentIds.includes(studentId)) {
    console.error('[intakeConfirmation] confirmation named a child not linked to this account. Nothing was stored.');
    await ctx.messaging.sendMessage(chatId, copy.notLinked);
    return;
  }

  // Claim is atomic: a double tap or a webhook retry cannot both run the intake.
  const claimed = await storage.claimPendingIntake(token);
  if (!claimed) {
    console.log('[intakeConfirmation] held intake already claimed by a concurrent tap. Nothing re-run.');
    return;
  }

  const settings = SettingsManager.getInstance();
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
    // The run failed after the claim. Put the hold back for the time it has left, so the parent can tap again.
    const ageSeconds = (Date.now() - Date.parse(claimed.createdAt)) / 1000;
    const remaining = Math.max(settings.get<number>('intake.confirm.min_restore_seconds'), settings.get<number>('intake.confirm.ttl_seconds') - ageSeconds);
    await storage.savePendingIntake(claimed, Math.ceil(remaining) + settings.get<number>('intake.confirm.grace_seconds'));
    await ctx.messaging.sendMessage(chatId, copy.retry);
    // The expiry job may have fired while the hold was claimed (and found nothing to expire). Re-arm it.
    await QueueFactory.getQueue().enqueueJob('intake-expire', { token: claimed.token, chatId }, Math.ceil(remaining))
      .catch((enqueueErr) => console.error('[intakeConfirmation] could not re-arm the expiry job; the hold will be cleared by its storage TTL without a notice:', enqueueErr));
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
 * Runs the reminder and expiry jobs that QStash delivers. Both check the held intake's age first, so a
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
  if (!pending || pending.chatId !== chatId) return 'noop'; // already confirmed or cancelled

  const settings = SettingsManager.getInstance();
  const ageSeconds = (Date.now() - Date.parse(pending.createdAt)) / 1000;
  const lang = await getChatLanguage(ctx.storage, chatId);
  const copy = intakeCopy(lang);

  if (jobName === 'intake-reminder') {
    if (ageSeconds < settings.get<number>('intake.confirm.reminder_seconds')) throw new IntakeLifecycleNotDueError(jobName);
    await ctx.messaging.sendMessage(
      chatId,
      copy.remind,
      undefined,
      confirmationKeyboard(token, pending.allowedStudentIds, lang, copy.cancel),
    );
    return 'sent';
  }

  if (ageSeconds < settings.get<number>('intake.confirm.ttl_seconds')) throw new IntakeLifecycleNotDueError(jobName);
  const expired = await storage.claimPendingIntake(token);
  if (!expired) return 'noop'; // a tap claimed it first
  try {
    await ctx.messaging.sendMessage(chatId, copy.expiredNotice);
  } catch (err) {
    // Put the hold back so the QStash retry can claim it and send the notice.
    await storage.savePendingIntake(expired, settings.get<number>('intake.confirm.grace_seconds'));
    throw err;
  }
  // The notice is delivered. Releasing the photo marks is bookkeeping: a failure here must not resend the notice.
  await releaseHeldFingerprints(storage, expired.guardianId, (expired.payload as { dedupFingerprints?: string[] }).dedupFingerprints)
    .catch((releaseErr) => console.error('[intakeConfirmation] releasing duplicate marks failed after the expiry notice:', releaseErr));
  console.log('[intakeConfirmation] held intake expired with no child chosen. Nothing was stored; parent notified.');
  return 'sent';
}
