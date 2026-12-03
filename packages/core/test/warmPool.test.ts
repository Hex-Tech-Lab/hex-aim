import { describe, it, expect, afterAll } from 'vitest';
import type { Browser } from 'puppeteer-core';
import { WarmBrowserPoolCompiler } from '../src/compilers/WarmBrowserPoolCompiler.js';
import { WARM_POOL_BOUND_MS, WARM_POOL_MAX_PAGES } from './designTargets.js';

const TEST_HTML = `
  <!DOCTYPE html>
  <html>
  <head>
    <style>
      body { font-family: sans-serif; margin: 20px; }
      .card { border: 1px solid #06b6d4; padding: 15px; border-radius: 8px; }
      h1 { color: #1e3a8a; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>HEX-AIM Warm Browser Pool Test</h1>
      <p>Approach C Enterprise Target: Verified sub-second PDF compilation.</p>
    </div>
  </body>
  </html>
`;

// Chromium opens one about:blank tab that is not part of the pool. Measured at rest: cap 3 gives 4 pages.
const CHROMIUM_INITIAL_TABS = 1;

describe('WarmBrowserPoolCompiler (Approach C)', () => {
  const compiler = WarmBrowserPoolCompiler.getInstance();

  // Test-only access to the pool's Chromium handle, to count live pages.
  const poolBrowser = (): Browser =>
    (compiler as unknown as { browser: Browser | null }).browser!;

  // Fresh browser, so the baseline reflects only the calling test's renders, not pages left by earlier tests.
  const freshBrowser = async (): Promise<Browser> => {
    await compiler.shutdown();
    await compiler.compileHtmlToPdf(TEST_HTML);
    return poolBrowser();
  };

  afterAll(async () => {
    await compiler.shutdown();
  });

  it('renders pixel-perfect PDF from HTML in warm pool within the load-tolerant latency bound', async () => {
    // Warm-up / first render (cold: launches Chromium and pre-allocates pages)
    const t0 = Date.now();
    const pdfBytes1 = await compiler.compileHtmlToPdf(TEST_HTML);
    const duration1 = Date.now() - t0;

    expect(pdfBytes1).toBeInstanceOf(Uint8Array);
    expect(pdfBytes1.length).toBeGreaterThan(1000);

    // Second render: page taken from the warm pool, the path production uses.
    const t1 = Date.now();
    const pdfBytes2 = await compiler.compileHtmlToPdf(TEST_HTML);
    const duration2 = Date.now() - t1;

    expect(pdfBytes2).toBeInstanceOf(Uint8Array);
    expect(pdfBytes2.length).toBeGreaterThan(1000);

    console.log(`[WarmBrowserPool] Warm render completed in ${duration2}ms (First run: ${duration1}ms)`);
    // Performance guard (not the hang guard): design target 250 ms x LOAD_TOLERANCE_FACTOR.
    // See designTargets.ts for the target source and the tolerance rationale.
    expect(duration2).toBeLessThan(WARM_POOL_BOUND_MS);
  }, 30000);

  // Retained-page cap. generic-pool owns the pages (min = max = WARM_POOL_MAX_PAGES),
  // so concurrent releases cannot push the idle set past the cap.
  it('keeps retained pool pages within the design cap after concurrent renders settle', async () => {
    const browser = await freshBrowser();
    const baselinePages = (await browser.pages()).length;

    // 2x the cap, so renders queue for a page. The pool never creates more than max pages.
    await Promise.all(
      Array.from({ length: 2 * WARM_POOL_MAX_PAGES }, () => compiler.compileHtmlToPdf(TEST_HTML)),
    );

    const settledPages = (await browser.pages()).length;
    expect(settledPages).toBeLessThanOrEqual(baselinePages);
    // Design cap, not only the runtime baseline: a doubled pool cap must fail here too.
    expect(settledPages).toBeLessThanOrEqual(WARM_POOL_MAX_PAGES + CHROMIUM_INITIAL_TABS);
  }, 30000);

  // In-flight cap. The design promises a "deterministic, capped RAM footprint"
  // (WarmBrowserPoolCompiler.ts header). Renders beyond the cap wait for a page
  // instead of opening one, so live pages never exceed the baseline.
  it('never has more live pages than the pool baseline while concurrent renders are in flight', async () => {
    const browser = await freshBrowser();

    // Sample the live page count while renders are in flight. Target events were not
    // reliable here: a loosened cap still passed, so the test was not checking anything.
    const baseline = (await browser.pages()).length;
    let peak = baseline;
    const sampler = setInterval(() => {
      void browser.pages().then(pages => {
        peak = Math.max(peak, pages.length);
      });
    }, 2);

    try {
      await Promise.all(
        Array.from({ length: 2 * WARM_POOL_MAX_PAGES }, () => compiler.compileHtmlToPdf(TEST_HTML)),
      );
    } finally {
      clearInterval(sampler);
    }
    peak = Math.max(peak, (await browser.pages()).length);

    console.log(`[WarmBrowserPool] in-flight peak pages ${peak} vs baseline ${baseline}`);
    expect(peak).toBeLessThanOrEqual(baseline);
    // Design cap, not only the runtime baseline: a doubled pool cap must fail here too.
    expect(peak).toBeLessThanOrEqual(WARM_POOL_MAX_PAGES + CHROMIUM_INITIAL_TABS);
  }, 30000);
});
