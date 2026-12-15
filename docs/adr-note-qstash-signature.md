# QStash signature verification on /jobs/process-assessment

Status: implemented on branch fix/qstash-signature-verify (not pushed, no PR).

## Verified API (plan, written before code)

- SDK: @upstash/qstash, installed 2.12.1 (packages/adapters pins ^2.11.0).
- Docs source: Context7 /websites/upstash_qstash, howto/signature and quickstarts/cloudflare-workers.
- Runtime source: node_modules/.pnpm/@upstash+qstash@2.12.1, chunk-3COZKJMH.mjs lines 1137-1205; types in client-B1p4Xwjl.d.ts.
- Constructor: new Receiver({ currentSigningKey, nextSigningKey }). devMode is optional.
- Method: await receiver.verify({ signature, body, url?, clockTolerance?, upstashRegion? }) returns Promise<true>.
- Failure: throws SignatureError when the JWT fails under both keys or the body hash mismatches. Throws a plain Error when no keys are configured.
- Header: Upstash-Signature. Headers.get is case-insensitive.
- Body: must be the raw text (request.text()), not parsed JSON.

## Decisions

1. Fail closed. Missing header returns 401 without calling verify. Invalid signature returns 401. Missing signing keys is a server misconfiguration and returns 500, logged loudly. The request is never processed on any failure.
2. Keys come from the Env type (QSTASH_CURRENT_SIGNING_KEY, QSTASH_NEXT_SIGNING_KEY), read the same way as TELEGRAM_SECRET_TOKEN in worker.ts. Secrets are not put in the settings registry.
3. Destination URL is bound. The verifier passes url to receiver.verify, so the JWT sub claim must equal the destination. The value is the AIM_WORKER_URL setting (read through SettingsManager), the same setting QueueFactory publishes to. It has no default: the hard-coded URL in QueueFactory was removed, so publisher and verifier cannot drift. AIM_WORKER_URL is required configuration on the Worker; without it the verifier returns 500 destination_url_missing.
4. No Sentry helper exists in apps/bot or packages (the hex-aim project rule is no Sentry). Failures use console.error with the reason.
5. Add @upstash/qstash to apps/bot/package.json so the import resolves under pnpm strict hoisting.
6. Out of scope: Telegram child-default behavior at processAssessment.ts line 142 is unchanged (founder decision).

## Code graph and PICT

- Graph built at HEAD ac9205e, matches. Impact radius for worker.ts is high because it is the central fetch handler. Change is confined to the new route branch.
- PICT: docs/testing/pairwise is empty, so there is no model to regenerate for this area.

## Tests

- apps/bot/test/qstashSignature.test.ts: valid, invalid, missing header, missing keys, missing destination (Receiver mocked, no network); route-level 401, 500 and pass-through; destination URL asserted against the configured value.
- apps/bot/test/qstashSignature.sdk.test.ts: real SDK Receiver, no mock; forged and malformed tokens return 401.
- apps/bot/test/worker.test.ts: the two pipeline tests now send a signed request (Receiver mock accepts one placeholder signature).
- Not covered: a correctly signed JWT with a tampered body. Producing a valid signature needs the signing key or a JWT signer; add when a test-key fixture is approved.
