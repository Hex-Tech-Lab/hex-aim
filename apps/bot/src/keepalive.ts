/**
 * Daily Redis keep-alive and alert.
 *
 * Free Upstash Redis databases are archived after at least 30 days with no traffic. The bot's
 * own database (hex-aim-prod) was archived on 12 Dec 2026 after a quiet spell. A cron trigger
 * writes one small key to every configured database once a day, so none of them goes idle, and
 * posts a Telegram alert the moment a database stops answering, long before an archive notice.
 *
 * Targets: the bot's own database (UPSTASH_REDIS_REST_URL/TOKEN, or the Vercel KV_REST_API_*
 * aliases), plus any others listed in the KEEPALIVE_REDIS_TARGETS secret as a JSON array of
 * { "name", "url", "token" }. Tokens and URLs never appear in logs or alerts; only names do.
 */

export interface RedisTarget {
  name: string;
  url: string;
  token: string;
}

export interface KeepAliveEnv {
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  KV_REST_API_URL?: string;
  KV_REST_API_TOKEN?: string;
  KEEPALIVE_REDIS_TARGETS?: string;
  REDIS_PREFIX?: string;
  TELEGRAM_BOT_TOKEN?: string;
  OPS_ALERT_CHAT_ID?: string;
  AGY_ACK_CHAT_ID?: string;
}

export interface PingResult {
  name: string;
  ok: boolean;
  detail: string;
}

export interface KeepAliveReport {
  results: PingResult[];
  problems: string[];
  alerted: boolean;
}

export interface KeepAliveDeps {
  fetch?: typeof fetch;
  now?: () => number;
}

/** The key each ping writes; it expires on its own after 30 days. */
export const KEEPALIVE_KEY = 'ops:keepalive:last';
export const KEEPALIVE_TTL_SECONDS = 30 * 24 * 60 * 60;
export const KEEPALIVE_TIMEOUT_MS = 10_000;

function clean(v: string | undefined): string {
  return (v ?? '').trim();
}

/** A name shown in logs and alerts: plain words only, so a pasted URL or token can't end up there. */
const SAFE_NAME = /^[A-Za-z0-9 _.-]{1,40}$/;
/** Telegram rejects messages over 4096 characters. */
export const ALERT_MAX_CHARS = 3500;

/** Shortest token piece treated as a leak when it shows up in a name. */
const MIN_SECRET_OVERLAP = 8;

/** A name is shown only if it is plain words and holds no configured token, nor a long piece of one. */
export function isSafeName(name: string, secrets: readonly string[]): boolean {
  if (!SAFE_NAME.test(name)) return false;
  const lower = name.toLowerCase();
  return !secrets.some((raw) => {
    const s = raw.toLowerCase();
    if (s.length < MIN_SECRET_OVERLAP) return false;
    if (lower.includes(s)) return true;
    // A name may hold only part of a token: reject any 8-character run shared with it.
    for (let i = 0; i + MIN_SECRET_OVERLAP <= lower.length; i++) {
      if (s.includes(lower.slice(i, i + MIN_SECRET_OVERLAP))) return true;
    }
    return false;
  });
}

function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Builds the list of databases to keep awake, and notes anything misconfigured. */
export function keepAliveTargets(env: KeepAliveEnv): { targets: RedisTarget[]; problems: string[] } {
  const targets: RedisTarget[] = [];
  const problems: string[] = [];

  // Take the URL and token as one pair, never one from each, so they always belong to the same database.
  const upstash = { url: clean(env.UPSTASH_REDIS_REST_URL), token: clean(env.UPSTASH_REDIS_REST_TOKEN) };
  const kv = { url: clean(env.KV_REST_API_URL), token: clean(env.KV_REST_API_TOKEN) };
  const bot = upstash.url && upstash.token ? upstash : kv.url && kv.token ? kv : null;
  if (!bot) {
    problems.push("the bot's own Redis URL or token is not set");
  } else if (!isHttps(bot.url)) {
    problems.push("the bot's own Redis URL is not https, so it was not pinged");
  } else {
    targets.push({ name: 'bot', url: bot.url, token: bot.token });
  }

  const raw = clean(env.KEEPALIVE_REDIS_TARGETS);
  if (raw) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    if (!Array.isArray(parsed)) {
      problems.push('KEEPALIVE_REDIS_TARGETS is not a JSON array');
    } else {
      // Every configured token, so a name that holds one (or a piece of one) is never shown.
      const secrets = [upstash.token, kv.token, clean(env.TELEGRAM_BOT_TOKEN)];
      for (const entry of parsed) {
        const t = (entry ?? {}) as Record<string, unknown>;
        if (typeof t.token === 'string') secrets.push(t.token.trim());
      }
      parsed.forEach((entry, i) => {
        const e = (entry ?? {}) as Record<string, unknown>;
        const name = typeof e.name === 'string' && isSafeName(e.name.trim(), secrets) ? e.name.trim() : `target ${i + 1}`;
        const url = typeof e.url === 'string' ? e.url.trim() : '';
        const token = typeof e.token === 'string' ? e.token.trim() : '';
        if (!url || !token) {
          problems.push(`${name} in KEEPALIVE_REDIS_TARGETS has no url or token`);
          return;
        }
        if (!isHttps(url)) {
          problems.push(`${name} in KEEPALIVE_REDIS_TARGETS is not https, so it was not pinged`);
          return;
        }
        if (targets.some((t) => t.url === url)) return;
        targets.push({ name, url, token });
      });
    }
  }
  return { targets, problems };
}

/** Writes one small key with a 30-day expiry. Any traffic counts as activity for Upstash. */
export async function pingRedis(target: RedisTarget, prefix: string, deps: KeepAliveDeps = {}): Promise<PingResult> {
  const doFetch = deps.fetch ?? fetch;
  const now = (deps.now ?? Date.now)();
  try {
    const res = await doFetch(target.url.replace(/\/+$/, ''), {
      method: 'POST',
      headers: { Authorization: `Bearer ${target.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(['SET', `${prefix}${KEEPALIVE_KEY}`, new Date(now).toISOString(), 'EX', String(KEEPALIVE_TTL_SECONDS)]),
      signal: AbortSignal.timeout(KEEPALIVE_TIMEOUT_MS),
    });
    if (!res.ok) return { name: target.name, ok: false, detail: `HTTP ${res.status}` };
    const body = (await res.json().catch(() => null)) as { result?: unknown; error?: unknown } | null;
    if (body && body.result === 'OK') return { name: target.name, ok: true, detail: 'OK' };
    return { name: target.name, ok: false, detail: body && typeof body.error === 'string' ? 'Redis error' : 'unexpected reply' };
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return { name: target.name, ok: false, detail: timedOut ? 'no answer within 10 s' : 'could not connect' };
  }
}

/** Chat for ops alerts: OPS_ALERT_CHAT_ID, else the first chat in AGY_ACK_CHAT_ID. */
export function alertChatId(env: KeepAliveEnv): string | undefined {
  const own = clean(env.OPS_ALERT_CHAT_ID);
  if (own) return own;
  return clean(env.AGY_ACK_CHAT_ID).split(',').map((c) => c.trim()).find(Boolean);
}

export async function sendOpsAlert(env: KeepAliveEnv, text: string, deps: KeepAliveDeps = {}): Promise<boolean> {
  const token = clean(env.TELEGRAM_BOT_TOKEN);
  const chatId = alertChatId(env);
  if (!token || !chatId) {
    console.error('[KeepAlive] cannot send the alert: TELEGRAM_BOT_TOKEN or an alert chat is not set');
    return false;
  }
  const doFetch = deps.fetch ?? fetch;
  try {
    const res = await doFetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(KEEPALIVE_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`[KeepAlive] Telegram alert failed: HTTP ${res.status}`);
      return false;
    }
    // Telegram can answer HTTP 200 with { ok: false }. Only ok === true counts as delivered.
    const body = (await res.json().catch(() => null)) as { ok?: unknown } | null;
    if (body?.ok !== true) {
      console.error('[KeepAlive] Telegram alert failed: Telegram did not confirm delivery');
      return false;
    }
    return true;
  } catch {
    console.error('[KeepAlive] Telegram alert failed: could not connect');
    return false;
  }
}

/** One cron run: ping every database, log the outcome, alert on any failure. */
export async function runKeepAlive(env: KeepAliveEnv, deps: KeepAliveDeps = {}): Promise<KeepAliveReport> {
  const { targets, problems } = keepAliveTargets(env);
  const prefix = env.REDIS_PREFIX ?? '';
  const results = await Promise.all(targets.map((t) => pingRedis(t, prefix, deps)));
  const failed = results.filter((r) => !r.ok);

  for (const r of results) {
    if (r.ok) console.log(`[KeepAlive] ${r.name}: OK`);
    else console.error(`[KeepAlive] ${r.name}: FAILED (${r.detail})`);
  }
  for (const p of problems) console.error(`[KeepAlive] config: ${p}`);

  let alerted = false;
  if (failed.length || problems.length) {
    const lines = [
      '⚠️ Redis keep-alive needs attention',
      ...failed.map((r) => `• ${r.name}: ${r.detail}`),
      ...problems.map((p) => `• ${p}`),
      'A free Upstash database is archived after about 30 idle days, so fix this before then.',
    ];
    let text = lines.join('\n');
    if (text.length > ALERT_MAX_CHARS) text = `${text.slice(0, ALERT_MAX_CHARS)}\n… (more in the Worker log)`;
    alerted = await sendOpsAlert(env, text, deps);
    if (!alerted) {
      // Throwing reports the run to Sentry (the scheduled handler is wrapped), so a lost alert is still seen.
      throw new Error(`Redis keep-alive found ${failed.length + problems.length} problem(s) and the Telegram alert could not be sent`);
    }
  }
  return { results, problems, alerted };
}
