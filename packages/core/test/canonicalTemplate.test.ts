import { describe, it, expect, afterAll } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { CanonicalTemplateGenerator } from '../src/compilers/CanonicalTemplateGenerator.js';
import { WarmBrowserPoolCompiler } from '../src/compilers/WarmBrowserPoolCompiler.js';
import { PDF_LIB_WARM_BOUND_MS } from './designTargets.js';

describe('CanonicalTemplateGenerator (Wave 20)', () => {
  // compileToPdf uses the shared warm pool, which launches Chromium. Close it so the browser does not outlive this file.
  afterAll(async () => {
    await WarmBrowserPoolCompiler.getInstance().shutdown();
  });

  it('generates pristine A4 printable HTML for known templates', () => {
    const html = CanonicalTemplateGenerator.generateHtml('sci-w8');
    expect(html).toContain('Asten College • Cairo');
    expect(html).toContain('Sound, Pitch & Auditory Vibrations');
    expect(html).toContain('AIM-MST-SCI-W8');
    expect(html).toContain('size: A4 portrait');
  });

  it('generates single-page vector PDF via pdf-lib fallback, warm path within latency bound', async () => {
    // Warm-up: the first pdf-lib call pays one-time font initialisation.
    // The timed call is the warm path that production hits after startup.
    await CanonicalTemplateGenerator.generatePdfLibFallback('math-w8');

    const t0 = performance.now();
    const pdfBytes = await CanonicalTemplateGenerator.generatePdfLibFallback('math-w8');
    const elapsed = performance.now() - t0;
    console.log(`[CanonicalTemplate] pdf-lib warm render completed in ${elapsed.toFixed(1)}ms`);

    // Performance guard: design target (sub-100 ms) x LOAD_TOLERANCE_FACTOR. See designTargets.ts.
    expect(elapsed).toBeLessThan(PDF_LIB_WARM_BOUND_MS);

    expect(pdfBytes).toBeInstanceOf(Uint8Array);
    expect(pdfBytes.length).toBeGreaterThan(1000);
    // PDF Magic bytes check (%PDF-)
    const header = Buffer.from(pdfBytes.subarray(0, 5)).toString();
    expect(header).toBe('%PDF-');
    const doc = await PDFDocument.load(pdfBytes);
    expect(doc.getPageCount()).toBe(1);
  });

  // HANG GUARD ONLY (30 s). This test asserts no latency. A cold Chromium
  // launch plus any fallback can exceed vitest's 5 s default under load, so
  // this bound only makes a hang fail instead of stalling the run. Latency is
  // asserted on the warm path in warmPool.test.ts and in the pdf-lib test
  // above. Do not turn this bound into a latency assertion.
  it('dual-mode compileToPdf produces valid PDF with vector fidelity', async () => {
    const pdfBytes = await CanonicalTemplateGenerator.compileToPdf('eng-w7');
    expect(pdfBytes).toBeInstanceOf(Uint8Array);
    expect(pdfBytes.length).toBeGreaterThan(1000);
    const header = Buffer.from(pdfBytes.subarray(0, 5)).toString();
    expect(header).toBe('%PDF-');
  }, 30000);
});
