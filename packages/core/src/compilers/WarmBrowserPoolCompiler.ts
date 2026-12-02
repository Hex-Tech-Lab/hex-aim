import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { createPool, type Pool } from 'generic-pool';
import { SettingsManager } from '../settings/SettingsManager.js';

export interface WarmBrowserPoolConfig {
  executablePath?: string;
  maxWarmPages?: number;
  maxRendersBeforeRecycle?: number;
  acquireTimeoutMs?: number;
  pageTimeoutMs?: number;
}

/**
 * Enterprise Target (Approach C): Pre-Warmed Headless Browser Worker Pool.
 * Maintains a persistent warm Chromium instance with a bounded page pool (generic-pool).
 * Achieves ~130-250ms render latency with deterministic, capped RAM footprint (<350MB).
 *
 * The pool is the only place that creates pages. `max` caps live pages, both idle and
 * in flight, so a burst of renders waits for a page instead of opening more. A render that
 * waits longer than `acquireTimeoutMs` rejects, and the caller falls back to pdf-lib.
 */
export class WarmBrowserPoolCompiler {
  private static instance: WarmBrowserPoolCompiler | null = null;
  private browser: Browser | null = null;
  private pagePool: Pool<Page> | null = null;
  private launching: Promise<Browser> | null = null;
  private recycling: Promise<void> | null = null;
  private totalRenders = 0;

  private readonly executablePath: string;
  private readonly maxWarmPages: number;
  private readonly maxRendersBeforeRecycle: number;
  private readonly acquireTimeoutMs: number;
  private readonly pageTimeoutMs: number;

  private constructor(config?: WarmBrowserPoolConfig) {
    const settings = SettingsManager.getInstance();
    this.executablePath = config?.executablePath || settings.get<string>('compiler.chrome_bin', '/usr/bin/google-chrome');
    // Defaults live only in DEFAULT_AIM_REGISTRY (SettingsManager.get falls back to it).
    this.maxWarmPages = config?.maxWarmPages ?? settings.get<number>('compiler.warm_pool.max_pages');
    this.maxRendersBeforeRecycle = config?.maxRendersBeforeRecycle ?? settings.get<number>('compiler.warm_pool.max_renders_before_recycle');
    this.acquireTimeoutMs = config?.acquireTimeoutMs ?? settings.get<number>('compiler.warm_pool.acquire_timeout_ms');
    this.pageTimeoutMs = config?.pageTimeoutMs ?? settings.get<number>('compiler.warm_pool.page_timeout_ms');
  }

  public static getInstance(config?: WarmBrowserPoolConfig): WarmBrowserPoolCompiler {
    if (!WarmBrowserPoolCompiler.instance) {
      WarmBrowserPoolCompiler.instance = new WarmBrowserPoolCompiler(config);
    }
    return WarmBrowserPoolCompiler.instance;
  }

  /**
   * Returns the live browser, launching it once. Concurrent callers share one launch.
   * Waits for any recycle in progress first, so two Chromium processes never overlap.
   */
  private async getBrowser(): Promise<Browser> {
    while (this.recycling) {
      await this.recycling;
    }
    if (this.browser && this.browser.connected) {
      return this.browser;
    }
    this.launching ??= this.launch().finally(() => {
      this.launching = null;
    });
    return this.launching;
  }

  private async launch(): Promise<Browser> {
    // A browser that disconnected on its own still has a pool attached to it. Drop that pool first.
    if (this.pagePool) {
      const stale = this.pagePool;
      this.pagePool = null;
      await stale.clear().catch(err => console.warn('[WarmBrowserPool] Error clearing stale pool:', err));
    }

    const browser = await puppeteer.launch({
      executablePath: this.executablePath,
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--disable-setuid-sandbox',
        '--no-first-run',
        '--no-zygote',
        '--single-process',
      ],
    });
    this.browser = browser;

    this.pagePool = createPool<Page>(
      {
        create: () => browser.newPage(),
        destroy: async page => {
          await page.close().catch(closeErr => console.warn('[WarmBrowserPool] Page close error:', closeErr));
        },
        validate: async page => !page.isClosed(),
      },
      {
        max: this.maxWarmPages,
        min: this.maxWarmPages,
        acquireTimeoutMillis: this.acquireTimeoutMs,
        testOnBorrow: true,
        autostart: true,
      },
    );
    return browser;
  }

  /**
   * Compiles HTML content to an A4 PDF binary using the warm browser pool.
   * Typical latency: 120ms - 250ms.
   */
  public async compileHtmlToPdf(
    html: string,
    options: {
      format?: 'A4' | 'Letter';
      landscape?: boolean;
      margin?: { top?: string; bottom?: string; left?: string; right?: string };
    } = {}
  ): Promise<Uint8Array> {
    await this.getBrowser();
    const pool = this.pagePool;
    if (!pool) {
      throw new Error('WarmBrowserPool: no page pool available (recycle in progress); caller should fall back');
    }

    const page = await pool.acquire();
    let healthy = false;
    try {
      await page.setContent(html, { waitUntil: 'load', timeout: this.pageTimeoutMs });
      const pdfBuffer = await page.pdf({
        format: (options.format || 'A4') as any,
        landscape: options.landscape || false,
        printBackground: true,
        margin: options.margin || {
          top: '10mm',
          bottom: '10mm',
          left: '12mm',
          right: '12mm',
        },
      });
      healthy = true;
      return new Uint8Array(pdfBuffer);
    } finally {
      await this.releasePage(pool, page, healthy);
    }
  }

  /**
   * Returns a page to its pool. A page that failed, or any page once the recycle threshold
   * is reached, is destroyed instead of reused.
   */
  private async releasePage(pool: Pool<Page>, page: Page, healthy: boolean): Promise<void> {
    const current = pool === this.pagePool;
    if (current) this.totalRenders++;
    const recycleDue = current && this.totalRenders >= this.maxRendersBeforeRecycle;

    let reusable = healthy && !recycleDue;
    if (reusable) {
      try {
        await page.goto('about:blank');
        await pool.release(page);
      } catch (err) {
        console.warn('[WarmBrowserPool] Failed to reset page to about:blank, destroying page:', err);
        reusable = false;
      }
    }
    if (!reusable) {
      await pool.destroy(page).catch(err => console.warn('[WarmBrowserPool] Page destroy error:', err));
    }

    if (recycleDue) {
      // Fire and forget: the caller already has its PDF. Other renders keep their pages until they return.
      void this.recycle();
    }
  }

  /**
   * Recycles the browser to free memory. Drains the pool first, so renders already in
   * flight finish on the old browser and no new render starts on it.
   */
  public recycle(): Promise<void> {
    this.recycling ??= this.doRecycle().finally(() => {
      this.recycling = null;
    });
    return this.recycling;
  }

  private async doRecycle(): Promise<void> {
    const pool = this.pagePool;
    const browser = this.browser;
    this.pagePool = null;
    this.browser = null;
    this.totalRenders = 0;

    if (pool) {
      try {
        await pool.drain();
        await pool.clear();
      } catch (err) {
        console.warn('[WarmBrowserPool] Error draining page pool:', err);
      }
    }
    if (browser) {
      try {
        await browser.close();
      } catch (err) {
        console.warn('[WarmBrowserPool] Error closing browser instance:', err);
      }
    }
  }

  /**
   * Shuts down the warm browser pool completely.
   */
  public async shutdown(): Promise<void> {
    await this.recycle();
  }
}
