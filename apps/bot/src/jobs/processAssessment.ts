import {
  StorageFactory,
  VisionFactory,
  MessagingFactory,
  DubLinkAdapter
} from '@hex-aim/adapters';
import {
  CanonicalDeduplicator,
  AdaptiveSprintCompiler,
  SocraticGuideCompiler,
  PdfPackCompiler,
  SettingsManager,
  CurriculumTaxonomyService
} from '@hex-aim/core';
import type {
  CognitiveGap,
  StudentNeuroProfile,
  Student
} from '@hex-aim/types';
import { decideIntakeIdentity, displayNameAt, getStudentRegistry, studentIdAt, type IntakeRejectCode } from '@hex-aim/core';
import { QueueFactory } from '@hex-aim/adapters';
import { randomBytes } from 'node:crypto';
import type { IVisionExtractionPort } from '@hex-aim/types';
import { getChatLanguage } from '../chatLanguage.js';
import { pendingIntakeStore, redactBotToken, releaseHeldFingerprints, restoreBotToken } from './pendingIntakeStore.js';
import { confirmationKeyboard } from '../keyboards.js';
import { intakeCopy } from './intakeCopy.js';
import { publicUrl } from '../publicUrl.js';
import { escapeTelegramHtml } from '../telegramHtml.js';
import { imageToDataUri } from '@hex-aim/adapters';

/** Neutral profile for a registry entry with no clinical detail. The sprint duration comes from settings, not code. */
function neutralNeuroProfile(): StudentNeuroProfile {
  return {
    hasAdhdTraits: false,
    hasDyslexiaTraits: false,
    workingMemoryCapacity: 'standard',
    optimalSprintDurationMins: SettingsManager.getInstance().get<number>('sprint.default_duration_mins'),
  };
}

type IntakeExtraction = Awaited<ReturnType<IVisionExtractionPort['extractAssessment']>>;

export interface ProcessAssessmentPayload {
  studentId?: string;
  guardianId?: string;
  confirmedStudentId?: string; // set by the confirmation buttons: the parent's choice of child
  precomputedExtraction?: IntakeExtraction;
  dedupFingerprints?: string[]; // one per image, aligned with imageUrls: released if the intake is never stored // a held intake reuses the vision read taken at hold time (Telegram file URLs expire in about an hour)
  chatId: string;
  imageUrls: string[];
  subjectId?: string;
  yearGroup?: string;
  termWeek?: number;
  schoolId?: string;
  skipMenu?: boolean;
  autoCompileSprint?: boolean;
}

/** Raised when an intake names no registered student. The intake is rejected before any write. */
export class UnresolvedStudentError extends Error {
  constructor(reason: string) {
    super(`Intake rejected, student not resolved: ${reason}`);
    this.name = 'UnresolvedStudentError';
  }
}

/** Explicit reply to the parent when an intake cannot be matched to a registered student. Names are never echoed. */
export const UNRESOLVED_STUDENT_REPLY =
  `⚠️ <b>Intake not saved:</b> this worksheet could not be matched to a registered student, so nothing was stored.\n` +
  `Please resend the pages with the student's name written on the first page, ` +
  `or use <code>/edit [name] Week [N]</code> with a registered name.`;

/**
 * Sends once, and once more after delayMs if the first attempt fails. The second failure is thrown.
 * Use only after the outcome is committed: a retry must never repeat a write.
 */
export async function sendOnceMoreOnFailure<T>(send: () => Promise<T>, label: string, delayMs: number): Promise<T> {
  try {
    return await send();
  } catch (firstErr) {
    console.error(`[processAssessment] the ${label} send failed; retrying once after ${delayMs} ms:`, firstErr);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return send();
  }
}

/** Setup of a held intake failed. The parent has been told and the hold removed: a permanent outcome, not a retry. */
export class IntakeSetupFailedError extends UnresolvedStudentError {
  constructor() {
    super('setup_failed');
    this.name = 'IntakeSetupFailedError';
  }
}

/** Raised after the parent is asked which child a worksheet belongs to. Nothing is stored until they confirm. */
export class IntakeAwaitingConfirmationError extends UnresolvedStudentError {
  constructor(public readonly token: string) {
    super('awaiting_confirmation');
    this.name = 'IntakeAwaitingConfirmationError';
  }
}

/**
 * The worksheet was saved, then a later delivery step failed (scorecard, sprint, or guide). Retrying the whole
 * intake would file it again under the chosen child, so callers must not restore the held intake for this error.
 */
export class CommittedDeliveryError extends Error {
  constructor(cause: unknown, readonly chatId: string) {
    super(`Assessment saved, but delivery failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'CommittedDeliveryError';
  }
}

/**
 * Holds the intake until the parent picks a child. Nothing is stored yet. The record keeps no bot token
 * (redacted), expires after intake.confirm.ttl_seconds, and two QStash jobs follow it up: a reminder, and
 * the expiry notice. If setup fails, the held record is removed so nothing lingers silently.
 */
async function requestIntakeConfirmation(payload: ProcessAssessmentPayload, allowedStudentIds: string[], extraction: IntakeExtraction): Promise<never> {
  const rawStorage = StorageFactory.getStorage();
  const messaging = MessagingFactory.getMessaging();
  const settings = SettingsManager.getInstance();
  const token = randomBytes(16).toString('base64url'); // 128 bits; callback_data stays under Telegram's 64-byte limit
  const ttlSeconds = settings.get<number>('intake.confirm.ttl_seconds');
  const reminderSeconds = settings.get<number>('intake.confirm.reminder_seconds');
  const graceSeconds = settings.get<number>('intake.confirm.grace_seconds');
  const botToken = settings.get<string>('TELEGRAM_BOT_TOKEN', '');
  const createdAt = new Date();
  // Absolute deadline. A restored hold gets a new one, so the original expiry job cannot end it early.
  const expiresAt = new Date(createdAt.getTime() + ttlSeconds * 1000).toISOString();
  let lang: Parameters<typeof intakeCopy>[0] = 'en';
  let storage: ReturnType<typeof pendingIntakeStore> | undefined;

  try {
    storage = pendingIntakeStore(rawStorage);
    lang = await getChatLanguage(storage, payload.chatId);
    const copy = intakeCopy(lang);
    await storage.savePendingIntake({
      token,
      chatId: payload.chatId,
      guardianId: payload.guardianId ?? '',
      allowedStudentIds,
      payload: { ...payload, imageUrls: payload.imageUrls.map((url) => redactBotToken(url, botToken)), precomputedExtraction: extraction } as unknown as Record<string, unknown>,
      createdAt: createdAt.toISOString(),
      expiresAt,
    }, ttlSeconds + graceSeconds);
    const queue = QueueFactory.getQueue();
    await queue.enqueueJob('intake-reminder', { token, chatId: payload.chatId }, reminderSeconds);
    await queue.enqueueJob('intake-expire', { token, chatId: payload.chatId }, ttlSeconds);
    await messaging.sendMessage(
      payload.chatId,
      copy.ask,
      undefined,
      confirmationKeyboard(token, allowedStudentIds, lang, copy.cancel),
    );
  } catch (err) {
    // Setup failed: remove any partial hold, free the photos for a resend, and tell the parent once.
    // Each cleanup step is logged on failure, and none of them hides the original error.
    if (storage) {
      await storage.claimPendingIntake(token)
        .catch((cleanupErr) => console.error('[processAssessment] held-intake cleanup failed:', cleanupErr));
    }
    await releaseHeldFingerprints(rawStorage, payload.guardianId ?? '', payload.dedupFingerprints)
      .catch((releaseErr) => console.error('[processAssessment] releasing duplicate marks failed:', releaseErr));
    await messaging.sendMessage(payload.chatId, intakeCopy(lang).setupFailed)
      .catch((sendErr) => console.error('[processAssessment] setup-failed notice not delivered:', sendErr));
    console.error('[processAssessment] could not set up the held intake; it was removed. Nothing was stored.', err);
    throw new IntakeSetupFailedError();
  }
  console.log(`[processAssessment] intake held for parent confirmation (${allowedStudentIds.length} children on this account). Nothing was stored.`);
  throw new IntakeAwaitingConfirmationError(token);
}

/** Reply per rejection code. Names are never echoed; each reply says what the parent should do next. */
export const INTAKE_REJECT_REPLIES: Record<IntakeRejectCode, string> = {
  no_name: UNRESOLVED_STUDENT_REPLY,
  unregistered_name: UNRESOLVED_STUDENT_REPLY,
  ambiguous_name: UNRESOLVED_STUDENT_REPLY,
  low_confidence:
    `⚠️ <b>Intake not saved:</b> the name on the first page could not be read clearly.\n` +
    `Please resend a clearer photo of the first page, with the full first and last name written.`,
  first_name_only:
    `⚠️ <b>Intake not saved:</b> only a first name was read.\n` +
    `Please write the full first and last name on the first page and resend.`,
  // Same generic reply as an unregistered name, so a non-guardian cannot learn which names are registered.
  not_guardian: UNRESOLVED_STUDENT_REPLY,
};

async function rejectUnresolvedIntake(chatId: string, code: IntakeRejectCode): Promise<never> {
  console.error(`[processAssessment] intake rejected (${code}). Nothing was stored.`);
  // The rejection is logged either way. A failed reply must not hide it behind a different error.
  await MessagingFactory.getMessaging().sendMessage(chatId, INTAKE_REJECT_REPLIES[code])
    .catch((sendErr) => console.error(`[processAssessment] the rejection reply (${code}) was not delivered:`, sendErr));
  throw new UnresolvedStudentError(code);
}

/**
 * Resolves the student an intake belongs to. Identity is decided by decideIntakeIdentity (confidence gate,
 * registry match, guardian check) using thresholds from the settings registry. There is no default child.
 */
async function resolveIntakeStudent(
  payload: ProcessAssessmentPayload,
  extraction: IntakeExtraction,
): Promise<string> {
  const settings = SettingsManager.getInstance();
  const decision = decideIntakeIdentity(
    {
      handwrittenName: extraction.detectedStudentName,
      handwrittenConfidence: extraction.detectedStudentNameConfidence,
      callerStudentId: payload.studentId,
      guardianId: payload.guardianId,
      confirmedStudentId: payload.confirmedStudentId,
    },
    {
      minConfidence: settings.get<number>('intake.identity.min_confidence'),
      firstNameMinConfidence: settings.get<number>('intake.identity.first_name_min_confidence'),
    },
    getStudentRegistry(),
  );
  if (decision.kind === 'reject') {
    // The parent must still be told why, even if freeing the photos for a resend fails.
    await releaseHeldFingerprints(StorageFactory.getStorage(), payload.guardianId ?? '', payload.dedupFingerprints)
      .catch((releaseErr) => console.error('[processAssessment] releasing duplicate marks after a rejected intake failed:', releaseErr));
    return rejectUnresolvedIntake(payload.chatId, decision.code);
  }
  if (decision.kind === 'confirm') return requestIntakeConfirmation(payload, decision.allowedStudentIds, extraction);
  return decision.studentId;
}

export interface CompileSprintOptions {
  studentId: string;
  guardianId?: string;
  chatId: string;
  subjectId?: string;
  termWeek?: number;
  schoolId?: string;
}

/**
 * Stage 2 Execution: Compiles and delivers 4-Page Student Sprint & Parent Guide
 */
export async function compileAndDeliverSprint(options: CompileSprintOptions): Promise<{
  sprintId: string;
  guideId: string;
}> {
  const storage = StorageFactory.getStorage();
  const messaging = MessagingFactory.getMessaging();
  const settings = SettingsManager.getInstance();

  // Profile fallback comes from the private registry entry (clinical detail is never in code). Unknown IDs throw.
  const entry = getStudentRegistry().get(options.studentId);
  const student = await storage.getStudent(options.studentId) || {
    id: options.studentId,
    name: entry.displayName,
    schoolId: options.schoolId || settings.get<string>('curriculum.default_school'),
    yearGroup: settings.get<string>('curriculum.default_year_group'),
    curriculumTrack: entry.curriculumTrack ?? settings.get<string>('curriculum.default_track') as 'british' | 'american',
    neuroProfile: entry.neuroProfile ?? neutralNeuroProfile(),
  } as Student;

  const subjectId = (options.subjectId || settings.get<string>('curriculum.default_subject')).toLowerCase();
  const week = options.termWeek || settings.get<number>('curriculum.default_term_week');
  const guardian = options.guardianId ? await storage.getGuardian(options.guardianId) : null;

  const existingGaps = await storage.getStudentGaps(options.studentId);
  const targetGaps = existingGaps.filter(g => g.status === 'active_priority').slice(0, 4);

  const sprint = AdaptiveSprintCompiler.compile(student, targetGaps, {
    subjectTitle: subjectId.toUpperCase(),
    sprintNumber: week,
  });
  const sprintPdfBytes = await PdfPackCompiler.compileSprintPdf(student, targetGaps, {
    subjectTitle: subjectId.toUpperCase(),
    week,
  });
  sprint.pdfBuffer = sprintPdfBytes;
  await storage.saveRemediationSprint(sprint);

  const guide = SocraticGuideCompiler.compile(student, targetGaps, guardian || undefined);
  const guidePdfBytes = await PdfPackCompiler.compileGuidePdf(student, targetGaps, guardian || undefined, {
    subjectTitle: subjectId.toUpperCase(),
    week,
  });
  guide.pdfBuffer = guidePdfBytes;
  await storage.saveCoachingGuide(guide);

  const rawSprintUrl = publicUrl(`/sprint/preview?id=${sprint.id}`);
  const rawGuideUrl = publicUrl(`/guide/preview?id=${guide.id}`);

  const dub = new DubLinkAdapter();
  const sprintUrl = await dub.createShortLink(rawSprintUrl);
  const guideUrl = await dub.createShortLink(rawGuideUrl);

  await messaging.deliverRemediationPacks(options.chatId, {
    studentPackHtml: sprintUrl,
    studentPackPdf: sprintPdfBytes,
    coachingGuideHtml: guideUrl,
    coachingGuidePdf: guidePdfBytes,
    summaryUrl: publicUrl(''),
    studentName: student.name,
    subject: subjectId,
    week,
  });

  return { sprintId: sprint.id, guideId: guide.id };
}

export async function processAssessmentJob(payload: ProcessAssessmentPayload): Promise<{
  sprintId?: string;
  guideId?: string;
  studentId: string;
  subjectId: string;
  score: { raw: number; total: number; percentage: number };
}> {
  const storage = StorageFactory.getStorage();
  const vision = VisionFactory.getVision();
  const messaging = MessagingFactory.getMessaging();
  const settings = SettingsManager.getInstance();

  const defaultSchool = settings.get<string>('curriculum.default_school');
  const defaultYearGroup = settings.get<string>('curriculum.default_year_group');
  const defaultTermWeek = settings.get<number>('curriculum.default_term_week');

  const schoolId = payload.schoolId || defaultSchool;

  // 1. Run Vision Extraction (OpenRouter AI Multimodal)
  const extraction = payload.precomputedExtraction ?? await vision.extractAssessment(payload.imageUrls.map((url) => restoreBotToken(url, settings.get<string>('TELEGRAM_BOT_TOKEN', ''))), {
    studentId: payload.studentId ?? '',
    subjectId: payload.subjectId || 'auto',
    yearGroup: payload.yearGroup || defaultYearGroup,
  });

  // 2. Student resolution: registry only (ADR-001 / ADR-006). No default child; unresolved intake is rejected before any write.
  const resolvedStudentId = await resolveIntakeStudent(payload, extraction);
  const registry = getStudentRegistry();

  const resolvedSubjectId = (extraction.detectedSubject || payload.subjectId || settings.get<string>('curriculum.default_subject')).toLowerCase();
  const resolvedWeek = (typeof extraction.detectedWeek === 'number' && extraction.detectedWeek > 0)
    ? extraction.detectedWeek
    : (payload.termWeek || defaultTermWeek);
  const resolvedYearGroup = extraction.detectedYearGroup || payload.yearGroup || defaultYearGroup;

  console.log(`[processAssessment] Classified assessment: Student=${resolvedStudentId}, Subject=${resolvedSubjectId}, Week=${resolvedWeek}`);

  // Fetch or construct student profile
  let student = await storage.getStudent(resolvedStudentId);
  if (!student) {
    const entry = registry.get(resolvedStudentId);
    student = {
      id: resolvedStudentId,
      name: entry.displayName,
      schoolId,
      yearGroup: resolvedYearGroup,
      curriculumTrack: entry.curriculumTrack ?? settings.get<string>('curriculum.default_track') as 'british' | 'american',
      neuroProfile: entry.neuroProfile ?? neutralNeuroProfile(),
    } as Student;
  }

  const percentage = Math.round((extraction.rawScore / Math.max(1, extraction.totalScore)) * 100);

  // 3. Check for Duplicate Assessment / Practice Run
  const priorAssessments = await storage.getStudentAssessments(resolvedStudentId, resolvedSubjectId);
  const isDuplicateMilestone = priorAssessments.some(a => 
    a.termWeek === resolvedWeek && (a.rawScore === extraction.rawScore || Math.abs(a.percentage - percentage) < 3)
  );

  const dedupContext = {
    schoolId,
    yearGroup: resolvedYearGroup,
    subjectId: resolvedSubjectId,
    termWeek: resolvedWeek,
  };

  let existingMaster = storage.findCanonicalMaster
    ? await storage.findCanonicalMaster(schoolId, resolvedYearGroup, resolvedSubjectId, resolvedWeek)
    : null;

  const { master, isNewMaster, submission, delta } = CanonicalDeduplicator.processSubmission(
    existingMaster,
    dedupContext,
    {
      studentId: resolvedStudentId,
      guardianId: payload.guardianId,
      rawScore: extraction.rawScore,
      totalScore: extraction.totalScore,
      percentage,
      items: extraction.items,
      // Stored without the bot token: Telegram file URLs carry it in the path. Nothing reads these URLs for display.
      sourceImageUrls: payload.imageUrls.map((url) => redactBotToken(url, settings.get<string>('TELEGRAM_BOT_TOKEN', ''))),
    }
  );

  if (isNewMaster && storage.saveCanonicalMaster) {
    await storage.saveCanonicalMaster(master);
    console.log(`[processAssessment] Registered new Canonical Master: ${master.id} with ${master.schemaQuestions.length} question schemas`);
  } else if (delta) {
    console.log(`[processAssessment] Reused Canonical Master: ${master.id}. Student delta coverage: ${delta.coveragePct}% (${delta.matchedQuestionCount}/${master.schemaQuestions.length})`);
  }

  // The assessment write is the commit point. A failure before it is an ordinary failure (the hold is restored).
  await storage.saveAssessment(submission);

  // Committed from here on. A failure in the gap ledger or delivery must not re-open the child choice.
  try {
    // 4. Update Cognitive Gap Ledger
    let targetGaps: CognitiveGap[] = [];
    const existingGaps = await storage.getStudentGaps(resolvedStudentId);

    if (!isDuplicateMilestone) {
      const gapMap = new Map<string, CognitiveGap>();
      for (const g of existingGaps) {
        gapMap.set(g.conceptCode, g);
      }

      const nowStr = new Date().toISOString().split('T')[0]!;

      for (const item of extraction.items) {
        if (item.status === 'fail' && item.errorClass) {
          const existing = gapMap.get(item.conceptCode);
          if (existing) {
            existing.lastObservedDate = nowStr;
            existing.recurrenceCount += 1;
            existing.status = 'active_priority';
          } else {
            gapMap.set(item.conceptCode, {
              id: `gap_${resolvedStudentId}_${item.conceptCode}_${Date.now()}`,
              studentId: resolvedStudentId,
              conceptCode: item.conceptCode,
              errorClass: item.errorClass,
              description: `Identified error ${item.errorClass} in Question ${item.qNum}`,
              firstObservedDate: nowStr,
              lastObservedDate: nowStr,
              recurrenceCount: 1,
              status: 'active_priority',
              socraticHint: 'Guide the student through socratic prompt questions.',
            });
          }
        } else if (item.status === 'pass') {
          const existing = gapMap.get(item.conceptCode);
          if (existing && existing.status === 'active_priority') {
            existing.status = 'progressing';
          }
        }
      }

      const updatedGaps = Array.from(gapMap.values());
      await storage.saveStudentGaps(resolvedStudentId, updatedGaps);
      targetGaps = updatedGaps.filter(g => g.status === 'active_priority');
    } else {
      targetGaps = existingGaps.filter(g => g.status === 'active_priority');
      if (targetGaps.length === 0) {
        targetGaps = existingGaps.slice(0, 3);
      }
    }

    // 5. STAGE 1: Diagnostic Scorecard & Progress Snapshot
    const shouldAutoCompile = payload.autoCompileSprint || settings.get<boolean>('sprint.auto_deliver', false);

    if (!shouldAutoCompile && payload.imageUrls.length > 0) {
      const passedCount = extraction.items.filter(i => i.status === 'pass').length;
      const gapItems = extraction.items.filter(i => i.status === 'fail');
      const taxonomy = CurriculumTaxonomyService.getInstance();
      const subjectDisplayName = taxonomy.getSubjectDisplayName(resolvedSubjectId);

      const gapDetails = gapItems.slice(0, 3).map(g => 
        `• <b>Q${escapeTelegramHtml(g.qNum)}:</b> <code>${escapeTelegramHtml(g.errorClass || 'MISCONCEPTION')}</code> — <i>${escapeTelegramHtml(g.cognitiveFactor || 'Review recommended')}</i>`
      ).join('\n') || '• <i>Zero critical misconceptions detected. Core concepts mastered!</i>';

      const scorecardText = 
        `📊 <b>Assessment Diagnostic Scorecard: ${escapeTelegramHtml(student.name)}</b>\n` +
        `📚 <b>Subject:</b> ${escapeTelegramHtml(subjectDisplayName)} • <b>Week ${resolvedWeek}</b>\n\n` +
        `<pre>\n` +
        `Metric         │ Result       │ Status\n` +
        `───────────────┼──────────────┼──────────\n` +
        `Score          │ ${extraction.rawScore} / ${extraction.totalScore}        │ ${percentage}%\n` +
        `Mastered Items │ ${passedCount} items      │ 🟢 Pass\n` +
        `Focus Gaps     │ ${gapItems.length} items      │ ${gapItems.length > 0 ? '🟠 Active' : '🟢 None'}\n` +
        `</pre>\n\n` +
        `🔍 <b>Key Misconceptions & Focus:</b>\n` +
        `${gapDetails}\n\n` +
        `📈 <b>Mastery Progress:</b>\n` +
        `• Logged to ${escapeTelegramHtml(student.name)}'s continuous learning ledger.\n` +
        `• Total active priority gaps: <b>${targetGaps.length}</b>.\n\n` +
        `<i>Would you like to compile tonight's tailored 4-page sprint pack now?</i>`;

      const inlineKeyboard = {
        inline_keyboard: [
          [
            { text: '🚀 Generate Follow-up Sprint Now', callback_data: `gen_sprint:${resolvedStudentId}:${resolvedSubjectId}:${resolvedWeek}` },
            { text: '⏱️ Save to Portfolio / Later', callback_data: `save_portfolio:${resolvedStudentId}:${resolvedSubjectId}:${resolvedWeek}` }
          ],
          [
            { text: '📱 Open AIM Console', web_app: { url: publicUrl('') } },
            { text: '↩️ Return to Menu', callback_data: 'open_main_menu' }
          ]
        ]
      };

      // One retry, after a short wait, for a transient send failure. The worksheet is already saved at this point,
      // so a second failure is thrown and reported as a delivery failure. It is never a reason to file again.
      await sendOnceMoreOnFailure(
        () => messaging.sendMessage(payload.chatId, scorecardText, undefined, inlineKeyboard),
        'scorecard',
        settings.get<number>('intake.send_retry_delay_ms'),
      );

      return {
        studentId: resolvedStudentId,
        subjectId: resolvedSubjectId,
        score: {
          raw: extraction.rawScore,
          total: extraction.totalScore,
          percentage,
        },
      };
    }

    // 6. STAGE 2: Compile & Deliver Sprint and Parent Guide
    const compiled = await compileAndDeliverSprint({
      studentId: resolvedStudentId,
      guardianId: payload.guardianId,
      chatId: payload.chatId,
      subjectId: resolvedSubjectId,
      termWeek: resolvedWeek,
      schoolId,
    });

    return {
      sprintId: compiled.sprintId,
      guideId: compiled.guideId,
      studentId: resolvedStudentId,
      subjectId: resolvedSubjectId,
      score: {
        raw: extraction.rawScore,
        total: extraction.totalScore,
        percentage,
      },
    };
  } catch (err) {
    // Everything from here on runs after the assessment was saved. A failure is not a reason to re-open the child choice.
    throw new CommittedDeliveryError(err, payload.chatId);
  }
}

export async function processBatchAssessmentJob(payload: {
  chatId: string;
  guardianId: string;
  imageUrls: string[];
  dedupFingerprints?: string[];
  schoolId?: string;
}): Promise<void> {
  const messaging = MessagingFactory.getMessaging();
  const totalCount = payload.imageUrls.length;
  const fingerprintByUrl = new Map(payload.imageUrls.map((url, i) => [url, payload.dedupFingerprints?.[i] ?? ''] as const));

  let slot1Images: string[] = [];
  let slot2Images: string[] = [];
  let slot1Status = 'Partially Attempted';
  let slot2Status = 'Fully Attempted';
  let detectedBatchSubject: string | undefined = undefined;
  let detectedBatchWeek: number | undefined = undefined;

  // 1. Run AI Partitioning if multiple images are present
  if (totalCount >= 2) {
    const settings = SettingsManager.getInstance();
    const routing = settings.getOpenRouterRoutingConfig();
    const apiKey = settings.get<string>('ai.openrouter.api_key', settings.get<string>('OPENROUTER_API_KEY', ''));
    const model = routing.primaryModel;

    if (apiKey) {
      try {
        const contentParts: any[] = [
          {
            type: 'text',
            text: `You are an expert curriculum evaluator analyzing ${totalCount} worksheet page photos for primary school students.
CRITICAL CONTEXT:
- Identify the subject from the page contents based on curriculum rules (science, maths, english, arabic, humanities).
- Inspect the student name header written on each page, handwriting style, and question sequence to partition the pages between students (e.g. ${displayNameAt(1)} vs ${displayNameAt(2)}).
slot1PageIndices lists the pages of ${displayNameAt(1)}; slot2PageIndices lists the pages of ${displayNameAt(2)}.
Return strict JSON matching this schema:
{
  "slot1PageIndices": number[],
  "slot2PageIndices": number[],
  "detectedSubject": string,
  "detectedWeek": number | null,
  "slot1AttemptStatus": string,
  "slot2AttemptStatus": string
}`
          }
        ];

        for (let i = 0; i < payload.imageUrls.length; i++) {
          const rawUrl = payload.imageUrls[i] ? restoreBotToken(payload.imageUrls[i] as string, SettingsManager.getInstance().get<string>('TELEGRAM_BOT_TOKEN', '')) : undefined;
          if (!rawUrl) continue;
          const finalUrl = await imageToDataUri(rawUrl, routing.imageFetchTimeoutMs);
          contentParts.push({ type: 'text', text: `PAGE INDEX ${i}:` });
          contentParts.push({ type: 'image_url', image_url: { url: finalUrl } });
        }

        const res = await fetch(routing.chatEndpoint, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': routing.httpReferer,
            'X-Title': routing.appTitle,
          },
          body: JSON.stringify({
            model,
            provider: {
              order: routing.providerOrder,
              ignore: routing.providerIgnore,
              allow_fallbacks: routing.allowFallbacks,
            },
            messages: [{ role: 'user', content: contentParts }],
            temperature: routing.temperature,
            response_format: { type: 'json_object' }
          }),
          signal: AbortSignal.timeout(routing.timeoutMs),
        });

        if (res.ok) {
          const d = await res.json() as any;
          const parsed = JSON.parse(d?.choices?.[0]?.message?.content || '{}');
          if (Array.isArray(parsed.slot1PageIndices) && parsed.slot1PageIndices.length > 0) {
            slot1Images = parsed.slot1PageIndices.map((idx: number) => payload.imageUrls[idx]).filter(Boolean);
          }
          if (Array.isArray(parsed.slot2PageIndices) && parsed.slot2PageIndices.length > 0) {
            slot2Images = parsed.slot2PageIndices.map((idx: number) => payload.imageUrls[idx]).filter(Boolean);
          }
          if (parsed.slot1AttemptStatus) slot1Status = parsed.slot1AttemptStatus;
          if (parsed.slot2AttemptStatus) slot2Status = parsed.slot2AttemptStatus;
          if (parsed.detectedSubject) detectedBatchSubject = parsed.detectedSubject;
          if (typeof parsed.detectedWeek === 'number' && parsed.detectedWeek > 0) detectedBatchWeek = parsed.detectedWeek;
        } else {
          const errText = await res.text();
          settings.logLoudFailure('processBatchAssessmentJob:aiPartition', model, `HTTP ${res.status}: ${errText}`);
        }
      } catch (partErr) {
        settings.logLoudFailure('processBatchAssessmentJob:aiPartition', model, partErr);
      }
    }
  }

  // Pages the AI assigned to neither child are not stored. Say so, and release their marks so a resend works.
  const unassignedUrls = payload.imageUrls.filter((url) => !slot1Images.includes(url) && !slot2Images.includes(url));
  if (unassignedUrls.length > 0) {
    console.error(`[processBatchAssessmentJob] ${unassignedUrls.length} page(s) not assigned to a registered student. They were not stored.`);
    const unassignedLang = await getChatLanguage(StorageFactory.getStorage(), payload.chatId);
    await messaging.sendMessage(payload.chatId, intakeCopy(unassignedLang).unassignedPages(unassignedUrls.length));
    await releaseHeldFingerprints(StorageFactory.getStorage(), payload.guardianId ?? '', unassignedUrls.map((url) => fingerprintByUrl.get(url) ?? ''))
      .catch((releaseErr) => console.error('[processBatchAssessmentJob] releasing marks for unassigned pages failed:', releaseErr));
  }

  // No default child and no guessing: when the AI partition assigns no page to a registered student, the batch is rejected.
  if (slot1Images.length === 0 && slot2Images.length === 0) {
    console.error(`[processBatchAssessmentJob] Batch of ${totalCount} page(s) not partitioned to a registered student. Nothing was stored.`);
    await messaging.sendMessage(payload.chatId, UNRESOLVED_STUDENT_REPLY);
    await releaseHeldFingerprints(StorageFactory.getStorage(), payload.guardianId ?? '', payload.dedupFingerprints);
    return;
  }

  const batchSettings = SettingsManager.getInstance();
  const defaultSubject = batchSettings.get<string>('curriculum.default_subject');
  const defaultWeek = batchSettings.get<number>('curriculum.default_term_week');

  const batchSubject = (detectedBatchSubject || defaultSubject).toLowerCase();
  const batchWeek = detectedBatchWeek || defaultWeek;

  // 2. Deliver exactly ONE consolidated monospace intake table
  if (messaging.sendBatchIntakeSummary) {
    const studentsSummary = [];
    if (slot1Images.length > 0) {
      studentsSummary.push({
        name: displayNameAt(1),
        subject: batchSubject,
        week: batchWeek,
        pageCount: slot1Images.length,
        isPractice: true,
        statusDescription: slot1Status,
      });
    }
    if (slot2Images.length > 0) {
      studentsSummary.push({
        name: displayNameAt(2),
        subject: batchSubject,
        week: batchWeek,
        pageCount: slot2Images.length,
        isPractice: true,
        statusDescription: slot2Status,
      });
    }

    await messaging.sendBatchIntakeSummary(payload.chatId, {
      totalPhotos: totalCount,
      students: studentsSummary,
    });
  }

  // 3. Deliver Student A's Printable Sprint Pack & Parent Guide
  // A slot that is held for confirmation or rejected has already messaged the parent. The other child's slot still runs.
  // A failed child is reported, and the other child is still processed. The first real failure is rethrown at the end.
  let firstSlotError: unknown = null;
  const runSlot = async (run: () => Promise<unknown>): Promise<void> => {
    try {
      await run();
    } catch (err) {
      if (err instanceof UnresolvedStudentError) return;
      console.error('[processBatchAssessmentJob] a child slot failed; the other child is still processed:', err);
      firstSlotError ??= err;
    }
  };

  if (slot1Images.length > 0) {
    await runSlot(() => processAssessmentJob({
      chatId: payload.chatId,
      guardianId: payload.guardianId,
      imageUrls: slot1Images,
      dedupFingerprints: slot1Images.map((url) => fingerprintByUrl.get(url) ?? ''),
      studentId: studentIdAt(1),
      subjectId: batchSubject,
      termWeek: batchWeek,
      skipMenu: slot2Images.length > 0, // only show menu after slot 2
    }));
  }

  // 4. Deliver Student B's Printable Sprint Pack & Parent Guide
  if (slot2Images.length > 0) {
    await runSlot(() => processAssessmentJob({
      chatId: payload.chatId,
      guardianId: payload.guardianId,
      imageUrls: slot2Images,
      dedupFingerprints: slot2Images.map((url) => fingerprintByUrl.get(url) ?? ''),
      studentId: studentIdAt(2),
      subjectId: batchSubject,
      termWeek: batchWeek,
      skipMenu: false, // show menu at conclusion of entire batch!
    }));
  }

  if (firstSlotError) throw firstSlotError;
}
