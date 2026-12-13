# ADR: wire Sentry error reporting across all Worker and adapter failure paths

Date: December 13, 2026 at 14:06 EET (`2026-12-13T14:06:44+02:00`), Cairo.
Status: Proposed (read-only plan; awaiting founder approval and `SENTRY_DSN` provisioning).

## Overview

This ADR defines how `hex-aim` will wire Sentry error reporting into the Cloudflare Worker (`apps/bot/src/worker.ts`) and every downstream failure path across `apps/bot` and `packages/adapters`. It documents the verified `@sentry/cloudflare` (`11.27.0`) Worker API, provides a line-accurate inventory of every `catch` block, non-2xx return, and fail-closed or console-only branch, specifies the `sentry.dsn` settings-registry contract (no default, failing loudly when missing), compares three implementation options, and lists the exact planned changes.

> [!IMPORTANT]
> No DSN is configured yet. Never hardcode, print, or default a DSN in code, tests, logs, or documentation.

## 1. Official `@sentry/cloudflare` SDK API (v11.27.0)

Docs were checked on Context7 (`context7.com`) and Sentry's Cloudflare guide (`docs.sentry.io/platforms/javascript/guides/cloudflare/`), then verified directly against the published `@sentry/cloudflare@11.27.0` package metadata, TypeScript declarations (`build/types/*.d.ts`), and ESM build (`build/esm/prod/*.js`).

### Prerequisites in `apps/bot/wrangler.jsonc`

`@sentry/cloudflare` requires `AsyncLocalStorage` via `"nodejs_compat"` or `"nodejs_als"`. `apps/bot/wrangler.jsonc` already declares `"compatibility_flags": ["nodejs_compat"]` and `"compatibility_date": "2026-10-01"`, so no compatibility flag migration is needed.

### Initialization (`init` vs `withSentry`)

Unlike Node.js, Cloudflare Workers do not expose secret bindings (`env`) at module load time. In `@sentry/cloudflare@11.27.0`, `init` is exported in `index.d.ts` only as `_INTERNAL_init` (`init(userOptions: CloudflareOptions): CloudflareClient | undefined` in `sdk.d.ts`); public Worker instrumentation uses `withSentry`, which initializes a per-invocation `CloudflareClient` using `env`:

```ts
// @sentry/cloudflare@11.27.0 — build/types/withSentry.d.ts
export declare function withSentry<
  Env = DefaultEnv,
  QueueHandlerMessage = unknown,
  CfHostMetadata = unknown,
  T extends AnyExportedHandler | WorkerEntrypointConstructor<any, any> =
    ExportedHandler<Env, QueueHandlerMessage, CfHostMetadata> | WorkerEntrypointConstructor<Env>,
  O = unknown
>(
  optionsCallback: (env: ResolveEnv<T, Env>) => StrictCloudflareOptions<O> | undefined,
  handler: T
): T;
```

### Wrapping `fetch` and `scheduled` handlers

`withSentry` (`build/esm/prod/withSentry.js`) sets the `AsyncLocalStorage` context strategy and calls `instrumentExportedHandlerFetch`, `instrumentExportedHandlerScheduled`, `instrumentExportedHandlerEmail`, `instrumentExportedHandlerQueue`, and `instrumentExportedHandlerTail` on the exported handler object.

```ts
import * as Sentry from '@sentry/cloudflare';

export default Sentry.withSentry<Env>(
  (env) => ({
    dsn: requireSentryDsn(env),
    tracesSampleRate: 1.0,
    environment: env.SENTRY_ENVIRONMENT ?? 'production',
    release: env.CF_VERSION_METADATA?.id,
    integrations: [
      Sentry.cronTriggersIntegration(), // optional when a scheduled handler is added
    ],
  }),
  {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
      // ...
    },
    async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
      // ...
    },
  } satisfies ExportedHandler<Env>,
);
```

- `instrumentExportedHandlerFetch` (`instrumentFetch.js`) proxies `fetch`, wraps `ctx` with `instrumentContext(ctx)`, resolves `getFinalOptions(optionsCallback(env), env)`, and executes inside `wrapRequestHandlerWithInit`, automatically capturing unhandled errors and HTTP server spans.
- `instrumentExportedHandlerScheduled` (`instrumentScheduled.js`) proxies `scheduled`, starts an isolation scope and `function` span with `faas.cron`, optionally triggers `cronTriggersIntegration` check-ins (`in_progress` -> `ok` / `error`), captures unhandled errors (`Sentry.captureException(e, { mechanism: { handled: false, type: 'auto.faas.cloudflare.scheduled' } })`) before rethrowing, and flushes via `waitUntil(flushAndDispose(client))` in `finally`.
- Note: `apps/bot/src/worker.ts` currently defines only `fetch` (no `scheduled` handler yet). Wiring `withSentry` around `ExportedHandler<Env>` automatically protects `scheduled` as soon as one is added (for example, Wave 2 attribution reminders).

### Capturing caught exceptions (`captureException`)

Re-exported from `@sentry/core@11.27.0`:

```ts
export declare function captureException(
  exception: unknown,
  hint?: ExclusiveEventHintOrCaptureContext
): string;
```

Also available for non-exception fail-closed / degraded branches:

```ts
export declare function captureMessage(
  message: string,
  captureContext?: CaptureContext | SeverityLevel
): string;
```

### Flushing with `waitUntil`

`CloudflareClient.flush` (`build/types/client.d.ts` and `@sentry/core@11.27.0`):

```ts
flush(timeout?: number): Promise<boolean>;
```

Inside `withSentry`:

- `instrumentContext(ctx)` wraps `ctx.waitUntil` with `makeFlushLock(ctx)` (`build/esm/prod/flush.js`) so every background promise registered via `ctx.waitUntil(...)` acquires a flush lock.
- At the end of `fetch` (and in `finally` of `scheduled`), the SDK calls `getOriginalWaitUntil(ctx)(flushAndDispose(client))` with a default `2000` ms timeout, ensuring queued events drain after both the response and all tracked `waitUntil` tasks settle without deadlocking.
- For execution outside `withSentry` (notably the Vercel Node fallback in `apps/bot/src/api/webhook/telegram.ts:7-50`, which passes a custom `executionCtx = { waitUntil(p) { asyncTasks.push(p); } }` and awaits `Promise.allSettled(asyncTasks)`), or any manual background continuation, explicitly register `ctx.waitUntil(Sentry.flush(2000))` in `finally` and capture any error inside the async callback passed to `ctx.waitUntil(...)`.

## 2. Failure-path inventory

Every `catch` block, non-2xx HTTP return, and fail-closed or console-only branch in the four requested scopes is listed below with verified file paths and line numbers.

> [!NOTE]
> `apps/bot/src/qstashSignature.ts` is not on `master` yet; it lives on unmerged Wave 1 branches `fix/qstash-on-ack` and `fix/qstash-signature-verify`. Both `master` and `fix/qstash-on-ack` failure paths in `apps/bot/src/worker.ts` are documented below.

### `apps/bot/src/worker.ts` (current `master` working tree)

| Lines | Kind | Current behavior | Sentry gap |
|---|---|---|---|
| `97-102` | `catch (err: any)` (`POST /api/telegram/acknowledge`) | Returns `500` JSON with `err?.message`; no `console.error` | Unreported |
| `424-429` | Non-ok `fileRes` (`Telegram getFile`) | Silently keeps `tg-file://...` fallback; no log | Silent degradation |
| `430-432` | `catch (err)` (`Telegram getFile`) | `console.warn` only; keeps `tg-file://...` | Console-only |
| `513-515` | `.catch(err => ...)` (`deleteMessage` receipt notice) | `console.warn` only | Console-only |
| `577-583` | `catch (err: any)` (`runUnifiedBatch` background task) | `console.error` + sends Telegram failure notice | Console-only |
| `588` | `.catch(() => {})` (`redis.del` lock release in `finally`) | Silently swallowed | Silent swallow |
| `595-597` | `else { runUnifiedBatch(); }` (missing `_ctx.waitUntil`) | Un-awaited floating promise; rejections unobserved | Unobserved rejection |
| `613-619` | `catch (err)` (`POST /webhook/telegram`) | `console.error` + returns `500` JSON | Console-only |
| `635-641` | `catch (err)` (`POST /jobs/process-assessment`) | `console.error` + returns `500` JSON | Console-only |
| `644` | Unmatched route return | Returns `404 Not Found` (`text/plain`); no log | Unlogged 404 |

Additional paths on unmerged `fix/qstash-on-ack:apps/bot/src/worker.ts`:

| Lines | Kind | Current behavior | Sentry gap |
|---|---|---|---|
| `87-90` | Fail-closed auth (`POST /api/telegram/acknowledge`) | `console.error` + returns `401` JSON | Console-only |
| `95-98` | Missing `chatId` (`POST /api/telegram/acknowledge`) | `console.error` + returns `400` JSON | Console-only |
| `124-127` | Fail-closed secret (`POST /webhook/telegram`) | `console.error` + returns `401 Unauthorized` | Console-only |
| `657-663` | Fail-closed QStash signature (`!verdict.ok`) | `console.error` + returns `401` or `500` JSON | Console-only (drops inner SDK error) |
| `668-674` | Missing `Upstash-Message-Id` header | `console.error` + returns `400` JSON | Console-only |
| `678-684` | Missing/invalid `qstash.replay.ttl_seconds` | `console.error` + returns `500` JSON | Console-only |
| `688-694` | `!claimStorage.atomicClaims` fail-closed guard | `console.error` + returns `503` JSON | Console-only |
| `704-708` | Replay claim `state === 'pending'` (in-flight retry) | `console.warn` + returns `409` JSON | Console-only |
| `722-724` | `catch (completeErr)` (`completeQStashDelivery`) | `console.error` only; swallows error | Console-only |
| `735-737` | `catch (releaseErr)` (`releaseQStashDelivery`) | `console.error` only; swallows error | Console-only |
| `730-744` | Outer `catch (err)` (`POST /jobs/process-assessment`) | `console.error` + returns `500` JSON | Console-only |

Adjacent route/handler modules invoked directly by `worker.ts` (included for completeness):

- `apps/bot/src/handlers/diagHandler.ts`: lines `15-21` (`!apiKey`, `logLoudFailure` + `500`), `45-52` (`!pingRes.ok`, `logLoudFailure` + `pingRes.status`), `65-71` (`catch`, `logLoudFailure` + `502`), `76-81` (`!apiKey`, `500` with no log), `91-97` (`catch`, `logLoudFailure` + `502`).
- `apps/bot/src/handlers/voiceHandler.ts`: lines `13-15` (`!voice?.file_id`, `400` with no log), `78-85` (`catch`, `console.error` + `500`).
- `apps/bot/src/handlers/callbackHandler.ts`: lines `65-67` (`answerCallbackQuery` `.catch` -> `console.warn`), `228` (`deleteMessage` `.catch(() => {})` silent swallow).
- `apps/bot/src/handlers/sessionHandler.ts`: lines `44-46`, `59-61`, `119-121`, `134-136` (`catch` / `.catch` -> `console.warn` only).
- `apps/bot/src/handlers/attribution.ts`: lines `141-143` (throws when `!storage.saveAttributionState`).

### `apps/bot/src/qstashSignature.ts` (`fix/qstash-on-ack` and `fix/qstash-signature-verify`)

| Lines | Kind | Current behavior | Sentry gap |
|---|---|---|---|
| `37-39` | Fail-closed config check | Returns `{ ok: false, status: 500, reason: 'signing_keys_missing' }`; no log | Unreported misconfiguration |
| `40-42` | Fail-closed config check | Returns `{ ok: false, status: 500, reason: 'destination_url_missing' }`; no log | Unreported misconfiguration |
| `43-45` | Fail-closed header check | Returns `{ ok: false, status: 401, reason: 'missing_signature' }`; no log | Unreported auth failure |
| `53-56` | `catch` around `receiver.verify(...)` | Swallows SDK error, returns `{ ok: false, status: 401, reason: 'invalid_signature' }` | Underlying `SignatureError` / runtime error lost |

### `apps/bot/src/jobs/processAssessment.ts`

| Lines | Kind | Current behavior | Sentry gap |
|---|---|---|---|
| `405-410` | Non-ok `imgRes` (image fetch in `processBatchAssessmentJob`) | Falls through using raw URL; no log | Silent degradation |
| `411-413` | `catch (fetchErr)` (base64 inline in `processBatchAssessmentJob`) | `console.warn` only; sends raw URL | Console-only |
| `454-457` | `else` (`!res.ok` from OpenRouter partition call) | `settings.logLoudFailure(...)` (`console.error` only); continues with empty partition | Console-only |
| `458-460` | `catch (partErr)` (OpenRouter partition fetch/JSON parse) | `settings.logLoudFailure(...)` (`console.error` only); continues with empty partition | Console-only |

### `packages/adapters/src/*`

| File | Lines | Kind | Current behavior | Sentry gap |
|---|---|---|---|---|
| `audio/AudioFactory.ts` | `27-30` | `catch (err)` | `console.warn` + silent fallback to `MockAudioAdapter` | Console-only silent fallback |
| `audio/MockAudioAdapter.ts` | `19` | `throw` | Throws on empty audio buffer | Relies on caller |
| `audio/WhisperAudioAdapter.ts` | `21-23`, `31-33`, `51-54`, `57-59` | `throw` / `!res.ok` | Throws on missing key, empty buffer, HTTP error, missing `text` | Relies on caller |
| `media/telegramMedia.ts` | `61`, `64`, `71` | `throw` / `!res.ok` | Throws on `getFile` HTTP error, missing `file_path`, unset token | Relies on caller |
| `messaging/DubLinkAdapter.ts` | `22-24`, `40-42`, `46-48` | Missing key / `!res.ok` / `catch` | Silently returns `targetUrl`; no log or capture | Silent swallow |
| `messaging/MessagingFactory.ts` | `30-32`, `42-44` | `catch (err)` | `console.warn` + silent fallback to `MockMessagingAdapter` | Console-only silent fallback |
| `messaging/TelegramMessagingAdapter.ts` | `25-29` | `!res.ok` (`callApi`) | `console.error` + throws | Console-only before throw |
| `messaging/TelegramMessagingAdapter.ts` | `63-65` | `catch` (`deleteMessage`) | Silently returns `false`; no log | Silent swallow |
| `messaging/TelegramMessagingAdapter.ts` | `76-78`, `81-84` | `.catch` / `catch` (`deleteMessages`) | `console.warn` only; returns `false` on outer catch | Console-only |
| `messaging/TelegramMessagingAdapter.ts` | `188-190` | `catch` (`sendDiagnosticCard` `sendPhoto`) | Silently falls back to `sendMessage`; no log | Silent fallback |
| `messaging/TelegramMessagingAdapter.ts` | `211-213` | `catch` (`sendPhotoPrompt` `sendPhoto`) | Silently falls back to `sendMessage`; no log | Silent fallback |
| `messaging/TelegramMessagingAdapter.ts` | `239-243` | `!res.ok` (`sendDocument` FormData) | `console.error` + throws | Console-only before throw |
| `messaging/TelegramMessagingAdapter.ts` | `346-350`, `363-367` | `catch (docErr)` (PDF delivery) | `console.error` + notifies chat + rethrows | Console-only before rethrow |
| `messaging/WhatsAppMessagingAdapter.ts` | `21-26` | `throw` | Throws when `accessToken` or `phoneNumberId` missing | Relies on caller |
| `messaging/WhatsAppMessagingAdapter.ts` | `49-60` | `!res.ok` + `catch` (`54-56`) | Inner `catch` swallows JSON parse error; `console.error` + throws | Inner swallow; console-only |
| `messaging/WhatsAppMessagingAdapter.ts` | `173-177` | Buffer fallback | `console.warn` + sends text message instead of file | Console-only |
| `messaging/WhatsAppMessagingAdapter.ts` | `303-309` | Fail-closed `verifyWebhookSignature` | `console.warn` on missing `appSecret` (`304`), returns `false` | Console-only |
| `messaging/WhatsAppMessagingAdapter.ts` | `319-321` | `catch` (`verifyWebhookSignature`) | Silently returns `false` (HMAC / `timingSafeEqual` error) | Silent swallow |
| `queue/DirectExecutionQueueAdapter.ts` | `27-29` | `catch (err)` inside `setTimeout` | `console.error` only; detached job never rejects to caller | Detached silent failure |
| `queue/QueueFactory.ts` | `27-29` | `catch (err)` | `console.warn` + silent fallback to `DirectExecutionQueueAdapter` | Console-only silent fallback |
| `storage/GitStateStorageAdapter.ts` | `39-41` | `catch` (`readJson`) | Silently returns `null` on corrupt/unreadable JSON | Silent swallow |
| `storage/StorageFactory.ts` | `30-32` | `catch (err)` | `console.warn` + silent fallback to Git/Memory | Console-only silent fallback |
| `vision/GeminiVisionAdapter.ts` | `83-86` | `catch` (image URL fetch) | Silently appends `[Image source: ...]` text fallback | Silent fallback |
| `vision/GeminiVisionAdapter.ts` | `104-108` | `!res.ok` | `console.error` + throws | Console-only before throw |
| `vision/GeminiVisionAdapter.ts` | `121-123` | `catch` (JSON parse) | Throws malformed JSON error (raw response dropped) | Relies on caller |
| `vision/OpenRouterVisionAdapter.ts` | `28-30`, `47-49`, `51-53` | `throw` | Throws on missing key or empty `imageUrls` | Relies on caller |
| `vision/OpenRouterVisionAdapter.ts` | `65` | `.catch(() => ref)` (`resolveMediaRef`) | Silently swallows media resolution error | Silent swallow |
| `vision/OpenRouterVisionAdapter.ts` | `79-81` | `catch (fetchErr)` (image inline) | `console.warn` only; uses raw URL | Console-only |
| `vision/OpenRouterVisionAdapter.ts` | `136-141`, `147-149`, `150-153` | `!res.ok` / empty choices / `catch (reqErr)` | `settings.logLoudFailure` (`console.error` only); tries next model | Console-only per-model failure |
| `vision/OpenRouterVisionAdapter.ts` | `156-163` | Exhausted cascade / empty content | `console.error` + throws | Console-only before throw |
| `vision/OpenRouterVisionAdapter.ts` | `178-181` | `catch (parseErr)` (JSON parse) | `console.error` + throws | Console-only before throw |
| `vision/VisionFactory.ts` | `26-29`, `38-41`, `52-55` | `catch` / `throw` | `console.error` + rethrows (`Zero Silent Fallback`) | Relies on caller |
| `vision/imageMime.ts` | `50-52` | `catch` (`new URL(url)`) | Silently returns `null` (falls back to `image/jpeg`) | Benign helper |

## 3. Settings-registry key for the DSN

- **Proposed key:** `sentry.dsn`
- **Why this name:** `SettingsManager.get(key)` converts dot-keys via `key.toUpperCase().replace(/\./g, '_')`, so `sentry.dsn` resolves directly to `SENTRY_DSN` (Cloudflare Worker secret name and Sentry convention) without an extra alias. Register `'sentry.dsn': ['SENTRY_DSN']` in `ENV_ALIASES` for explicitness, and bind `env.SENTRY_DSN` into `SettingsManager` in `worker.ts` alongside `SENTRY_DSN?: string` on `Env`.
- **No default:** Omit `sentry.dsn` from `DEFAULT_AIM_REGISTRY`. Never provide a fallback URL, placeholder DSN, or empty-string default.
- **Fail loudly when missing:** Add `require(key: string): string` on `SettingsManager` (and a thin `requireSentryDsn(env)` helper in `apps/bot`) that reads `sentry.dsn` and throws `new Error("Missing required setting 'sentry.dsn' (SENTRY_DSN). Sentry is required; refusing to run silently.")` if `undefined` or blank. Calling `requireSentryDsn(env)` inside `Sentry.withSentry((env) => ({ dsn: requireSentryDsn(env), ... }), handler)` executes before `fetch` or `scheduled`, guaranteeing no route or background job can ever run silently without Sentry configured.

## 4. Option comparison (3 options)

| Dimension | Option A: `@sentry/cloudflare` SDK + Hexagonal `ErrorReporter` port | Option B: Hand-rolled HTTP Envelope/Store client via `fetch` | Option C: Cloudflare Logpush / Tail Worker -> Sentry |
|---|---|---|---|
| Handler & trace lifecycle | `withSentry` auto-wraps `fetch`, `scheduled`, `queue`, and `AsyncLocalStorage` request isolation | Must manually maintain trace context, scope isolation, and `scheduled`/`fetch` wrappers | No in-process request scope, breadcrumbs, or error mechanism metadata |
| `waitUntil` flushing | Built-in `makeFlushLock` + `flushAndDispose(2000)` via `getOriginalWaitUntil(ctx)` | Easy to drop envelopes or deadlock if `ctx.waitUntil` is wrapped inconsistently | Asynchronous delivery outside isolate, but only sees serialized console output |
| Stack traces & source maps | Full parsed stack frames, release binding (`CF_VERSION_METADATA`), and Sentry source maps | Must manually format Sentry exception frames/envelopes and maintain protocol changes | Plain log lines only; loses structured `Error` stack, causes, and tags |
| Hexagonal cleanliness | `ErrorReporter` port in `@hex-aim/types`/`@hex-aim/core` keeps adapters SDK-free | Still requires an adapter/port plus custom envelope serializer and retry logic | Zero code in adapters, but every path must still log structured JSON consistently |
| Infra / plan cost | Works on all Cloudflare Worker plans (free and paid); one npm dependency in `apps/bot` | Zero dependency, high maintenance burden | Logpush requires Cloudflare Enterprise; Tail Workers add another Worker to deploy |
| Verdict | **Recommended** | Reject (high drift/maintenance risk) | Reject (loses stack fidelity; Logpush gated) |

## 5. Six-point recommendation

1. **Wrap the Worker with `@sentry/cloudflare@^11.27.0` `withSentry`:** Export `Sentry.withSentry((env) => ..., { fetch, scheduled } satisfies ExportedHandler<Env>)` from `apps/bot/src/worker.ts` so every HTTP request and future Cron Trigger gets automatic `AsyncLocalStorage` isolation, unhandled exception capture, and `waitUntil` flushing.
2. **Enforce `sentry.dsn` with no default and fail-loud validation:** Add `SENTRY_DSN` to `Env`, resolve `sentry.dsn` via `SettingsManager.require('sentry.dsn')` inside `withSentry`'s options callback, and never print or default a DSN.
3. **Add a hexagonal `ErrorReporter` port for core and adapters:** Define `IErrorReporterPort` in `@hex-aim/types` and a lightweight `ErrorReporter` / `SettingsManager.logLoudFailure` bridge in `@hex-aim/core`, registered by `apps/bot/src/worker.ts` to forward to `Sentry.captureException` / `Sentry.captureMessage`. This instruments `packages/adapters/src/*` and `apps/bot/src/jobs/*` without adding `@sentry/cloudflare` as a dependency of `packages/core` or `packages/adapters`.
4. **Instrument every silent catch, non-2xx return, and fail-closed branch:** Separate genuine errors (`captureException` for `500`/`502`/`503`, QStash verify errors, Redis claim failures, adapter fallbacks, and swallowed catches) from expected client rejections (`captureMessage(..., 'warning')` or tagged events for `401` invalid secrets, `400` malformed payloads, and `409` in-flight QStash retries; skip noisy `404` scanner traffic unless on API/webhook prefixes) so Sentry alerts stay actionable without silent blind spots.
5. **Harden `waitUntil` and non-Worker entry points:** Replace the un-awaited `runUnifiedBatch()` fallback at `apps/bot/src/worker.ts:595-597` so it reports errors and rejects or awaits cleanly, and call `executionCtx.waitUntil(Sentry.flush(2000))` inside the Vercel Node fallback (`apps/bot/src/api/webhook/telegram.ts:35-41`).
6. **Ship in one-concern PRs behind secret provisioning:** Provision `SENTRY_DSN` on the Cloudflare Worker (`wrangler secret put SENTRY_DSN`) before deploying; land the `ErrorReporter` port + `SettingsManager.require` first, then `worker.ts` + `qstashSignature.ts` + `processAssessment.ts` + handlers, then `packages/adapters` instrumentation, each verified with Vitest and `wrangler deploy --dry-run`.

## 6. List of planned changes

No repository files were modified during this planning task. When approved, implement the following changes:

- **Secrets & config (founder action before deploy):**
  - Provision `SENTRY_DSN` via `wrangler secret put SENTRY_DSN` (and test/CI secret or Vitest mock).
  - Add `@sentry/cloudflare` (`^11.27.0`) to `apps/bot/package.json` dependencies.
- **`packages/types`:**
  - `packages/types/src/index.ts`: add `IErrorReporterPort` (`captureException(error, context?)`, `captureMessage(message, level?, context?)`).
- **`packages/core`:**
  - `packages/core/src/settings/SettingsManager.ts`: add `'sentry.dsn': ['SENTRY_DSN']` to `ENV_ALIASES` (with no `DEFAULT_AIM_REGISTRY` entry), add `require<T>(key: string): T` failing loudly when missing/empty, and forward `SettingsManager.logLoudFailure` to the registered error reporter.
  - `packages/core/src/observability/ErrorReporter.ts` (new) + `packages/core/src/index.ts`: process-wide `reportError` / `reportWarning` registry with `console.error` fallback until wired by the host.
- **`apps/bot`:**
  - `apps/bot/src/worker.ts`: add `SENTRY_DSN?: string` (and optional `SENTRY_ENVIRONMENT?: string`) to `Env`, bind `sentry.dsn` in `SettingsManager`, register `Sentry.captureException` / `Sentry.captureMessage` on `ErrorReporter`, wrap the exported `ExportedHandler<Env>` with `Sentry.withSentry`, and instrument all `catch`, non-2xx, and fail-closed branches (including Wave 1 `fix/qstash-on-ack` branches when merged) plus `apps/bot/src/api/webhook/telegram.ts` (`Sentry.flush(2000)`).
  - `apps/bot/src/qstashSignature.ts` (once Wave 1 merges): report `signing_keys_missing` / `destination_url_missing` (`500`) and preserve + report the caught SDK error in `receiver.verify` (`53-56`) via `reportError` / `Sentry.captureException` with `route: '/jobs/process-assessment'`.
  - `apps/bot/src/jobs/processAssessment.ts`: report `imgRes` non-ok (`405`), `fetchErr` (`411-413`), and AI partition failures (`454-460`) via `reportError` / `logLoudFailure`.
  - `apps/bot/src/handlers/{diagHandler,voiceHandler,callbackHandler,sessionHandler,attribution}.ts`: replace console-only / silent `.catch(() => {})` branches with `reportError` / `reportWarning`.
- **`packages/adapters`:**
  - `packages/adapters/src/audio/AudioFactory.ts`, `messaging/MessagingFactory.ts`, `queue/QueueFactory.ts`, `storage/StorageFactory.ts`: replace console-only fallback catches with `reportError`.
  - `packages/adapters/src/messaging/DubLinkAdapter.ts`, `TelegramMessagingAdapter.ts`, `WhatsAppMessagingAdapter.ts`: instrument silent catches (`deleteMessage`, `sendDiagnosticCard`, `sendPhotoPrompt`, `verifyWebhookSignature`, `DubLinkAdapter`) and non-ok/throw logs with `reportError` / `reportWarning`.
  - `packages/adapters/src/queue/DirectExecutionQueueAdapter.ts`: report detached `setTimeout` job failures (`27-29`) via `reportError`.
  - `packages/adapters/src/storage/GitStateStorageAdapter.ts`: report JSON parse failures (`39-41`) via `reportError`.
  - `packages/adapters/src/vision/GeminiVisionAdapter.ts` and `OpenRouterVisionAdapter.ts`: report `resolveMediaRef` / image-inline failures and per-candidate model failures via `reportError`.
- **Tests:**
  - `apps/bot/test/*.test.ts`: provide a test-scoped Sentry transport mock / `SENTRY_DSN` test binding in setup, add unit tests proving missing `SENTRY_DSN` fails loudly, and verify `captureException` + `flush` behavior on failing routes and adapters.
