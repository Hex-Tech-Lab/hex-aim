/**
 * Design numbers used by the performance and memory tests. Every value cites
 * the file that sets it, so a design change is made in one place.
 *
 * Not a test file (no .test.ts suffix), so vitest does not collect it.
 */

/**
 * Warm Chromium pool render target. The design gives a range, not a p95:
 * "Typical latency: 120ms - 250ms" (packages/core/src/compilers/WarmBrowserPoolCompiler.ts:127;
 * also "~130-250ms" at :13). The top of the documented range is used as the target.
 */
const WARM_POOL_TARGET_MS = 250;

/**
 * pdf-lib vector fallback target: "sub-100ms PDF generation micro-service"
 * (docs/reports/WAVES_REASONING_PROCESS_AUDIT.md:79).
 */
const PDF_LIB_TARGET_MS = 100;

/**
 * Pool page cap: `config?.maxWarmPages || 3` (WarmBrowserPoolCompiler.ts:30).
 * Enforced on retained idle pages in releasePage (:112-122). Not enforced on
 * in-flight pages: acquirePage (:89-97) creates temporary pages when no idle
 * page is free.
 */
export const WARM_POOL_MAX_PAGES = 3;

/**
 * Load-tolerance multiplier applied to every latency target. 5 is the factor
 * the team already applied to the pdf-lib path when a 100 ms check flaked
 * under concurrent vitest load: 100 ms became 500 ms
 * (docs/history/THOS_2026-10-28_1635_WAVES_19_TO_22_AND_TELEGRAM_STABILIZATION.md:154-157).
 * One factor for both paths because the variance source is the same: parallel
 * suites sharing CPU and memory on one machine.
 */
const LOAD_TOLERANCE_FACTOR = 5;

/** Asserted bound for a warm pool render: target x tolerance (250 x 5). */
export const WARM_POOL_BOUND_MS = WARM_POOL_TARGET_MS * LOAD_TOLERANCE_FACTOR;

/** Asserted bound for a warm pdf-lib render: target x tolerance (100 x 5). */
export const PDF_LIB_WARM_BOUND_MS = PDF_LIB_TARGET_MS * LOAD_TOLERANCE_FACTOR;
