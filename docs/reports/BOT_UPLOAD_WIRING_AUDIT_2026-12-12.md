# Telegram bot upload-to-grading wiring and deployment audit

Date: 2026-12-12 (12:14 Cairo). Mode: read-only. No deploy, merge, push, setWebhook call, or edit under apps/ or packages/.
Repo: /home/kellyb_dev/projects/hex-aim, local branch master at c4aeb19. origin/master is ac9205e (4 commits ahead of local).
Evidence tags: VERIFIED (line read or command run in this audit), UNVERIFIED (could not check, reason given).
Line numbers refer to the working tree (local HEAD c4aeb19 plus uncommitted changes) unless marked origin/master.

## 0. Answers to the four questions

(a) Upload path: the bot receives photos and PDFs. Photos are stored as Telegram file references and resolved to file paths. Child routing is decided by the vision model, falling back to a parent tap for unclear pages in the 2 to 18 page batch path only. Single-page uploads and archives over 18 pages are assigned to Lara by default with no parent check (gap G2, G1). This is the main correctness risk for the founder's workflow.

(b) Live state: the live bot is the Cloudflare Worker aim-bot-worker at the workers.dev host aim-bot-worker.hex-tech-lab.workers.dev. It answers GET /health with 200 and returns 401 Unauthorized to an unsigned POST on /webhook/telegram. The Telegram webhook target is UNVERIFIED: the getWebhookInfo call returned 404 Not Found (Telegram's error for an unknown bot token path), which means the token is not set in the audit shell or is wrong. The founder must run the check in section 4.

(c) Production Worker receiving updates: UNVERIFIED for Telegram delivery. aim-bot-worker is the only bot Worker in the account and the only bot deployment, so it is the production Worker by default. There is no preview Worker for the bot. The custom host aim-bot.getvintel.com used by tests does not respond (connection failed, http 000).

(d) One-to-one production deploy: section 7. The main prerequisites are fixing the P0 gaps and deploying from a branch based on origin/master, not from the local tree.

## 1. Upload path, step by step

| Step | What happens | file:line | Status |
|---|---|---|---|
| 1 | Telegram POSTs an update to the Worker, route /webhook/telegram | apps/bot/src/worker.ts:106 | VERIFIED |
| 2 | Secret-token check. Local HEAD has none (0 matches for X-Telegram-Bot-Api-Secret-Token). origin/master commit 070d5a4 adds it | origin/master worker.ts (+6 lines vs local) | VERIFIED (diff) |
| 3 | Live probe: unsigned POST returns 401 with JSON body {"ok":false,"error":"Unauthorized"} | live Worker | VERIFIED (live) |
| 4 | Callback taps go to the callback handler | worker.ts:145-148, callbackHandler.ts:50 | VERIFIED |
| 5 | Attribution taps (attr:child:index) routed | callbackHandler.ts:70-73 | VERIFIED |
| 6 | Voice and audio go to the voice handler (not part of this upload) | worker.ts:401-403 | VERIFIED |
| 7 | Photo or document gate: photo array, or document with image/* or application/pdf | worker.ts:406-408 | VERIFIED |
| 8 | Largest photo size chosen (last array element); document uses doc.file_id | worker.ts:411-416 | VERIFIED |
| 9 | Telegram getFile path lookup; on failure the tg-file:// reference is kept | worker.ts:420-433, packages/adapters/src/media/telegramMedia.ts:16 | VERIFIED |
| 10 | Duplicate gate (IntakeDeduplicator.evaluateUpload) | worker.ts:439-465 | VERIFIED |
| 11 | Chat-level batch buffer and first-photo lock (60 s TTL) | worker.ts:468-484 | VERIFIED |
| 12 | Debounce: silence and ceiling read from settings intake.debounce.*, run in ctx.waitUntil | worker.ts:490-504, 593-597 | VERIFIED |
| 13 | Batch read and routing by size | worker.ts:518-528 | VERIFIED |
| 14 | More than 18 pages: chunks enqueued to QStash with no studentId and no attribution | worker.ts:539-557 | VERIFIED |
| 15 | 2 to 18 pages: processBatchAssessmentJob, AI page split | worker.ts:558-564 | VERIFIED |
| 16 | One page: processAssessmentJob with studentId auto | worker.ts:565-575 | VERIFIED |
| 17 | Vision split: laraPageIndices and mayaPageIndices from model JSON | processAssessment.ts:443-453, 470-472 | VERIFIED |
| 18 | Handwriting library stamped per child | processAssessment.ts:475-477, attribution.ts:65-78 | VERIFIED |
| 19 | Unclear pages go to parent one page at a time | processAssessment.ts:479-495, attribution.ts:136-164, 110-130 | VERIFIED |
| 20 | Parent tap recorded, validated against familyChildren | attribution.ts:14, 37, 81-107; callbackHandler.ts:16-48 | VERIFIED |
| 21 | Attributed batch delivered per child | callbackHandler.ts:33-41, processAssessment.ts:498-506, 520 | VERIFIED |
| 22 | Queue callback route /jobs/process-assessment runs processAssessmentJob with the payload | worker.ts:623-640 | VERIFIED |
| 23 | No QStash signature check found on that route (rg for Receiver, Upstash-Signature, verify in apps/bot/src and packages/adapters/src/queue: no matches) | worker.ts:623 | VERIFIED (search) |
| 24 | Storage: Upstash (STORAGE_PROVIDER) | apps/bot/wrangler.jsonc:12 | VERIFIED |
| 25 | Assessment saved | processAssessment.ts:219 | VERIFIED |

## 2. Where child identity is chosen

| Path | Decided by | Fallback | file:line | Status |
|---|---|---|---|---|
| Batch 2 to 18 pages | Vision page indices | Unclear pages to parent | processAssessment.ts:443-495 | VERIFIED |
| Single page | Vision detectedStudentName (contains maya, lara, or any other name becomes a new student ID) | Default lara | processAssessment.ts:142-150 | VERIFIED |
| Over 18 pages (queue chunks) | Same as single page, because each chunk runs processAssessmentJob with no studentId | Default lara | worker.ts:549-556, 623-640; processAssessment.ts:142 | VERIFIED |
| Parent tap | Button built from familyChildren | None (invalid child is rejected) | attribution.ts:16-23, 34-41 | VERIFIED |
| /edit command | Text match, name contains maya, else lara | Default lara | worker.ts:371-375 | VERIFIED |
| set_week callback | Callback text | None | callbackHandler.ts:202-208 | VERIFIED |

## 3. Deployments

| Name | Environment | Production or preview | URL host only | Status |
|---|---|---|---|---|
| aim-bot-worker (Cloudflare Worker, id 587110be...) | workers.dev only; wrangler.jsonc has no env block and no routes (apps/bot/wrangler.jsonc:3, 10) | Production. The only bot deployment. No preview Worker exists | aim-bot-worker.hex-tech-lab.workers.dev | Live: /health 200 at 12:12 Cairo; unsigned POST 401; last modified Dec 4 00:28 Cairo |
| aim-bot.getvintel.com | Named only in tests (apps/bot/test/dedup_intake.test.ts:37) | None | aim-bot.getvintel.com | Not responding (http 000) |
| hex-aim (Vercel project prj_uT2GDB..., web app) | Vercel production, target production | Production: dpl_9BWZiBA8... built from origin/master ac9205e, created Dec 3 19:36 Cairo | hex-2qhyfxskp-techhypexps-projects.vercel.app; domain aim.getvintel.com | READY |
| hex-aim (Vercel) | Previews, target null (about 13 listed) | Preview, from branches feat/registry-no-hardcode and split/opaque-student-ids | e.g. hex-j5tr01w1b-techhypexps-projects.vercel.app | READY; web only, not the bot |
| hex-aim (Vercel) | Earlier production attempt dpl_9EkZtcKa... on commit 95a8051 | Production (historic) | hex-mtszblel4-techhypexps-projects.vercel.app | BLOCKED |

Notes: the Vercel project serves the web app only. Bot Mini App links point to aim.getvintel.com (keyboards.ts:7, worker.ts:294), so the bot depends on the Vercel production web app for its buttons. Other Workers in the account (youtube-intelligence-worker-uat, yt-intel, mail-admin) belong to other projects and were not audited.

## 4. Telegram webhook target

Status: UNVERIFIED.
- The audit ran getWebhookInfo. Result: 404 Not Found from Telegram. Cause is either TELEGRAM_BOT_TOKEN not exported to this shell or a wrong token. The audit did not print or check the value.
- Repo evidence: the only bot host in config is workers.dev (wrangler.jsonc:10). scripts/acknowledge-instruction.mjs:1 defaults to aim-bot-worker.hex-tech-lab.workers.dev. The test host aim-bot.getvintel.com is not live.
- Founder check (one line, read-only, prints only the fields needed):

  curl -s "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getWebhookInfo" | jq '.result | {url, pending_update_count, last_error_message}'

- Expected: url host aim-bot-worker.hex-tech-lab.workers.dev, path /webhook/telegram, pending_update_count near 0, no last_error_message. If the url is anything else, Telegram is not on production.

## 5. Gaps

Severity: P0 blocks the founder's workflow or risks wrong-child records or open write access. P1 breaks a path or is a security gap. P2 rule violation or silent failure. P3 hygiene.

| ID | Sev | Gap | file:line | Proposed fix |
|---|---|---|---|---|
| G1 | P0 | Single page and queue chunks default to Lara with no parent check. An unclear page is saved to Lara silently | processAssessment.ts:142, 148-149; worker.ts:565-575, 549-556 | Never default. Route unclear single pages and chunk pages to attribution.ts, the same as the batch path. Fail closed |
| G2 | P0 | Queue callback /jobs/process-assessment has no QStash signature check, so anyone reaching the public host can post a payload that runs the pipeline and writes records | worker.ts:623-640 (no check; search found none) | Verify the QStash signature (Upstash signing keys already set per commit 46yUw) before processing; return 401 otherwise |
| G3 | P0 | Deploy-source drift. Local HEAD lacks the webhook secret check added in origin/master 070d5a4. origin/master lacks attribution.ts and progressView.ts. Deploying the local tree would remove the secret check | worker.ts:106 (local); origin/master 070d5a4 | Build the deploy branch from origin/master, cherry-pick the reviewed bot commits (rule 18). Do not deploy from the working tree |
| G4 | P1 | Telegram webhook target not verified | section 4 | Founder runs the getWebhookInfo line in section 4 |
| G5 | P1 | Live 401 body is JSON, but origin/master returns the text Unauthorized (070d5a4). The live artifact cannot be matched to a commit | live Worker; origin/master worker.ts | Deploy only from a described commit and record the version id |
| G6 | P1 | Acknowledgement route /api/telegram/acknowledge posts to any chat with no auth on local HEAD. Fix 399706e (fails closed) exists only on feat/registry-no-hardcode. Default chat ID is a literal in source | worker.ts:79-103, 82 | Take 399706e onto the deploy branch. Move the default chat ID into the settings registry |
| G7 | P1 | Queue callback URL mismatch. QueueFactory default is the Vercel host path /api/jobs/process-assessment. The Worker route is /jobs/process-assessment. No matching route in apps/web/src. Unless AIM_WORKER_URL is set as a Worker secret (UNVERIFIED), chunk callbacks 404 | packages/adapters/src/queue/QueueFactory.ts:17; worker.ts:623 | Set AIM_WORKER_URL to the workers.dev host plus /jobs/process-assessment, and test a 19-page batch |
| G8 | P1 | PDFs accepted at intake, but every page is sent to the vision model as image_url. No PDF rasterising found (rg pdf in adapters vision and media: no matches). PDF uploads will likely fail at vision | worker.ts:408; OpenRouterVisionAdapter.ts:86-87 | Rasterise PDF pages before vision, or reject PDFs at intake with a message. Check OpenRouter's accepted input types (UNVERIFIED, Context7 not run) |
| G9 | P2 | Hard-coded subject, year group and school in /edit and set_week | worker.ts:378-387; callbackHandler.ts:212-215 | Read curriculum.default_* from the settings registry |
| G10 | P2 | Silent failures: getFile failure only logs a warning; callback answer failure only warns; receipt deletion failure only warns. None reach Sentry | worker.ts:430-432, 513-515; callbackHandler.ts:65-67 | Capture each to Sentry and surface loudly (rule 11) |
| G11 | P2 | Unknown handwritten names become new student IDs | processAssessment.ts:147 | Registry lookup only. Unknown names go to attribution |
| G12 | P2 | Identity gate (decideIntakeIdentity, commit 5550916) exists only on feat/registry-no-hardcode | origin feat branch | Include it in the deploy branch after review |
| G13 | P3 | Tests use a host that is not live | apps/bot/test/dedup_intake.test.ts:37 | Use a test host from settings |
| G14 | P3 | Attribution and progress files are untracked or uncommitted, so they could be lost | git status: attribution.ts, progressView.ts, modified worker.ts and callbackHandler.ts | Commit to the deploy branch |
| G15 | P3 | Guidance for the founder: sending photos as files keeps full resolution. Telegram compresses photos | worker.ts:411 | Tell the family to send as a file for best reading |

## 6. Decisions for the founder

Decision D1 (blocks deploy): how an unclear single page or queue chunk is assigned.
- Option A (recommended): never default. Send each unclear page to the existing parent attribution flow. Industry norm: fail closed on identity for child records; confirm with a human when automated identification is unsure. Why yes: no wrong-child records, and the code exists (attribution.ts). Why no: one extra tap per unclear page.
- Option B: keep the Lara default and show a confirmation card with the detected name. Why no: a parent who does not read the card still gets a wrong-child record.
- Option C: reject the upload and ask for a resend with the name on the page. Why no: friction, and the family loses the work.
- Recommendation: A.

Decision D2: which deployment topology is the norm for this bot.
- Option A (recommended): one production Worker (aim-bot-worker) with one webhook URL. Previews never receive live Telegram traffic. Testing uses /health, the 401 probe, and a separate test bot later. Industry norm: one webhook per bot, previews off the live webhook. Why no: no full-flow staging yet.
- Option B: separate preview Worker with its own test bot token and secret (wrangler env). Why no: a second bot and secret to maintain.
- Option C: gradual rollout with Cloudflare versions on the single Worker. Why no: a Telegram webhook sends to one URL, so traffic split is not clean.
- Recommendation: A now, B when a test bot exists.

Decision D3: what code is deployed.
- Option A (recommended): origin/master plus cherry-picked reviewed bot commits on a fresh branch. Why no: needs a PR cycle.
- Option B: local working tree. Why no: drops the secret check (G3).
- Option C: a feature branch. Why no: carries unrelated commits, against rule 18.
- Recommendation: A.

## 7. One-to-one production deploy plan (not executed)

Steps:
1. Founder approves D1, D2 and D3.
2. Create a fresh branch from origin/master. Cherry-pick the bot commits needed for attribution, progress view, and the fixes for G1, G2, G6, G7, G9 and G10. Run the PR review workflow (rule 7). Do not merge.
3. Gates: apps/bot tests and typecheck, then wrangler deploy --dry-run (the pattern used in Vercel commit ac9205e). Confirm the exact flags with Context7 before running.
4. Record the current production version id from wrangler deployments list (confirm flags first). This is the rollback target.
5. Secrets check by name only: wrangler secret list must show TELEGRAM_SECRET_TOKEN, TELEGRAM_BOT_TOKEN, the QStash signing keys, and the Upstash keys. Values are never printed.
6. Deploy with a description: wrangler deploy with a message (deploys need descriptions, rule). Approval required.
7. Smoke: GET /health returns 200 with service edge-intake-worker. Unsigned POST to /webhook/telegram returns 401. Unsigned POST to /jobs/process-assessment returns 401 after G2 is fixed.
8. Founder runs the getWebhookInfo line (section 4). Confirm the host and pending_update_count.
9. Founder sends one test photo to the family test chat, then one two-page batch, then one 19-page archive. Confirm the child on each record.
10. Rollback: if any step fails, redeploy the recorded previous version (wrangler rollback or versions deploy; confirm with Context7 first). Re-run step 8.

What changes: aim-bot-worker code and any Worker vars or secrets (AIM_WORKER_URL). No DNS change, no Vercel change, no webhook URL change. setWebhook is needed only if the URL or the secret token changes.
Needs founder approval: the deploy itself, any secret change, any setWebhook call, and the merge (the founder merges).

## 8. Items that could not be verified

- Telegram's current webhook URL and pending update count (token not available in the audit shell).
- Which commit the live Worker was built from (the 401 body matches neither origin/master nor local).
- Whether AIM_WORKER_URL is set as a Worker secret.
- Telegram's secret_token behaviour: taken from the code comment in 070d5a4, not checked against the Telegram Bot API docs in this audit.
- OpenRouter's accepted input types for PDFs (G8), not checked against docs.
- Whether the cloud Worker reads the 4 origin/master commits (not checked; the live response does not reveal a commit).

Page 1/1
