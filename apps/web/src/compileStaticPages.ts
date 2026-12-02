import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { renderDashboardHtml } from './ui/dashboardHtml.js';
import { renderLandingHtml } from './ui/landingHtml.js';
import { renderTeacherPortalHtml } from './ui/teacherPortalHtml.js';
import { renderExamSimulationHtml } from './ui/examSimulationHtml.js';
import { TeacherPortalEngine, ExamSimulationEngine, AssessmentArchiveEngine, getStudentRegistry } from '@hex-aim/core';
import { defaultStudentId } from './studentContext.js';

/**
 * Publication policy for the static output folder (apps/web/public).
 *
 * `includeStudentPages: false` is the public build that Vercel deploys. It emits
 * only the neutral landing page at index.html and removes any previously generated
 * per-student output. `includeStudentPages: true` also emits the dashboard with
 * student names, the school pages, the exam pages and the per-student archive
 * dossiers. It is enabled only by the explicit `--include-student-pages` CLI flag
 * for private local use, and is never set by the public build script.
 */
export interface StaticPageOptions {
  includeStudentPages: boolean;
}

export const PUBLIC_BUILD: Readonly<StaticPageOptions> = Object.freeze({ includeStudentPages: false });

/** Folders that hold per-student output. A public build removes them if present. */
export const STUDENT_OUTPUT_DIRS = ['school', 'exam', 'archive'] as const;

/** Student IDs come from the private registry (ADR-006); nothing is listed in code. */
const studentIds = (): string[] => getStudentRegistry().ids();
const SCHOOL_ID = 'asten-college';
const YEAR_GROUP = 'Y4';
const EXAM_IDS = ['exam_y4_sci_term1', 'exam_y4_math_term1'] as const;
const DEFAULT_PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

/**
 * Returns the paths, relative to the public folder, that the generator emits for
 * the given options. Pure (no file I/O), so the publication policy can be tested
 * without writing files. compileAllStaticPages must emit exactly this list.
 */
export function listStaticPages(options: StaticPageOptions): string[] {
  if (!options.includeStudentPages) return ['index.html'];
  return [
    'index.html',
    `school/${SCHOOL_ID}.html`,
    'school/index.html',
    ...EXAM_IDS.map((id) => `exam/${id}.html`),
    ...studentIds().map((id) => `archive/${id}.html`),
    'archive/index.html',
  ];
}

/**
 * Writes the static pages for the given options and returns the relative paths written.
 * Throws if the written list differs from listStaticPages, so the plan and the output
 * cannot drift apart silently.
 */
export function compileAllStaticPages(
  publicDir: string = DEFAULT_PUBLIC_DIR,
  options: StaticPageOptions = PUBLIC_BUILD,
): string[] {
  if (!options.includeStudentPages) removeStudentOutput(publicDir);

  const written: string[] = [];
  const write = (relPath: string, html: string): void => {
    const absPath = path.join(publicDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, html);
    written.push(relPath);
    console.log(`✓ Compiled public/${relPath}`);
  };

  write('index.html', options.includeStudentPages ? renderDashboardHtml() : renderLandingHtml());
  if (options.includeStudentPages) compileStudentPages(write);

  const planned = listStaticPages(options);
  if (written.join('\n') !== planned.join('\n')) {
    throw new Error(`Static page output diverged from plan. Planned: ${planned.join(', ')}. Written: ${written.join(', ')}`);
  }
  return written;
}

function removeStudentOutput(publicDir: string): void {
  for (const dir of STUDENT_OUTPUT_DIRS) {
    const target = path.join(publicDir, dir);
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
      console.log(`✓ Removed stale per-student output public/${dir}/`);
    }
  }
}

function compileStudentPages(write: (relPath: string, html: string) => void): void {
  // Teacher institutional portal
  const teacherEngine = TeacherPortalEngine.getInstance();
  const teacherHtml = renderTeacherPortalHtml(teacherEngine.getCohortMetrics(SCHOOL_ID, YEAR_GROUP));
  write(`school/${SCHOOL_ID}.html`, teacherHtml);
  write('school/index.html', teacherHtml);

  // Exam simulation interfaces
  const examEngine = ExamSimulationEngine.getInstance();
  for (const examId of EXAM_IDS) {
    const exam = examEngine.getExam(examId)!;
    write(`exam/${examId}.html`, renderExamSimulationHtml(exam, defaultStudentId()));
  }

  // Longitudinal assessment dossiers (one per student, index defaults to the first student)
  const archiveEngine = AssessmentArchiveEngine.getInstance();
  for (const studentId of studentIds()) {
    write(`archive/${studentId}.html`, archiveEngine.renderDossierHtml(archiveEngine.generateStudentDossier(studentId), 'en'));
  }
  write('archive/index.html', archiveEngine.renderDossierHtml(archiveEngine.generateStudentDossier(defaultStudentId()), 'en'));
}

// Auto-run when executed directly (node dist/compileStaticPages.js).
// Pass --include-student-pages only for private local output; the public build never does.
const isDirectRun = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const includeStudentPages = process.argv.includes('--include-student-pages');
  try {
    compileAllStaticPages(DEFAULT_PUBLIC_DIR, { includeStudentPages });
  } catch (err) {
    console.error('✗ Static page build failed:', err);
    process.exitCode = 1;
  }
}
