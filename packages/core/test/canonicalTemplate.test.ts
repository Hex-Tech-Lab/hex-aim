import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { CanonicalTemplateGenerator } from '../src/compilers/CanonicalTemplateGenerator.js';

describe('CanonicalTemplateGenerator (Wave 20)', () => {
  it('generates pristine A4 printable HTML for known templates', () => {
    const html = CanonicalTemplateGenerator.generateHtml('sci-w8');
    expect(html).toContain('Asten College • Cairo');
    expect(html).toContain('Sound, Pitch & Auditory Vibrations');
    expect(html).toContain('AIM-MST-SCI-W8');
    expect(html).toContain('size: A4 portrait');
  });

  // No wall-clock assertion here: the first pdf-lib call includes font
  // initialisation, so elapsed time on a shared machine is not deterministic.
  it('generates 0-dependency vector PDF via pdf-lib fallback (single page)', async () => {
    const pdfBytes = await CanonicalTemplateGenerator.generatePdfLibFallback('math-w8');

    expect(pdfBytes).toBeInstanceOf(Uint8Array);
    expect(pdfBytes.length).toBeGreaterThan(1000);
    // PDF Magic bytes check (%PDF-)
    const header = Buffer.from(pdfBytes.subarray(0, 5)).toString();
    expect(header).toBe('%PDF-');
    const doc = await PDFDocument.load(pdfBytes);
    expect(doc.getPageCount()).toBe(1);
  });

  // Launches headless Chromium via the warm pool (falls back to pdf-lib on
  // failure). A cold launch on a loaded machine exceeds vitest's 5 s default,
  // so this explicit limit is a hang guard, not a performance assertion.
  // Same bound as warmPool.test.ts.
  it('dual-mode compileToPdf produces valid PDF with vector fidelity', async () => {
    const pdfBytes = await CanonicalTemplateGenerator.compileToPdf('eng-w7');
    expect(pdfBytes).toBeInstanceOf(Uint8Array);
    expect(pdfBytes.length).toBeGreaterThan(1000);
    const header = Buffer.from(pdfBytes.subarray(0, 5)).toString();
    expect(header).toBe('%PDF-');
  }, 30000);
});
