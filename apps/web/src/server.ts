import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { renderDashboardHtml } from './ui/dashboardHtml.js';
import { renderExamSimulationHtml } from './ui/examSimulationHtml.js';
import { renderTeacherPortalHtml } from './ui/teacherPortalHtml.js';
import { StorageFactory } from '@hex-aim/adapters';
import { AdaptiveSprintCompiler, SocraticGuideCompiler, StudentIdentityVault, CanonicalTemplateGenerator, WarmBrowserPoolCompiler, SocraticOralEvaluator, CognitiveDecayEngine, SchoolMisSyncEngine, SocraticInpaintingEngine, PeerTeachingEngine, ExamSimulationEngine, TeacherPortalEngine, PrivacyVaultEngine, AssessmentArchiveEngine, SocraticVoiceEngine, GenerativeMockEngine, WorkloadBalancerEngine, FederatedBenchmarkEngine } from '@hex-aim/core';
import { getStudentRegistry, SettingsManager } from '@hex-aim/core';
import { arabicNameOf, defaultSchoolId, displayNameOf, previewGaps, siblingIdsOf, studentFor } from './studentContext.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;

/** Request problem the client can fix (400 Bad Request). The message says what to send. */
class BadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadRequestError';
  }
}

/** A stored sprint or guide that does not exist (404 Not Found). */
class RecordNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordNotFoundError';
  }
}

/**
 * Resolves a student named in a request (opaque ID or display name) through the registry (ADR-006).
 * Missing input is rejected: the web server has no default child.
 */
function requireStudentParam(raw: unknown): string {
  const text = raw === undefined || raw === null ? '' : String(raw).trim();
  if (text === '') throw new BadRequestError('A student id or name is required. The server does not default to a student.');
  return getStudentRegistry().resolve(text);
}

/** Grade year for requests that name none (settings registry `curriculum.default_year_group`). */
function defaultYearGroup(): string {
  return SettingsManager.getInstance().get<string>('curriculum.default_year_group');
}

/** Student that a stored sprint or guide belongs to. Bot-delivered links carry the record ID as `?id=`. */
async function studentForRecord(kind: 'sprint' | 'guide', recordId: string): Promise<string> {
  const storage = StorageFactory.getStorage();
  const record = kind === 'sprint'
    ? await storage.getRemediationSprint(recordId)
    : await storage.getCoachingGuide(recordId);
  if (!record) throw new RecordNotFoundError(`No stored ${kind} matches that id.`);
  return requireStudentParam(record.studentId);
}

/** Preview routes: `?student=` (registry) when given, else the stored record named by `?id=`. Never a default child. */
async function previewStudent(url: URL, kind: 'sprint' | 'guide'): Promise<string> {
  const named = url.searchParams.get('student');
  if (named && named.trim() !== '') return requireStudentParam(named);
  const recordId = url.searchParams.get('id');
  if (recordId && recordId.trim() !== '') return studentForRecord(kind, recordId.trim());
  throw new BadRequestError('Name the student: add ?student=<student id> to the link, or use a link that carries ?id=.');
}

/** Post-remediation score when the school sends none: the student's latest stored assessment percentage. */
async function latestStoredPercentage(studentId: string): Promise<number> {
  const submissions = await StorageFactory.getStorage().getStudentAssessments(studentId);
  const latest = [...submissions].sort((a, b) => a.date.localeCompare(b.date)).pop();
  if (!latest) throw new BadRequestError('postRemediationScore is required: this student has no stored assessment to take it from.');
  return latest.percentage;
}

/** Raw grade from the school MIS. It must be sent: no grade is invented. */
function requireRawGrade(raw: unknown): string {
  if (typeof raw === 'string' && raw.trim() !== '') return raw.trim();
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  throw new BadRequestError('rawGrade is required: the school MIS must send the graded result.');
}

export function createServer(): http.Server {
  const handle = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    // Favicon handler
    if (url.pathname === '/favicon.ico') {
      res.writeHead(204, { 'Content-Type': 'image/x-icon' });
      res.end();
      return;
    }

    // Health check
    if (url.pathname === '/health') {
      const payload = JSON.stringify({ status: 'ok', service: 'hex-aim-web', timestamp: new Date().toISOString() });
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        'Access-Control-Allow-Origin': '*',
      });
      res.end(payload);
      return;
    }

    // Wave 18: PWA Static Files
    if (url.pathname === '/manifest.json') {
      const candidates = [
        path.join(process.cwd(), 'apps/web/public/manifest.json'),
        path.join(process.cwd(), 'public/manifest.json'),
        path.resolve(__dirname, '../public/manifest.json'),
      ];
      for (const p of candidates) {
        if (fs.existsSync(p)) {
          res.writeHead(200, { 'Content-Type': 'application/manifest+json' });
          res.end(fs.readFileSync(p));
          return;
        }
      }
    }

    if (url.pathname === '/sw.js') {
      const candidates = [
        path.join(process.cwd(), 'apps/web/public/sw.js'),
        path.join(process.cwd(), 'public/sw.js'),
        path.resolve(__dirname, '../public/sw.js'),
      ];
      for (const p of candidates) {
        if (fs.existsSync(p)) {
          res.writeHead(200, { 'Content-Type': 'application/javascript' });
          res.end(fs.readFileSync(p));
          return;
        }
      }
    }

    // Interactive Console HTML
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const html = renderDashboardHtml();
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html, 'utf8'),
        'Access-Control-Allow-Origin': '*',
      });
      res.end(html);
      return;
    }

    // Sprint Preview / View
    if (url.pathname.startsWith('/sprint/')) {
      const studentId = await previewStudent(url, 'sprint');
      const student = studentFor(studentId);

      const gaps = previewGaps(studentId);

      const sprint = AdaptiveSprintCompiler.compile(student, gaps, {
        sprintNumber: 3,
        subjectTitle: 'Mathematics',
      });

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(sprint.htmlContent);
      return;
    }

    // Parent Socratic Guide Preview / View
    if (url.pathname.startsWith('/guide/')) {
      const studentId = await previewStudent(url, 'guide');
      const student = studentFor(studentId);

      const gaps = previewGaps(studentId);

      const guide = SocraticGuideCompiler.compile(student, gaps, undefined, {
        language: 'bilingual',
        guardianName: 'Parent Coach',
      });

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(guide.htmlContent);
      return;
    }

    // Wave 26: Full-Screen Adaptive Exam Simulation Interface
    if (url.pathname.startsWith('/exam/')) {
      const examId = url.pathname.replace('/exam/', '').trim() || 'exam_y4_sci_term1';
      const studentId = requireStudentParam(url.searchParams.get('student'));
      const examEngine = ExamSimulationEngine.getInstance();
      const exam = examEngine.getExam(examId) || examEngine.getExam('exam_y4_sci_term1')!;

      const html = renderExamSimulationHtml(exam, studentId);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html, 'utf8'),
        'Access-Control-Allow-Origin': '*',
      });
      res.end(html);
      return;
    }

    // Wave 27: Teacher Institutional Analytics Portal Interface
    if (url.pathname.startsWith('/school/') && !url.pathname.startsWith('/school/api/')) {
      const schoolId = url.pathname.replace('/school/', '').trim() || defaultSchoolId();
      const yearGroup = url.searchParams.get('year') || defaultYearGroup();
      const teacherEngine = TeacherPortalEngine.getInstance();
      const metrics = teacherEngine.getCohortMetrics(schoolId, yearGroup);

      const html = renderTeacherPortalHtml(metrics);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html, 'utf8'),
        'Access-Control-Allow-Origin': '*',
      });
      res.end(html);
      return;
    }



    // Wave 20 (Approach C): Live Vector PDF Micro-Service for Blank Templates
    if (url.pathname.startsWith('/api/template/') && url.pathname.endsWith('/pdf')) {
      const templateId = url.pathname.replace('/api/template/', '').replace('/pdf', '').trim();
      const t0 = Date.now();
      try {
        const pdfBytes = await CanonicalTemplateGenerator.compileToPdf(templateId);
        const duration = Date.now() - t0;
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Length': pdfBytes.length,
          'Content-Disposition': `inline; filename="aim_worksheet_${templateId}.pdf"`,
          'X-AIM-Compiler-Latency-Ms': duration.toString(),
          'Access-Control-Allow-Origin': '*',
        });
        res.end(Buffer.from(pdfBytes));
      } catch (err: any) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
      }
      return;
    }

    // Wave 20: Standalone HTML Vector Preview for Blank Templates
    if (url.pathname.startsWith('/api/template/') && url.pathname.endsWith('/html')) {
      const templateId = url.pathname.replace('/api/template/', '').replace('/html', '').trim();
      const html = CanonicalTemplateGenerator.generateHtml(templateId);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html, 'utf8'),
        'Access-Control-Allow-Origin': '*',
      });
      res.end(html);
      return;
    }

    // Wave 20: Live Vector PDF Compilation for Adaptive Remediation Sprints
    if (url.pathname.startsWith('/api/sprint/') && url.pathname.endsWith('/pdf')) {
      const sprintId = url.pathname.replace('/api/sprint/', '').replace('/pdf', '').trim();
      const studentId = await studentForRecord('sprint', sprintId);
      const student = studentFor(studentId);

      const gaps = previewGaps(studentId);

      const sprint = AdaptiveSprintCompiler.compile(student, gaps, {
        sprintNumber: 3,
        subjectTitle: 'Mathematics',
      });

      const t0 = Date.now();
      try {
        const pool = WarmBrowserPoolCompiler.getInstance();
        const pdfBytes = await pool.compileHtmlToPdf(sprint.htmlContent);
        const duration = Date.now() - t0;
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Length': pdfBytes.length,
          'Content-Disposition': `inline; filename="aim_sprint_${sprintId || 'practice'}.pdf"`,
          'X-AIM-Compiler-Latency-Ms': duration.toString(),
          'Access-Control-Allow-Origin': '*',
        });
        res.end(Buffer.from(pdfBytes));
      } catch (err) {
        const pdfBytes = await CanonicalTemplateGenerator.generatePdfLibFallback('math-w8');
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Length': pdfBytes.length,
          'Content-Disposition': `inline; filename="aim_sprint_${sprintId || 'practice'}.pdf"`,
          'Access-Control-Allow-Origin': '*',
        });
        res.end(Buffer.from(pdfBytes));
      }
      return;
    }

    // Wave 21: Socratic Oral Evaluation Endpoint
    if (url.pathname === '/api/socratic/evaluate-oral' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          const evaluator = SocraticOralEvaluator.getInstance();
          const evaluation = evaluator.evaluateOralTurn({
            transcript: payload.transcript || 'Zero guards the hundreds chair so the thousands room does not crash into tens.',
            drillQuestion: payload.drillQuestion || 'If there are zero hundreds in 24,106, who is guarding the hundreds chair?',
            targetConceptCode: payload.targetConceptCode || 'Y4.MATH.NPV.EMPTY_COLUMNS',
            expectedKeywords: payload.expectedKeywords || ['zero', 'guards', 'chair', 'hundreds', 'place-value'],
            commonMisconceptions: payload.commonMisconceptions || ['skip zero', 'no number'],
            studentName: payload.studentName || displayNameOf(requireStudentParam(payload.studentId)),
          });

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(JSON.stringify({ ok: true, evaluation }));
        } catch (err: any) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
        }
      });
      return;
    }

    // Wave 21: Socratic Audio Coaching Prompts (Bilingual Egyptian Arabic + English)
    if (url.pathname === '/api/socratic/audio-prompts') {
      const promptTarget1 = requireStudentParam(url.searchParams.get('student'));
      const promptTarget2 = siblingIdsOf(promptTarget1)[0] ?? promptTarget1;
      const prompts = [
        {
          id: 'prompt_1',
          conceptCode: 'Y4.MATH.NPV.EMPTY_COLUMNS',
          title: 'Place Value Room Guard (Hundreds Chair)',
          targetStudent: promptTarget1,
          english: {
            title: 'Hundreds Chair Guard Script',
            hintText: `Ask ${displayNameOf(promptTarget1)}: "If there are zero hundreds in 24,106, who is guarding the hundreds chair? Can the thousands room simply crash into the tens room?"`,
            drillQuestion: 'Why must we write a zero in the hundreds column even if no hundreds are spoken?',
            expectedKeywords: ['zero', 'guards', 'chair', 'column', 'room', 'place-value'],
          },
          arabic: {
            title: 'حارس خانة المئات (نموذج الكرسي المحجوز)',
            hintText: `قول ل${arabicNameOf(promptTarget1)}: "لو مفيش مئات في العدد ٢٤,١٠٦، مين اللي حارس كرسي المئات؟ هل ينفع خانة الآلاف تدخل في خانة العشرات على طول من غير حارس؟"`,
            drillQuestion: 'ليه لازم نكتب صفر في خانة المئات حتى لو مش بننطقه؟',
            expectedKeywords: ['صفر', 'حارس', 'كرسي', 'خانة', 'مكان'],
          }
        },
        {
          id: 'prompt_2',
          conceptCode: 'Y4.MATH.NPV.5DIGIT_ORDERING',
          title: 'Prefix Ordering & Leading Digit Tie-Breakers',
          targetStudent: promptTarget2,
          english: {
            title: 'Prefix Comparison Strategy',
            hintText: `Ask ${displayNameOf(promptTarget2)}: "When comparing 32,540 and 32,450, both start with 32 thousand. Which room breaks the tie?"`,
            drillQuestion: 'How do you decide which 5-digit number is larger when their first two digits are identical?',
            expectedKeywords: ['hundreds', 'tie-breaker', 'prefix', 'compare', 'digits'],
          },
          arabic: {
            title: 'مقارنة الأرقام ذات البادئة المتطابقة',
            hintText: `اسأل ${arabicNameOf(promptTarget2)}: "لما نقارن ٣٢,٥٤٠ و ٣٢,٤٥٠، الاتنين بيبدأوا بـ ٣٢ ألف. أنهي خانة اللي بتحدد مين الأكبر؟"`,
            drillQuestion: 'إزاي بنحدد الرقم الأكبر لما أول رقمين يكونوا متطابقين؟',
            expectedKeywords: ['مئات', 'مقارنة', 'خانة', 'أكبر'],
          }
        }
      ];
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify(prompts));
      return;
    }

    // Wave 22: Predictive Cognitive Mastery Decay API
    if (url.pathname.startsWith('/api/decay/')) {
      const parts = url.pathname.replace('/api/decay/', '').split('/');
      const studentId = requireStudentParam(parts[0]);
      const isQueue = parts[1] === 'queue';
      const decayEngine = CognitiveDecayEngine.getInstance();

      if (isQueue) {
        const queue = decayEngine.generateSpacedRepetitionQueue(studentId);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(JSON.stringify({ studentId, queue, totalItems: queue.length }));
        return;
      }

      const records = decayEngine.getStudentDecayLedger(studentId);
      const profile = decayEngine.getProfile(studentId);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ studentId, profile, records }));
      return;
    }

    // Wave 23: 2-Way School MIS Integration & Telemetry API
    if (url.pathname.startsWith('/api/school/telemetry/')) {
      const schoolId = url.pathname.replace('/api/school/telemetry/', '').trim() || defaultSchoolId();
      const misEngine = SchoolMisSyncEngine.getInstance();
      const telemetry = misEngine.getSchoolTelemetry(schoolId);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify(telemetry));
      return;
    }

    // Wave 27: Teacher Institutional Metrics & CSV Export APIs
    if (url.pathname.startsWith('/api/school/') && url.pathname.endsWith('/metrics')) {
      const schoolId = url.pathname.replace('/api/school/', '').replace('/metrics', '').trim() || defaultSchoolId();
      const yearGroup = url.searchParams.get('year') || defaultYearGroup();
      const teacherEngine = TeacherPortalEngine.getInstance();
      const metrics = teacherEngine.getCohortMetrics(schoolId, yearGroup);

      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ ok: true, metrics }));
      return;
    }

    if (url.pathname.startsWith('/api/school/') && url.pathname.endsWith('/export.csv')) {
      const schoolId = url.pathname.replace('/api/school/', '').replace('/export.csv', '').trim() || defaultSchoolId();
      const yearGroup = url.searchParams.get('year') || defaultYearGroup();
      const teacherEngine = TeacherPortalEngine.getInstance();
      const csv = teacherEngine.exportCohortCsv(schoolId, yearGroup);

      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${schoolId}_${yearGroup}_cohort_mastery.csv"`,
        'Access-Control-Allow-Origin': '*',
      });
      res.end(csv);
      return;
    }

    if (url.pathname.startsWith('/api/school/') && url.pathname.endsWith('/observation') && req.method === 'POST') {
      const schoolId = url.pathname.replace('/api/school/', '').replace('/observation', '').trim() || defaultSchoolId();
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const teacherEngine = TeacherPortalEngine.getInstance();
          const result = teacherEngine.recordTeacherObservation(
            schoolId,
            requireStudentParam(payload.studentId),
            payload.conceptCode || 'Y4.SCI.SND.MEDIUM',
            payload.observationNote || ''
          );
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(JSON.stringify({ ok: true, result }));
        } catch (e: any) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }


    if (url.pathname === '/api/school/submissions') {
      const studentId = url.searchParams.get('studentId') || undefined;
      const misEngine = SchoolMisSyncEngine.getInstance();
      const submissions = misEngine.listSubmissions(studentId);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ submissions, count: submissions.length }));
      return;
    }

    if (url.pathname.startsWith('/api/school/webhook/')) {
      const provider = url.pathname.replace('/api/school/webhook/', '').trim();
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const misEngine = SchoolMisSyncEngine.getInstance();
          const result = misEngine.ingestClassworkSubmission({
            id: payload.id || `sub_ext_${Date.now()}`,
            schoolId: payload.schoolId || defaultSchoolId(),
            studentId: requireStudentParam(payload.studentId),
            assignmentId: payload.assignmentId || 'assign_ext',
            title: payload.title || 'External School Assignment',
            subjectId: payload.subjectId || 'science',
            termWeek: payload.termWeek || 8,
            submittedAt: new Date().toISOString(),
            rawGrade: requireRawGrade(payload.rawGrade),
            scannedWorkUrls: payload.scannedWorkUrls || [],
            teacherComments: payload.teacherComments || 'Ingested via School MIS Webhook'
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(JSON.stringify({ provider, ...result }));
        } catch (e: any) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }

    if (url.pathname === '/api/school/push-remediation' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const studentId = requireStudentParam(payload.studentId);
          // The school's score wins; otherwise the student's latest stored assessment. No constant score is written.
          const postRemediationScore = typeof payload.postRemediationScore === 'number'
            ? payload.postRemediationScore
            : await latestStoredPercentage(studentId);
          const misEngine = SchoolMisSyncEngine.getInstance();
          const syncResult = misEngine.pushRemediationToSchool({
            submissionId: payload.submissionId || `sub_asten_y4_sci_w8_${studentId}`,
            studentId,
            schoolId: payload.schoolId || defaultSchoolId(),
            remediationSprintId: payload.remediationSprintId || `sprint_${studentId}_sci_w8`,
            resolvedConcepts: payload.resolvedConcepts || ['Y4.SCI.SND.MEDIUM'],
            postRemediationScore,
            homeFeedbackNotes: payload.homeFeedbackNotes || 'Socratic remediation completed at home.',
            syncedAt: '',
            status: 'pending'
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(JSON.stringify(syncResult));
        } catch (e: any) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }

    // Wave 24: Socratic Multi-Modal Inpainting API
    if (url.pathname.startsWith('/api/vision/inpainting/')) {
      const submissionId = url.pathname.replace('/api/vision/inpainting/', '').trim() || 'pkt-sci-w8';
      const pageNumber = Number(url.searchParams.get('page') || '1');
      const inpaintingEngine = SocraticInpaintingEngine.getInstance();
      const inpainting = inpaintingEngine.generateInpaintingOverlays(submissionId, pageNumber);

      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ ok: true, inpainting }));
      return;
    }

    // Wave 25: Sibling Cross-Teaching Collaboration Mode API
    if (url.pathname === '/api/collaboration/siblings') {
      const studentA = requireStudentParam(url.searchParams.get('studentA'));
      const studentB = url.searchParams.get('studentB')
        ? requireStudentParam(url.searchParams.get('studentB'))
        : (siblingIdsOf(studentA)[0] ?? studentA);
      const peerEngine = PeerTeachingEngine.getInstance();
      const pairing = peerEngine.generatePairing(studentA, studentB);

      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ ok: true, pairing }));
      return;
    }

    if (url.pathname === '/api/collaboration/evaluate' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const peerEngine = PeerTeachingEngine.getInstance();
          const evaluation = peerEngine.evaluatePeerInteraction(
            payload.cardId || `peer_card_${requireStudentParam(payload.studentId)}_science_${defaultYearGroup()}_SCI_SND_MEDIUM`,
            payload.tutorExplanation || '',
            payload.learnerResponse || ''
          );
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(JSON.stringify({ ok: true, evaluation }));
        } catch (e: any) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }

    // Wave 31: Predictive Readiness & Generative Mock Paper APIs
    if (url.pathname === '/api/exam/generate' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const mockEngine = GenerativeMockEngine.getInstance();
          const mockExam = mockEngine.generateMockExam({
            studentId: requireStudentParam(payload.studentId),
            subject: payload.subject || 'science',
            examBoardSpec: payload.examBoardSpec || 'gl_assessment',
            targetQuestionCount: Number(payload.targetQuestionCount) || 4,
            totalTimeMins: Number(payload.totalTimeMins) || undefined,
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(JSON.stringify({ ok: true, mockExam }));
        } catch (e: any) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }

    if (url.pathname.startsWith('/api/exam/predictive-readiness/')) {
      const studentId = requireStudentParam(url.pathname.replace('/api/exam/predictive-readiness/', '').trim());
      const subject = (url.searchParams.get('subject') as any) || 'science';
      const spec = (url.searchParams.get('spec') as any) || 'gl_assessment';
      const mockEngine = GenerativeMockEngine.getInstance();
      const readiness = mockEngine.predictReadiness(studentId, subject, spec);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ ok: true, readiness }));
      return;
    }

    if (url.pathname.startsWith('/api/exam/generated/')) {
      const studentId = url.pathname.replace('/api/exam/generated/', '').trim();
      const mockEngine = GenerativeMockEngine.getInstance();
      const exams = mockEngine.listGeneratedExams(studentId);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ ok: true, exams }));
      return;
    }

    // Wave 26: Exam Simulation APIs
    if (url.pathname.startsWith('/api/exam/')) {
      const parts = url.pathname.replace('/api/exam/', '').split('/');
      const examId = parts[0] || 'exam_y4_sci_term1';
      const isSubmit = parts[1] === 'submit';
      const examEngine = ExamSimulationEngine.getInstance();

      if (isSubmit && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          try {
            const payload = body ? JSON.parse(body) : {};
            const result = examEngine.gradeExam(
              examId,
              requireStudentParam(payload.studentId),
              payload.answers || {},
              Number(payload.timeSpentSeconds) || 300,
              Number(payload.adhdPausesTaken) || 0
            );
            res.writeHead(200, {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': '*',
            });
            res.end(JSON.stringify({ ok: true, result }));
          } catch (e: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
          }
        });
        return;
      }

      const exam = examEngine.getExam(examId);
      if (!exam) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Exam not found' }));
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ ok: true, exam }));
      return;
    }

    // Wave 32: Intelligent Homework Balancer & Calendar Integration APIs
    if (url.pathname.startsWith('/api/calendar/') && url.pathname.endsWith('/feed.ics')) {
      const studentId = requireStudentParam(url.pathname.replace('/api/calendar/', '').replace('/feed.ics', '').trim());
      const balancer = WorkloadBalancerEngine.getInstance();
      const ics = balancer.generateIcsFeed(studentId);
      res.writeHead(200, {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': `inline; filename="aim-homework-${studentId}.ics"`,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=3600',
      });
      res.end(ics);
      return;
    }

    if (url.pathname.startsWith('/api/workload/')) {
      const studentId = requireStudentParam(url.pathname.replace('/api/workload/', '').trim());
      const balancer = WorkloadBalancerEngine.getInstance();
      const plan = balancer.generateWeeklyPlan(studentId);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ ok: true, plan }));
      return;
    }

    // Wave 33: Multi-School Federated Benchmark APIs (epsilon-Differential Privacy)
    if (url.pathname.startsWith('/api/benchmark/')) {
      const schoolId = url.pathname.replace('/api/benchmark/', '').trim() || defaultSchoolId();
      const subject = (url.searchParams.get('subject') as any) || 'science';
      const epsilon = parseFloat(url.searchParams.get('epsilon') || '0.5');
      const benchmarkEngine = FederatedBenchmarkEngine.getInstance();
      const benchmark = benchmarkEngine.getBenchmark(schoolId, subject, epsilon);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ ok: true, benchmark }));
      return;
    }

    // Wave 28: Zero-Knowledge Student Privacy Vault APIs
    if (url.pathname === '/api/privacy/status') {
      const vault = PrivacyVaultEngine.getInstance();
      const status = vault.getStatus();
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ ok: true, status }));
      return;
    }

    if (url.pathname === '/api/privacy/audit-logs') {
      const vault = PrivacyVaultEngine.getInstance();
      const logs = vault.getAuditLogs();
      const isIntegrityIntact = vault.verifyAuditTrailIntegrity();
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ ok: true, isIntegrityIntact, logsCount: logs.length, logs }));
      return;
    }

    if (url.pathname === '/api/privacy/pseudonymize' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const vault = PrivacyVaultEngine.getInstance();
          const pii = payload.pii;
          if (!pii) throw new Error('payload.pii is required: identity fields are not stored in code (ADR-006)');
          const pseudonymized = await vault.pseudonymizeProfile(pii, payload.neuroProfile || {}, payload.yearGroup || defaultYearGroup());
          const redactedPrompt = payload.prompt ? vault.redactPromptForLlm(payload.prompt, pii, pseudonymized.pseudonymToken) : '';

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(JSON.stringify({ ok: true, pseudonymized, redactedPrompt }));
        } catch (e: any) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }



    // Wave 29: Longitudinal Assessment Archival & Audit Dossier Engine (ADR-005)
    if (url.pathname.startsWith('/api/archive/')) {
      const parts = url.pathname.replace('/api/archive/', '').split('/');
      const studentId = requireStudentParam(parts[0]);
      const action = parts[1] || 'dossier'; // 'dossier', 'html', 'verify'
      const archiveEngine = AssessmentArchiveEngine.getInstance();
      const dossier = archiveEngine.generateStudentDossier(studentId);

      if (action === 'html') {
        const lang = (url.searchParams.get('lang') || 'en') as 'en' | 'ar';
        const html = archiveEngine.renderDossierHtml(dossier, lang);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html, 'utf8'),
          'Access-Control-Allow-Origin': '*',
        });
        res.end(html);
        return;
      }

      if (action === 'verify') {
        const verification = archiveEngine.verifyDossierIntegrity(dossier);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(JSON.stringify(verification));
        return;
      }

      // Default: Return full verifiable JSON dossier
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify(dossier));
      return;
    }

    // Direct /archive/:studentId printable route
    if (url.pathname.startsWith('/archive/')) {
      const studentId = requireStudentParam(url.pathname.replace('/archive/', '').split('/')[0]);
      const archiveEngine = AssessmentArchiveEngine.getInstance();
      const dossier = archiveEngine.generateStudentDossier(studentId);
      const lang = (url.searchParams.get('lang') || 'en') as 'en' | 'ar';
      const html = archiveEngine.renderDossierHtml(dossier, lang);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html, 'utf8'),
        'Access-Control-Allow-Origin': '*',
      });
      res.end(html);
      return;
    }

    // Wave 30: Real-Time Socratic Voice Dialogue & Oral Tutoring Agent
    if (url.pathname === '/api/voice/session/start' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const voiceEngine = SocraticVoiceEngine.getInstance();
          const session = voiceEngine.startSession({
            studentId: requireStudentParam(payload.studentId),
            conceptCode: payload.conceptCode,
            language: payload.language || 'bilingual',
            maxDurationSecs: payload.maxDurationSecs || 180,
          });

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(JSON.stringify({ ok: true, session }));
        } catch (e: any) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }

    if (url.pathname.startsWith('/api/voice/session/') && url.pathname.endsWith('/turn') && req.method === 'POST') {
      const sessionId = url.pathname.replace('/api/voice/session/', '').replace('/turn', '').trim();
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const voiceEngine = SocraticVoiceEngine.getInstance();
          const result = voiceEngine.processStudentTurn(
            sessionId,
            payload.transcript || '',
            payload.audioDurationMs || 3500
          );

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(JSON.stringify({ ok: true, ...result }));
        } catch (e: any) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }

    if (url.pathname.startsWith('/api/voice/session/') && req.method === 'GET') {
      const sessionId = url.pathname.replace('/api/voice/session/', '').trim();
      const voiceEngine = SocraticVoiceEngine.getInstance();
      const session = voiceEngine.getSession(sessionId);

      if (!session) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Session not found' }));
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ ok: true, session }));
      return;
    }

    // API: list students
    if (url.pathname === '/api/students') {
      const storage = StorageFactory.getStorage();
      const students = await storage.listStudents();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(students));
      return;
    }

    // API: live student mastery & cognitive gaps
    if (url.pathname.startsWith('/api/mastery/')) {
      try {
        const studentIdOrUid = url.pathname.replace('/api/mastery/', '').trim();
        const vault = StudentIdentityVault.getInstance();
        const studentUid = vault.resolveStudentUid(studentIdOrUid);
        const identity = vault.getIdentity(studentUid);
        const storage = StorageFactory.getStorage();
        const gaps = await storage.getStudentGaps(studentUid);
        const assessments = await storage.getStudentAssessments(studentUid);
        // Baseline academic figures are private registry data, never code constants.
        const baseline = getStudentRegistry().get(studentUid).baselineMastery ?? {};

        const masteryPayload = {
          studentUid,
          displayName: identity?.displayName,
          preferredParentTitle: identity?.preferredParentTitle,
          status: identity?.status,
          activePriorityGaps: gaps.filter(g => g.status === 'active_priority'),
          progressingGaps: gaps.filter(g => g.status === 'progressing'),
          resolvedGaps: gaps.filter(g => g.status === 'resolved'),
          recentAssessments: assessments.slice(-5),
          termAverage: baseline.termAverage ?? null,
          subjectMasteries: baseline.subjectMasteries ?? null,
        };

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(masteryPayload));
      } catch (e: any) {
        // Fail loudly: unknown IDs are 404, everything else is logged and returned as 500.
        const isUnknown = e?.name === 'UnknownStudentError';
        if (!isUnknown) console.error('[mastery] request failed:', e?.message || e);
        res.writeHead(isUnknown ? 404 : 500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e?.message || String(e) }));
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  };

  return http.createServer((req, res) => {
    handle(req, res).catch((err: any) => {
      // Fail loudly: every request error is logged and answered with its status, never left hanging.
      const status = err?.name === 'BadRequestError' ? 400
        : err?.name === 'UnknownStudentError' ? 404
        : err?.name === 'RecordNotFoundError' ? 404
        : 500;
      if (status === 500) console.error('[web] request failed:', err?.message || err);
      if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err?.message || String(err) }));
    });
  });
}

// Start server if run directly
if (process.argv[1] && process.argv[1].endsWith('server.js')) {
  const server = createServer();
  const HOST = process.env.HOST || '0.0.0.0';
  server.listen(PORT, HOST, () => {
    console.log(`[hex-aim-web] Console listening on:`);
    console.log(`  - Local:   http://localhost:${PORT}`);
    console.log(`  - Loopback: http://127.0.0.1:${PORT}`);
  });
}
