import {
  StorageFactory,
  VisionFactory,
  MessagingFactory,
  DubLinkAdapter,
  resolveImageMime
} from '@hex-aim/adapters';
import {
  CanonicalDeduplicator,
  IntakeDeduplicator,
  AdaptiveSprintCompiler,
  SocraticGuideCompiler,
  PdfPackCompiler,
  SettingsManager,
  CurriculumTaxonomyService
} from '@hex-aim/core';
import type {
  CognitiveGap,
  Student
} from '@hex-aim/types';

/**
 * Family message sent when a page's child cannot be identified. Single source for this copy:
 * there is no copy table on master yet, so it lives here. Move it to the copy table with the
 * attribution flow.
 */
export const UNREADABLE_CHILD_RESEND_MESSAGE =
  "We could not read the child's name on this page, so nothing was recorded. Please resend the page with the name clearly visible.";

/**
 * Family message sent when a multi-page batch could not be sorted by child (the partition step was
 * unavailable or failed). The names may be perfectly legible, so this copy does not blame the page.
 */
export const BATCH_UNSORTED_RESEND_MESSAGE =
  "We could not sort these pages by child just now, so nothing was recorded. Please send each child's pages separately, with the name clearly visible.";

/** Why a page or batch was not attributed. Logged; never shown to the family. */
export type UnassignedReason = 'name_unreadable' | 'partition_unavailable';

/**
 * Result of processing one assessment.
 * `unassigned` means the child's name could not be read and no studentId was given.
 * Nothing was written to any child's record; the family was asked to resend.
 */
export type ProcessAssessmentResult =
  | { status: 'unassigned' }
  | {
      status: 'assigned';
      sprintId?: string;
      guideId?: string;
      studentId: string;
      subjectId: string;
      score: { raw: number; total: number; percentage: number };
    };

/**
 * Rejects pages with no attributable child: logs the named reason and sends the family one resend
 * message. Writes no record for any child. The log carries no chat or guardian identifier.
 * A failed send propagates, so the caller (and QStash) can retry the delivery.
 */
export async function rejectUnreadableChild(
  messaging: { sendMessage(chatId: string, text: string): Promise<unknown> },
  chatId: string,
  pageCount: number,
  reason: UnassignedReason = 'name_unreadable'
): Promise<void> {
  console.error(`[UnreadableChildError] ${pageCount} page(s) rejected (${reason}): no child could be attributed and no studentId was given. Nothing recorded.`);
  await messaging.sendMessage(
    chatId,
    reason === 'partition_unavailable' ? BATCH_UNSORTED_RESEND_MESSAGE : UNREADABLE_CHILD_RESEND_MESSAGE
  );
}

/**
 * The intake gate records each upload before the job runs, so a page rejected for resend would be
 * stopped as a duplicate (and could add a strike) when the family sends the same file again.
 * Forget those uploads first. A failure here is logged and never blocks the resend message.
 * uploadsRecordedBefore is when the batch was handed to this job: only records made at or before it are
 * forgotten, so a late or retried job can't erase the record of a resend that has since succeeded.
 * Payloads queued before this field existed carry no cutoff; nothing is forgotten for them, because the
 * time a retry runs could be later than a resend and would erase it. Each forget is bounded by
 * RELEASE_TIMEOUT_MS so a stalled store can't hold back the resend message.
 */
export const RELEASE_TIMEOUT_MS = 5_000;

export async function releaseRejectedUploads(
  storage: { forgetFileHash(guardianId: string, hash: string, recordedNotAfter?: string): Promise<boolean> },
  guardianId: string | undefined,
  fileUniqueIds: Array<string | undefined>,
  uploadsRecordedBefore?: string,
): Promise<number> {
  if (!guardianId) return 0;
  if (!uploadsRecordedBefore) {
    if (fileUniqueIds.some((id) => id && id.trim())) {
      console.warn('[UnreadableChildError] job has no upload cutoff (queued by an older version); rejected uploads stay recorded');
    }
    return 0;
  }
  // All pages are released together under one deadline, so a batch waits at most RELEASE_TIMEOUT_MS in total.
  const ids = fileUniqueIds.filter((id): id is string => Boolean(id && id.trim()));
  if (ids.length === 0) return 0;
  const attempts = ids.map((id) =>
    storage.forgetFileHash(guardianId, IntakeDeduplicator.computeFingerprint(id), uploadsRecordedBefore).then(
      (forgotten) => forgotten,
      (err) => {
        console.warn('[UnreadableChildError] could not release a rejected upload for resend:', err);
        return false;
      },
    ),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), RELEASE_TIMEOUT_MS);
  });
  try {
    const outcome = await Promise.race([Promise.all(attempts), deadline]);
    if (outcome === 'timeout') {
      console.warn(`[UnreadableChildError] releasing rejected uploads got no answer within ${RELEASE_TIMEOUT_MS} ms; sending the resend message anyway`);
      return 0;
    }
    return outcome.filter(Boolean).length;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Turns the vision adapter's detected name into a student id, or null when no child can be named.
 * Whitespace-only names and the adapters' synthesised placeholders ("Student-<studentId>", including
 * "Student-auto") are not readings of the page, so they do not count as a detected name.
 */
export function classifyDetectedName(detectedName: string | undefined, payloadStudentId: string | undefined): string | null {
  const lower = (detectedName ?? '').trim().toLowerCase();
  // The job falls back to 'auto' when no studentId is sent, so "Student-auto" is a placeholder then too.
  const placeholder = `student-${payloadStudentId?.trim().toLowerCase() || 'auto'}`;
  if (lower && lower !== placeholder) {
    if (lower.includes('maya')) return 'maya';
    if (lower.includes('lara')) return 'lara';
    return lower.replace(/\s+/g, '_');
  }
  const explicit = payloadStudentId?.trim().toLowerCase();
  if (explicit && explicit !== 'auto') return explicit;
  return null;
}

export interface ProcessAssessmentPayload {
  studentId?: string;
  guardianId?: string;
  chatId: string;
  imageUrls: string[];
  /** Telegram file_unique_id of each image, in imageUrls order; lets a rejected page be resent. */
  fileUniqueIds?: string[];
  /** ISO time the batch was handed over; a rejection forgets only upload records made at or before it. */
  uploadsRecordedBefore?: string;
  subjectId?: string;
  yearGroup?: string;
  termWeek?: number;
  schoolId?: string;
  skipMenu?: boolean;
  autoCompileSprint?: boolean;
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

  const student = await storage.getStudent(options.studentId) || {
    id: options.studentId,
    name: options.studentId.charAt(0).toUpperCase() + options.studentId.slice(1),
    schoolId: options.schoolId || settings.get<string>('curriculum.default_school', 'asten-college'),
    yearGroup: settings.get<string>('curriculum.default_year_group', 'Y4'),
    curriculumTrack: 'british' as const,
    neuroProfile: {
      hasAdhdTraits: true,
      hasDyslexiaTraits: true,
      workingMemoryCapacity: 'vulnerable_under_time_pressure',
      optimalSprintDurationMins: 8,
    },
  } as Student;

  const subjectId = (options.subjectId || settings.get<string>('curriculum.default_subject', 'science')).toLowerCase();
  const week = options.termWeek || settings.get<number>('curriculum.default_term_week', 8);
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

  const rawSprintUrl = `https://aim.getvintel.com/sprint/preview?id=${sprint.id}`;
  const rawGuideUrl = `https://aim.getvintel.com/guide/preview?id=${guide.id}`;

  const dub = new DubLinkAdapter();
  const sprintUrl = await dub.createShortLink(rawSprintUrl);
  const guideUrl = await dub.createShortLink(rawGuideUrl);

  await messaging.deliverRemediationPacks(options.chatId, {
    studentPackHtml: sprintUrl,
    studentPackPdf: sprintPdfBytes,
    coachingGuideHtml: guideUrl,
    coachingGuidePdf: guidePdfBytes,
    summaryUrl: 'https://aim.getvintel.com',
    studentName: student.name,
    subject: subjectId,
    week,
  });

  return { sprintId: sprint.id, guideId: guide.id };
}

/**
 * Optional hooks for the caller. onSideEffectsStart runs once, after the job's idempotent writes (canonical master
 * and the assessment record, both safe to repeat) and before the first write or message that a retry would repeat.
 * A caller can then tell a failure that is safe to retry from one that left partial results.
 */
export interface ProcessAssessmentHooks {
  onSideEffectsStart?: () => void;
}

export async function processAssessmentJob(payload: ProcessAssessmentPayload, hooks?: ProcessAssessmentHooks): Promise<ProcessAssessmentResult> {
  const storage = StorageFactory.getStorage();
  const vision = VisionFactory.getVision();
  const messaging = MessagingFactory.getMessaging();
  const settings = SettingsManager.getInstance();

  const defaultSchool = settings.get<string>('curriculum.default_school', 'asten-college');
  const defaultYearGroup = settings.get<string>('curriculum.default_year_group', 'Y4');
  const defaultTermWeek = settings.get<number>('curriculum.default_term_week', 8);

  const schoolId = payload.schoolId || defaultSchool;

  // 1. Run Vision Extraction (OpenRouter AI Multimodal)
  const extraction = await vision.extractAssessment(payload.imageUrls, {
    studentId: payload.studentId || 'auto',
    subjectId: payload.subjectId || 'auto',
    yearGroup: payload.yearGroup || defaultYearGroup,
  });

  // 2. Dynamic Classification via SSOT Taxonomy.
  // No default child: an unreadable name with no studentId is held as unassigned, never written to Lara.
  const classifiedStudentId = classifyDetectedName(extraction.detectedStudentName, payload.studentId);

  if (classifiedStudentId === null) {
    await releaseRejectedUploads(storage, payload.guardianId, payload.fileUniqueIds ?? [], payload.uploadsRecordedBefore);
    await rejectUnreadableChild(messaging, payload.chatId, payload.imageUrls.length);
    return { status: 'unassigned' };
  }
  const resolvedStudentId: string = classifiedStudentId;

  const resolvedSubjectId = (extraction.detectedSubject || payload.subjectId || settings.get<string>('curriculum.default_subject', 'science')).toLowerCase();
  const resolvedWeek = (typeof extraction.detectedWeek === 'number' && extraction.detectedWeek > 0)
    ? extraction.detectedWeek
    : (payload.termWeek || defaultTermWeek);
  const resolvedYearGroup = extraction.detectedYearGroup || payload.yearGroup || defaultYearGroup;

  console.log(`[processAssessment] Classified assessment: Student=${resolvedStudentId}, Subject=${resolvedSubjectId}, Week=${resolvedWeek}`);

  // Fetch or construct student profile
  let student = await storage.getStudent(resolvedStudentId);
  if (!student) {
    const isMaya = resolvedStudentId === 'maya';
    student = {
      id: resolvedStudentId,
      name: resolvedStudentId.charAt(0).toUpperCase() + resolvedStudentId.slice(1),
      schoolId,
      yearGroup: resolvedYearGroup,
      curriculumTrack: 'british' as const,
      neuroProfile: {
        hasAdhdTraits: !isMaya,
        hasDyslexiaTraits: !isMaya,
        workingMemoryCapacity: isMaya ? 'standard' : 'vulnerable_under_time_pressure',
        optimalSprintDurationMins: isMaya ? 10 : 8,
      },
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
      sourceImageUrls: payload.imageUrls,
    }
  );

  if (isNewMaster && storage.saveCanonicalMaster) {
    await storage.saveCanonicalMaster(master);
    console.log(`[processAssessment] Registered new Canonical Master: ${master.id} with ${master.schemaQuestions.length} question schemas`);
  } else if (delta) {
    console.log(`[processAssessment] Reused Canonical Master: ${master.id}. Student delta coverage: ${delta.coveragePct}% (${delta.matchedQuestionCount}/${master.schemaQuestions.length})`);
  }

  await storage.saveAssessment(submission);

  // Everything above only reads or makes idempotent writes (keyed overwrites; a repeated assessment is merged),
  // so a failure up to here is safe to retry. From here on the job appends and sends, so a retry would repeat it.
  hooks?.onSideEffectsStart?.();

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
      `• <b>Q${g.qNum}:</b> <code>${g.errorClass || 'MISCONCEPTION'}</code> — <i>${g.cognitiveFactor || 'Review recommended'}</i>`
    ).join('\n') || '• <i>Zero critical misconceptions detected. Core concepts mastered!</i>';

    const scorecardText = 
      `📊 <b>Assessment Diagnostic Scorecard: ${student.name}</b>\n` +
      `📚 <b>Subject:</b> ${subjectDisplayName} • <b>Week ${resolvedWeek}</b>\n\n` +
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
      `• Logged to ${student.name}'s continuous learning ledger.\n` +
      `• Total active priority gaps: <b>${targetGaps.length}</b>.\n\n` +
      `<i>Would you like to compile tonight's tailored 4-page sprint pack now?</i>`;

    const inlineKeyboard = {
      inline_keyboard: [
        [
          { text: '🚀 Generate Follow-up Sprint Now', callback_data: `gen_sprint:${resolvedStudentId}:${resolvedSubjectId}:${resolvedWeek}` },
          { text: '⏱️ Save to Portfolio / Later', callback_data: `save_portfolio:${resolvedStudentId}:${resolvedSubjectId}:${resolvedWeek}` }
        ],
        [
          { text: '📱 Open AIM Console', web_app: { url: 'https://aim.getvintel.com' } },
          { text: '↩️ Return to Menu', callback_data: 'open_main_menu' }
        ]
      ]
    };

    await messaging.sendMessage(payload.chatId, scorecardText, undefined, inlineKeyboard);

    return {
      status: 'assigned',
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
    status: 'assigned',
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
}

export async function processBatchAssessmentJob(payload: {
  chatId: string;
  guardianId: string;
  imageUrls: string[];
  /** Telegram file_unique_id of each image, in imageUrls order. */
  fileUniqueIds?: string[];
  /** ISO time the batch was handed over; see ProcessAssessmentPayload. */
  uploadsRecordedBefore?: string;
  schoolId?: string;
}): Promise<void> {
  const messaging = MessagingFactory.getMessaging();
  const totalCount = payload.imageUrls.length;

  let laraImages: string[] = [];
  let mayaImages: string[] = [];
  let laraStatus = 'Partially Attempted';
  let mayaStatus = 'Fully Attempted';
  let detectedBatchSubject: string | undefined = undefined;
  let detectedBatchWeek: number | undefined = undefined;
  // True only when the partition step ran and returned a parsed answer. Otherwise unassigned pages
  // are reported as "could not sort", not as "name unreadable", because the names may be legible.
  let partitionRan = false;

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
            text: `You are an expert curriculum evaluator analyzing ${totalCount} worksheet page photos for primary school students at Asten College.
CRITICAL CONTEXT:
- Identify the subject from the page contents based on curriculum rules (science, maths, english, arabic, humanities).
- Inspect the student name header written on each page, handwriting style, and question sequence to partition the pages between students (e.g. Lara vs Maya).
Return strict JSON matching this schema:
{
  "laraPageIndices": number[],
  "mayaPageIndices": number[],
  "detectedSubject": string,
  "detectedWeek": number | null,
  "laraAttemptStatus": string,
  "mayaAttemptStatus": string
}`
          }
        ];

        for (let i = 0; i < payload.imageUrls.length; i++) {
          const rawUrl = payload.imageUrls[i];
          if (!rawUrl) continue;
          let finalUrl = rawUrl;
          if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
            try {
              const imgRes = await fetch(rawUrl, {
                headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HEX-AIM-Intake/1.0)' },
                signal: AbortSignal.timeout(routing.imageFetchTimeoutMs),
              });
              if (imgRes.ok) {
                const arrayBuf = await imgRes.arrayBuffer();
                const mimeType = resolveImageMime(new Uint8Array(arrayBuf), imgRes.headers.get('content-type'), rawUrl);
                const base64 = Buffer.from(arrayBuf).toString('base64');
                finalUrl = `data:${mimeType};base64,${base64}`;
              }
            } catch (fetchErr) {
              console.warn('[processBatchAssessmentJob] Unable to inline image buffer to base64; sending raw URL:', fetchErr);
            }
          }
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
          // Only a response with the expected page arrays counts as a partition that ran.
          partitionRan = Array.isArray(parsed.laraPageIndices) || Array.isArray(parsed.mayaPageIndices);
          if (Array.isArray(parsed.laraPageIndices) && parsed.laraPageIndices.length > 0) {
            laraImages = parsed.laraPageIndices.map((idx: number) => payload.imageUrls[idx]).filter(Boolean);
          }
          if (Array.isArray(parsed.mayaPageIndices) && parsed.mayaPageIndices.length > 0) {
            mayaImages = parsed.mayaPageIndices.map((idx: number) => payload.imageUrls[idx]).filter(Boolean);
          }
          if (parsed.laraAttemptStatus) laraStatus = parsed.laraAttemptStatus;
          if (parsed.mayaAttemptStatus) mayaStatus = parsed.mayaAttemptStatus;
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

  // No default child. Pages the partition did not assign (including the whole batch when the
  // partition is empty or unavailable) are held as unassigned; they are never sent to Lara.
  const unassignedImages = payload.imageUrls.filter(url => !laraImages.includes(url) && !mayaImages.includes(url));
  // A single page skips the partition, so its rejection reason is the unreadable name.
  const unassignedReason: UnassignedReason =
    totalCount >= 2 && (!partitionRan || (laraImages.length === 0 && mayaImages.length === 0))
      ? 'partition_unavailable'
      : 'name_unreadable';

  const batchSettings = SettingsManager.getInstance();
  const defaultSubject = batchSettings.get<string>('curriculum.default_subject', 'science');
  const defaultWeek = batchSettings.get<number>('curriculum.default_term_week', 8);

  const batchSubject = (detectedBatchSubject || defaultSubject).toLowerCase();
  const batchWeek = detectedBatchWeek || defaultWeek;

  // Steps 2-4 deliver the assigned pages. An error there must not cost the family the resend request
  // for the unassigned pages, so it is held until step 5 has run, then rethrown.
  let deliveryError: unknown = null;
  try {
    // 2. Deliver exactly ONE consolidated monospace intake table
    if (messaging.sendBatchIntakeSummary) {
      const studentsSummary = [];
      if (laraImages.length > 0) {
        studentsSummary.push({
          name: 'Lara',
          subject: batchSubject,
          week: batchWeek,
          pageCount: laraImages.length,
          isPractice: true,
          statusDescription: laraStatus,
        });
      }
      if (mayaImages.length > 0) {
        studentsSummary.push({
          name: 'Maya',
          subject: batchSubject,
          week: batchWeek,
          pageCount: mayaImages.length,
          isPractice: true,
          statusDescription: mayaStatus,
        });
      }

      // No assigned child means nothing was verified: skip the summary so the family gets only the resend message.
      if (studentsSummary.length > 0) {
        await messaging.sendBatchIntakeSummary(payload.chatId, {
          totalPhotos: totalCount,
          students: studentsSummary,
        });
      }
    }

    // 3. Deliver Lara's Printable Sprint Pack & Parent Guide
    if (laraImages.length > 0) {
      await processAssessmentJob({
        chatId: payload.chatId,
        guardianId: payload.guardianId,
        imageUrls: laraImages,
        studentId: 'lara',
        subjectId: batchSubject,
        termWeek: batchWeek,
        skipMenu: mayaImages.length > 0, // only show menu after Maya
      });
    }

    // 4. Deliver Maya's Printable Sprint Pack & Parent Guide
    if (mayaImages.length > 0) {
      await processAssessmentJob({
        chatId: payload.chatId,
        guardianId: payload.guardianId,
        imageUrls: mayaImages,
        studentId: 'maya',
        subjectId: batchSubject,
        termWeek: batchWeek,
        skipMenu: false, // show menu at conclusion of entire batch!
      });
    }
  } catch (err) {
    deliveryError = err;
  }

  // 5. Reject pages with no attributable child: one resend message for the whole batch, no record written.
  if (unassignedImages.length > 0) {
    const fileIdByUrl = new Map(payload.imageUrls.map((url, i) => [url, payload.fileUniqueIds?.[i]] as const));
    await releaseRejectedUploads(
      StorageFactory.getStorage(),
      payload.guardianId,
      unassignedImages.map((url) => fileIdByUrl.get(url)),
      payload.uploadsRecordedBefore,
    );
    try {
      await rejectUnreadableChild(messaging, payload.chatId, unassignedImages.length, unassignedReason);
    } catch (rejectErr) {
      if (deliveryError === null) throw rejectErr;
      // Both failed: the delivery error is rethrown below; keep this one in the log.
      console.error('[UnreadableChildError] resend request could not be sent after a delivery failure:', rejectErr);
    }
  }

  if (deliveryError !== null) throw deliveryError;
}
