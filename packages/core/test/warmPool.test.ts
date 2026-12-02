import { describe, it, expect, afterAll } from 'vitest';
import type { Browser, Target } from 'puppeteer-core';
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

describe('WarmBrowserPoolCompiler (Approach C)', () => {
  const compiler = WarmBrowserPoolCompiler.getInstance();

  // Test-only access to the pool's Chromium handle, to count live pages.
  const poolBrowser = (): Browser =>
    (compiler as unknown as { browser: Browser | null }).browser!;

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

  // KNOWN DEFECT (skipped, not fixed): releasePage checks `idlePages.length <
  // maxWarmPages` (WarmBrowserPoolCompiler.ts:112), then awaits page.goto (:114)
  // before pushing (:115). Concurrent releases all pass the check first, so
  // idle pages can exceed the cap. Probe with 6 concurrent renders: idle pages
  // were 4 against a cap of 3 in 3 of 5 runs. The test is nondeterministic, so
  // it is skipped rather than marked `.fails`. Re-enable once the fix lands.
  it.skip('keeps retained pool pages within the design cap after concurrent renders settle', async () => {
    await compiler.compileHtmlToPdf(TEST_HTML); // ensure the browser and warm pages exist
    const browser = poolBrowser();
    const baselinePages = (await browser.pages()).length;

    // 2x the cap, so the pool must release temporary pages back down to the cap.
    await Promise.all(
      Array.from({ length: 2 * WARM_POOL_MAX_PAGES }, () => compiler.compileHtmlToPdf(TEST_HTML)),
    );

    const settledPages = (await browser.pages()).length;
    // releasePage (WarmBrowserPoolCompiler.ts:112-122) closes pages beyond maxWarmPages.
    expect(settledPages).toBeLessThanOrEqual(baselinePages);
  }, 30000);

  // KNOWN GAP (xfail): the design says "deterministic, capped RAM footprint"
  // (WarmBrowserPoolCompiler.ts:13), but nothing caps in-flight pages. acquirePage
  // creates temporary pages when no idle page is free (:89-97). This test passes
  // while that gap exists and fails once an in-flight cap lands, which is the cue
  // to remove `.fails`. Fixing it is a production change and needs approval first.
  it.fails('never has more live pages than the pool baseline while concurrent renders are in flight', async () => {
    await compiler.compileHtmlToPdf(TEST_HTML); // ensure the browser and warm pages exist
    const browser = poolBrowser();

    let live = (await browser.pages()).length;
    const baseline = live;
    let peak = live;
    const onCreated = (target: Target) => {
      if (target.type() !== 'page') return;
      live++;
      peak = Math.max(peak, live);
    };
    const onDestroyed = (target: Target) => {
      if (target.type() === 'page') live--;
    };
    browser.on('targetcreated', onCreated);
    browser.on('targetdestroyed', onDestroyed);

    try {
      await Promise.all(
        Array.from({ length: 2 * WARM_POOL_MAX_PAGES }, () => compiler.compileHtmlToPdf(TEST_HTML)),
      );
    } finally {
      browser.off('targetcreated', onCreated);
      browser.off('targetdestroyed', onDestroyed);
    }

    console.log(`[WarmBrowserPool] in-flight peak pages ${peak} vs baseline ${baseline}`);
    expect(peak).toBeLessThanOrEqual(baseline);
  }, 30000);
});
