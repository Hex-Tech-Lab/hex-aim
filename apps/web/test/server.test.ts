import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as http from 'http';
import { createServer } from '../src/server.js';

describe('Apps/Web HTTP Server & Console', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createServer();
    await new Promise<void>((resolve) => {
      server.listen(0, () => {
        const addr = server.address() as any;
        baseUrl = `http://localhost:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('GET /health returns 200 OK', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.status).toBe('ok');
    expect(body.service).toBe('hex-aim-web');
  });

  it('GET / returns Dashboard HTML with metrics, deduplication gate, and regional infrastructure', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('HEX-AIM');
    expect(html).toContain('Asten College');
    expect(html).toContain('Active Priority');
    expect(html).toContain('Student A');
    expect(html).toContain('Student B');
    expect(html).toContain('Deduplication Gate');
    expect(html).toContain('cdg1 (Paris)');
    expect(html).toContain('aim-bot.getvintel.com');
    // Tabs 4 & 5
    expect(html).toContain('Scanned Submissions (52)');
    expect(html).toContain('Blank Templates & Dry-Runs');
    expect(html).toContain('tab-submissions-register');
    expect(html).toContain('tab-blank-templates');
    expect(html).toContain('The Blank Template Dilemma: Vector Re-Synthesis vs. Naive Inpainting');
    expect(html).toContain('Grouped by Test Packet (8)');
    expect(html).toContain('Flat Physical Pages (52)');
  });

  it('GET /sprint/preview renders 4-page adaptive print sprint', async () => {
    const res = await fetch(`${baseUrl}/sprint/preview?student=stu_aaaaaaaaaaaa`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Phase 1: Rapid Warmup');
    expect(html).toContain('Phase 2: Target Medicine');
    expect(html).toContain('Page 1 of 4');
    expect(html).toContain('Page 4 of 4');
  });

  it('GET /guide/preview renders parent Socratic guide', async () => {
    const res = await fetch(`${baseUrl}/guide/preview?student=stu_aaaaaaaaaaaa`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Socratic Coaching Guide');
    expect(html).toContain('Golden Rule: Never Give Away the Answer');
  });

  it('GET /api/students returns JSON student list', async () => {
    const res = await fetch(`${baseUrl}/api/students`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(Array.isArray(data)).toBe(true);
  });

  it('GET /api/mastery/:studentUid returns live cognitive mastery payload', async () => {
    const resStudentA = await fetch(`${baseUrl}/api/mastery/stu_aaaaaaaaaaaa`);
    expect(resStudentA.status).toBe(200);
    const dataStudentA = await resStudentA.json() as any;
    expect(dataStudentA.studentUid).toBe('stu_aaaaaaaaaaaa');
    expect(dataStudentA.displayName).toBe('Student A');
    expect(dataStudentA.subjectMasteries.science).toBe(94);

    const resStudentB = await fetch(`${baseUrl}/api/mastery/stu_bbbbbbbbbbbb`);
    expect(resStudentB.status).toBe(200);
    const dataStudentB = await resStudentB.json() as any;
    expect(dataStudentB.studentUid).toBe('stu_bbbbbbbbbbbb');
    expect(dataStudentB.displayName).toBe('Student B');
    expect(dataStudentB.subjectMasteries.science).toBe(96);
  });

  it('GET /api/decay/:studentId returns cognitive decay ledger and profile', async () => {
    const res = await fetch(`${baseUrl}/api/decay/stu_aaaaaaaaaaaa`);
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.studentId).toBe('stu_aaaaaaaaaaaa');
    expect(data.profile.hasAdhdFocusAccommodations).toBe(true);
    expect(Array.isArray(data.records)).toBe(true);
    expect(data.records.length).toBeGreaterThan(0);
  });

  it('GET /api/decay/:studentId/queue returns prioritized micro-sprint queue', async () => {
    const res = await fetch(`${baseUrl}/api/decay/stu_aaaaaaaaaaaa/queue`);
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.studentId).toBe('stu_aaaaaaaaaaaa');
    expect(Array.isArray(data.queue)).toBe(true);
    expect(data.queue[0].recommendedDurationMins).toBe(8); // Student A 8m ADHD micro-sprint
  });

  it('GET /api/school/telemetry/:schoolId returns real-time MIS status', async () => {
    const res = await fetch(`${baseUrl}/api/school/telemetry/asten-college`);
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.schoolId).toBe('asten-college');
    expect(data.isOnline).toBe(true);
    expect(data.provider).toBe('sims');
    expect(Array.isArray(data.activeClassworkLinks)).toBe(true);
  });

  it('GET /api/school/submissions lists ingested classwork papers', async () => {
    const res = await fetch(`${baseUrl}/api/school/submissions?studentId=stu_aaaaaaaaaaaa`);
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.count).toBeGreaterThan(0);
    expect(data.submissions[0].studentId).toBe('stu_aaaaaaaaaaaa');
    expect(data.submissions[0].teacherComments).toBeDefined();
  });

  it('POST /api/school/push-remediation pushes completed home results to gradebook', async () => {
    const res = await fetch(`${baseUrl}/api/school/push-remediation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        submissionId: 'sub_asten_y4_sci_w8_stu_aaaaaaaaaaaa',
        studentId: 'stu_aaaaaaaaaaaa',
        schoolId: 'asten-college',
        remediationSprintId: 'sprint_stu_aaaaaaaaaaaa_sci_w8',
        resolvedConcepts: ['Y4.SCI.SND.MEDIUM'],
        postRemediationScore: 94,
        homeFeedbackNotes: 'Completed Socratic sprint with Dad'
      })
    });
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.synced).toBe(true);
    expect(data.confirmationCode).toContain('MIS-SYNC-ASTEN-COLLEGE');
  });

  it('GET /api/vision/inpainting/:submissionId returns vector bounding-box overlays and Socratic hint', async () => {
    const res = await fetch(`${baseUrl}/api/vision/inpainting/pkt-sci-w8?page=1`);
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.ok).toBe(true);
    expect(data.inpainting.detectedErrorsCount).toBeGreaterThan(0);
    expect(data.inpainting.overlays[0].conceptId).toBe('Y4.SCI.SND.MEDIUM');
    expect(data.inpainting.overlays[0].boundingBox.label).toBeDefined();
    expect(data.inpainting.overlays[0].svgScaffoldSnippet).toContain('GAS / AIR');
  });

  it('GET /api/collaboration/siblings returns reciprocal Socratic pairing for Student A & Student B', async () => {
    const res = await fetch(`${baseUrl}/api/collaboration/siblings?studentA=stu_aaaaaaaaaaaa&studentB=stu_bbbbbbbbbbbb`);
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.ok).toBe(true);
    expect(data.pairing.activeCardsCount).toBe(2);
    expect(data.pairing.primaryPairing.scienceLead.tutorStudentName).toBe('Student A');
    expect(data.pairing.primaryPairing.mathsLead.tutorStudentName).toBe('Student B');
    expect(data.pairing.primaryPairing.scienceLead.hookPrompt.ar).toBeDefined();
  });

  it('POST /api/collaboration/evaluate grades peer discovery interaction', async () => {
    const res = await fetch(`${baseUrl}/api/collaboration/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cardId: 'peer_card_stu_aaaaaaaaaaaa_science_Y4_SCI_SND_MEDIUM',
        tutorExplanation: 'Sound waves need particles to vibrate',
        learnerResponse: 'Because sound cannot travel in a vacuum!'
      })
    });
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.ok).toBe(true);
    expect(data.evaluation.success).toBe(true);
    expect(data.evaluation.confidenceGain).toBe(15);
    expect(data.evaluation.feedback.ar).toContain('موجة ميكانيكية');
  });

  it('GET /exam/:id renders full-screen distraction-free testing environment', async () => {
    const res = await fetch(`${baseUrl}/exam/exam_y4_sci_term1?student=stu_aaaaaaaaaaaa`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('AIM Exam Simulator');
    expect(html).toContain('Pause &amp; Breathe');
    expect(html).toContain('Through which of the following states of matter');
  });

  it('GET /api/exam/:id returns structured exam schema', async () => {
    const res = await fetch(`${baseUrl}/api/exam/exam_y4_sci_term1`);
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.ok).toBe(true);
    expect(data.exam.questions.length).toBe(4);
    expect(data.exam.totalTimeMins).toBe(15);
  });

  it('POST /api/exam/:id/submit grades answers and returns percentage and feedback', async () => {
    const res = await fetch(`${baseUrl}/api/exam/exam_y4_sci_term1/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        studentId: 'stu_aaaaaaaaaaaa',
        answers: { q_sci_01: 'A', q_sci_02: 'B', q_sci_03: 'A', q_sci_04: 'A' },
        timeSpentSeconds: 380,
        adhdPausesTaken: 1
      })
    });
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.ok).toBe(true);
    expect(data.result.score).toBe(100);
    expect(data.result.passed).toBe(true);
    expect(data.result.feedback.ar).toContain('أداء رائع');
  });

  it('GET /school/:id renders teacher institutional diagnostic console', async () => {
    const res = await fetch(`${baseUrl}/school/asten-college?year=Y4`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Asten College');
    expect(html).toContain('Macro Diagnostic Concept Heatmap');
    expect(html).toContain('Student Roster & Sensory Scaffolds');
  });

  it('GET /api/school/:id/metrics returns aggregated cohort metrics', async () => {
    const res = await fetch(`${baseUrl}/api/school/asten-college/metrics?year=Y4`);
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.ok).toBe(true);
    expect(data.metrics.totalStudents).toBe(5);
    expect(data.metrics.conceptHeatmap.length).toBeGreaterThan(0);
  });

  it('GET /api/school/:id/export.csv downloads formatted CSV roster', async () => {
    const res = await fetch(`${baseUrl}/api/school/asten-college/export.csv?year=Y4`);
    expect(res.status).toBe(200);
    const csv = await res.text();
    expect(csv).toContain('Student ID,Student Name,Year Group');
    expect(csv).toContain('"Student A"');
  });

  it('POST /api/school/:id/observation records teacher observation', async () => {
    const res = await fetch(`${baseUrl}/api/school/asten-college/observation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        studentId: 'stu_aaaaaaaaaaaa',
        conceptCode: 'Y4.SCI.SND.MEDIUM',
        observationNote: 'Demonstrated solid grasp during small group discussion.'
      })
    });
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.ok).toBe(true);
    expect(data.result.recorded).toBe(true);
  });

  it('GET /api/privacy/status returns cryptographic vault health and compliance standards', async () => {
    const res = await fetch(`${baseUrl}/api/privacy/status`);
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.ok).toBe(true);
    expect(data.status.vaultInitialized).toBe(true);
    expect(data.status.activeKeyAlgorithm).toBe('AES-256-GCM');
    expect(data.status.pbkdf2Iterations).toBe(100000);
    expect(data.status.auditTrailIntegrity).toBe('intact');
    expect(data.status.complianceStandards).toContain('Egyptian Data Protection Law No. 151/2020');
  });

  it('GET /api/privacy/audit-logs verifies SHA-256 tamper-evident hash chain', async () => {
    const res = await fetch(`${baseUrl}/api/privacy/audit-logs`);
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.ok).toBe(true);
    expect(data.isIntegrityIntact).toBe(true);
    expect(data.logsCount).toBeGreaterThan(0);
    expect(data.logs[0].hashChain).toBeDefined();
  });

  it('POST /api/privacy/pseudonymize generates ephemeral token and redacts PII from prompt', async () => {
    const res = await fetch(`${baseUrl}/api/privacy/pseudonymize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        // The request supplies identity fields; the server never stores them in code (ADR-006).
        pii: {
          studentId: 'stu_aaaaaaaaaaaa',
          fullName: 'Student A',
          guardianName: 'Guardian A',
          guardianPhone: '+15550100123',
          nationalIdMasked: '0000000******0',
          schoolName: 'Asten College',
          dateOfBirth: '2016-01-01'
        },
        prompt: 'Grade paper for Student A. Contact Guardian A at +15550100123.',
        yearGroup: 'Y4'
      })
    });
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.ok).toBe(true);
    expect(data.pseudonymized.pseudonymToken).toMatch(/^stu_anon_/);
    expect(data.redactedPrompt).not.toContain('Student A');
    expect(data.redactedPrompt).toContain(data.pseudonymized.pseudonymToken);
    expect(data.redactedPrompt).toContain('[GUARDIAN_COACH]');
  });

  // Wave 29: Longitudinal Assessment Archival & Audit Dossier Engine (ADR-005)
  it('GET /api/archive/:studentId/dossier returns tamper-evident longitudinal dossier with R2 manifest', async () => {
    const res = await fetch(`${baseUrl}/api/archive/stu_aaaaaaaaaaaa/dossier`);
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.dossierId).toBe('dossier_2026_t1_stu_aaaaaaaaaaaa');
    expect(data.studentDisplayName).toBe('Student A');
    expect(data.summary.totalAssessmentsArchived).toBe(6);
    expect(data.integrity.payloadChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(data.coldStorage.storageProvider).toBe('cloudflare_r2');
    expect(data.coldStorage.presignedDownloadUrl).toContain('https://pub-r2.aim.getvintel.com/');
  });

  it('GET /api/archive/:studentId/verify returns authentic integrity verification status', async () => {
    const res = await fetch(`${baseUrl}/api/archive/stu_aaaaaaaaaaaa/verify`);
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.isValid).toBe(true);
    expect(data.expectedHash).toBe(data.actualHash);
  });

  it('GET /archive/:studentId returns standalone printable HTML dossier', async () => {
    const res = await fetch(`${baseUrl}/archive/stu_aaaaaaaaaaaa`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Longitudinal Assessment Dossier');
    expect(html).toContain('Student A');
    expect(html).toContain('SHA-256 SEAL:');
    expect(html).toContain('SENCO & ADHD Sensory Scaffold Recommendations');
  });

  it('GET /archive/:studentId?lang=ar returns Arabic RTL dossier', async () => {
    const res = await fetch(`${baseUrl}/archive/stu_bbbbbbbbbbbb?lang=ar`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('الملف التراكمي الشامل');
    expect(html).toContain('مسارات النمو المعرفي');
  });

  // Wave 30: Real-Time Socratic Voice Dialogue & Oral Tutoring Agent
  it('POST /api/voice/session/start initializes voice dialogue with bilingual prompts', async () => {
    const res = await fetch(`${baseUrl}/api/voice/session/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        studentId: 'stu_aaaaaaaaaaaa',
        conceptCode: 'Y4.SCI.SND.MEDIUM',
        language: 'bilingual',
      }),
    });
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.ok).toBe(true);
    expect(data.session.sessionId).toMatch(/^vsession_stu_aaaaaaaaaaaa_/);
    expect(data.session.conceptCode).toBe('Y4.SCI.SND.MEDIUM');
    expect(data.session.state).toBe('agent_speaking');
    expect(data.session.remainingSeconds).toBe(180);
    expect(data.session.turns.length).toBe(1);
  });

  it('POST /api/voice/session/:sessionId/turn processes speech and returns next Socratic prompt', async () => {
    // 1. Start session
    const startRes = await fetch(`${baseUrl}/api/voice/session/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: 'stu_aaaaaaaaaaaa' }),
    });
    const { session } = await startRes.json() as any;

    // 2. Submit student speech
    const turnRes = await fetch(`${baseUrl}/api/voice/session/${session.sessionId}/turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transcript: 'Sound travels faster in water because particles are crowded closer.',
        audioDurationMs: 3200,
      }),
    });
    expect(turnRes.status).toBe(200);
    const turnData = await turnRes.json() as any;
    expect(turnData.ok).toBe(true);
    expect(turnData.session.turns.length).toBe(3);
    expect(turnData.nextAgentTurn.speaker).toBe('agent');
    expect(turnData.nextAgentTurn.transcript).toContain('iron railing');

    // 3. GET session state
    const getRes = await fetch(`${baseUrl}/api/voice/session/${session.sessionId}`);
    expect(getRes.status).toBe(200);
    const getData = await getRes.json() as any;
    expect(getData.session.turns.length).toBe(3);
  });
});







