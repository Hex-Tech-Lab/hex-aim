import * as Sentry from '@sentry/cloudflare';
import { redisKey } from '@hex-aim/core';
import { sentryOptions } from './sentry.js';
import { MessagingFactory, QueueFactory, StorageFactory, TelegramMessagingAdapter } from '@hex-aim/adapters';
import { IntakeDeduplicator, SettingsManager } from '@hex-aim/core';
import { processAssessmentJob, processBatchAssessmentJob, type ProcessAssessmentPayload } from './jobs/processAssessment.js';
import { handleCallbackQuery } from './handlers/callbackHandler.js';
import { purgeAndResetSession, resetSessionOnly, getChatLanguage, setChatLanguage } from './handlers/sessionHandler.js';
import { handleDiagRoutes } from './handlers/diagHandler.js';
import { isValidSharedSecret, isValidTelegramSecret, TELEGRAM_SECRET_HEADER } from './webhookSecret.js';
import { verifyQStashRequest, QSTASH_SIGNATURE_HEADER, QSTASH_MESSAGE_ID_HEADER } from './qstashSignature.js';
import { handleVoiceMessage } from './handlers/voiceHandler.js';
import { runKeepAlive, type KeepAliveEnv } from './keepalive.js';

export { PERSISTENT_REPLY_KEYBOARD_EN, PERSISTENT_REPLY_KEYBOARD_AR, PERSISTENT_REPLY_KEYBOARD } from './keyboards.js';
import { PERSISTENT_REPLY_KEYBOARD_EN, PERSISTENT_REPLY_KEYBOARD_AR } from './keyboards.js';

export interface Env {
  STORAGE_PROVIDER?: string;
  MESSAGING_PROVIDER?: string;
  QUEUE_PROVIDER?: string;
  VISION_PROVIDER?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_SECRET_TOKEN?: string;
  AGY_ACK_SECRET?: string; // shared secret for POST /api/telegram/acknowledge; the route stays closed while it is unset
  AGY_ACK_CHAT_ID?: string; // chats acknowledgements may go to, comma-separated; the first is the default. Unset means none are allowed
  QSTASH_TOKEN?: string;
  QSTASH_CURRENT_SIGNING_KEY?: string;
  QSTASH_NEXT_SIGNING_KEY?: string;
  UPSTASH_REDIS_REST_URL?: string;
  REDIS_PREFIX?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  GEMINI_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_VISION_MODEL?: string;
  DUB_API_KEY?: string;
  DUB_DOMAIN?: string;
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT?: string;
  CF_VERSION_METADATA?: { id?: string };
}

/** Header that authorises an AGY acknowledgement. The route posts through the bot to any chat, so it must not be open. */
export const AGY_ACK_SECRET_HEADER = 'x-agy-ack-secret';

/** Shortest lease on an in-flight QStash claim; a shorter one could expire while the job still awaits I/O. */
export const QSTASH_MIN_PENDING_TTL_SECONDS = 60;
/**
 * Longest lease. With QStash's default 3 retries (about 12 s, 2.5 min and 30 min after the first try, so the last
 * one lands about 33 min in), a crashed attempt's lease must end before the last retry, or every retry gets 409.
 */
export const QSTASH_MAX_PENDING_TTL_SECONDS = 1800;

/** A raw override from the Worker binding or process.env: undefined if unset, NaN if not a whole number. */
function rawSecondsOverride(env: Record<string, unknown>, name: string): number | undefined {
  const raw = typeof env[name] === 'string' ? (env[name] as string) : process.env[name];
  if (raw === undefined) return undefined;
  return /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
}

/** Chats the acknowledgement route may post to (AGY_ACK_CHAT_ID, comma-separated). Least privilege: a leaked secret can't reach other chats. */
export function allowedAckChats(raw: string | undefined): string[] {
  return (raw ?? '').split(',').map((c) => c.trim()).filter(Boolean);
}

/** At most one rejected-acknowledgement log line per minute per isolate, with a count of the ones held back. */
export const ACK_REJECT_LOG_INTERVAL_MS = 60_000;
let ackRejectLastLoggedAt = -Infinity;
let ackRejectsSuppressed = 0;
export function logAckRejection(reason: string, now: number = Date.now()): boolean {
  if (now - ackRejectLastLoggedAt < ACK_REJECT_LOG_INTERVAL_MS) {
    ackRejectsSuppressed += 1;
    return false;
  }
  const held = ackRejectsSuppressed;
  ackRejectLastLoggedAt = now;
  ackRejectsSuppressed = 0;
  console.error(`[Worker] AGY acknowledgement rejected: ${reason}${held ? ` (${held} more rejected in the last minute, not logged)` : ''}`);
  return true;
}
/** Test hook: forget the log limiter's state. */
export function resetAckRejectionLog(): void {
  ackRejectLastLoggedAt = -Infinity;
  ackRejectsSuppressed = 0;
}

const handler = {
  /** Daily cron (wrangler.jsonc triggers.crons): keeps every Redis awake and alerts when one stops answering. */
  async scheduled(_controller: ScheduledController, env: Env & KeepAliveEnv, _ctx: ExecutionContext): Promise<void> {
    await runKeepAlive(env);
  },

  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Bind Worker Secrets & Env into SettingsManager
    const settings = SettingsManager.getInstance();
    for (const [k, v] of Object.entries(env)) {
      if (typeof v === 'string') {
        settings.set(k, v);
      }
    }
    if (env.STORAGE_PROVIDER) settings.set('storage.provider', env.STORAGE_PROVIDER);
    if (env.MESSAGING_PROVIDER) settings.set('messaging.provider', env.MESSAGING_PROVIDER);
    if (env.QUEUE_PROVIDER) settings.set('queue.provider', env.QUEUE_PROVIDER);
    if (env.VISION_PROVIDER) settings.set('vision.provider', env.VISION_PROVIDER);
    if (env.UPSTASH_REDIS_REST_URL) settings.set('UPSTASH_REDIS_REST_URL', env.UPSTASH_REDIS_REST_URL);
    if (env.REDIS_PREFIX !== undefined) settings.set('redis.prefix', env.REDIS_PREFIX);
    if (env.UPSTASH_REDIS_REST_TOKEN) settings.set('UPSTASH_REDIS_REST_TOKEN', env.UPSTASH_REDIS_REST_TOKEN);
    if (env.OPENROUTER_API_KEY) {
      settings.set('OPENROUTER_API_KEY', env.OPENROUTER_API_KEY);
      settings.set('ai.openrouter.api_key', env.OPENROUTER_API_KEY);
    }
    if (env.OPENROUTER_VISION_MODEL) {
      settings.set('OPENROUTER_VISION_MODEL', env.OPENROUTER_VISION_MODEL);
      settings.set('vision.model.primary', env.OPENROUTER_VISION_MODEL);
    }
    if (env.TELEGRAM_BOT_TOKEN) settings.set('TELEGRAM_BOT_TOKEN', env.TELEGRAM_BOT_TOKEN);

    // Health check
    if (url.pathname === '/health' || url.pathname === '/') {
      return new Response(JSON.stringify({
        status: 'ok',
        project: 'hex-aim',
        service: 'edge-intake-worker',
        visionProvider: env.OPENROUTER_API_KEY ? 'openrouter' : (env.GEMINI_API_KEY ? 'gemini' : 'none'),
        timestamp: new Date().toISOString(),
      }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Diagnostic Probes
    const diagResponse = await handleDiagRoutes(url, env);
    if (diagResponse) return diagResponse;

    // API endpoint for AGY session to acknowledge instructions or send system receipts
    if (url.pathname === '/api/telegram/acknowledge' && request.method === 'POST') {
      if (!isValidSharedSecret(request.headers.get(AGY_ACK_SECRET_HEADER), env.AGY_ACK_SECRET)) {
        logAckRejection(`${AGY_ACK_SECRET_HEADER} header missing or wrong, or AGY_ACK_SECRET is not set (401 Unauthorized, fail closed)`);
        return new Response(JSON.stringify({ ok: false, error: '401 Unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
      }
      try {
        const body = await request.json() as any;
        const { chatId: requestedChatId, taskNumber, summary, action = 'In Progress' } = body ?? {};
        const allowedChats = allowedAckChats(env.AGY_ACK_CHAT_ID);
        const chatId = requestedChatId !== undefined && requestedChatId !== null && String(requestedChatId).trim() !== ''
          ? String(requestedChatId).trim()
          : allowedChats[0];
        if (!chatId) {
          logAckRejection('no chatId in the request and AGY_ACK_CHAT_ID is not set (400 Bad Request)');
          return new Response(JSON.stringify({ ok: false, error: '400 Bad Request' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
        }
        if (!allowedChats.includes(chatId)) {
          logAckRejection('the requested chat is not in AGY_ACK_CHAT_ID (403 Forbidden)');
          return new Response(JSON.stringify({ ok: false, error: '403 Forbidden' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
        }
        const messaging = env.TELEGRAM_BOT_TOKEN 
          ? new TelegramMessagingAdapter({ botToken: env.TELEGRAM_BOT_TOKEN }) 
          : MessagingFactory.getMessaging();

        const ackText = `🫡 <b>AGY Session Acknowledged Receipt:</b>\n\n` +
          `📌 <b>Task #:</b> <code>${taskNumber || 'AGY-TASK'}</code>\n` +
          `⚡ <b>Status:</b> ${action}\n` +
          `📝 <b>Plan:</b> ${summary}\n\n` +
          `⏱️ <i>Received and scheduled by AGY agent session.</i>`;

        const res = await messaging.sendMessage(chatId, ackText);
        return new Response(JSON.stringify({ ok: true, result: res }), {
          headers: { 'Content-Type': 'application/json' },
        });
      } catch (err: any) {
        console.error('[Worker] Acknowledge route error:', err);
        return new Response(JSON.stringify({ ok: false, error: err?.message || String(err) }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    // Telegram Webhook Intake
    if (url.pathname === '/webhook/telegram' && request.method === 'POST') {
      // Reject any caller that does not present the secret set with setWebhook (fail closed).
      if (!isValidTelegramSecret(request.headers.get(TELEGRAM_SECRET_HEADER), env.TELEGRAM_SECRET_TOKEN)) {
        console.error('[Worker] Telegram webhook rejected: secret token missing or invalid');
        return new Response('Unauthorized', { status: 401 });
      }
      try {
        const body = await request.json() as any;
        const messaging = env.TELEGRAM_BOT_TOKEN 
          ? new TelegramMessagingAdapter({ botToken: env.TELEGRAM_BOT_TOKEN }) 
          : MessagingFactory.getMessaging();
        const storage = StorageFactory.getStorage();

        // Helper to send message, track messageId for deletion, and record in chat history
        const sendAndTrack = async (cId: string, txt: string, replyTo?: number, markup?: any) => {
          let finalMarkup = markup;
          if (finalMarkup === undefined) {
            const lang = await getChatLanguage(storage, cId);
            finalMarkup = lang === 'ar' ? PERSISTENT_REPLY_KEYBOARD_AR : PERSISTENT_REPLY_KEYBOARD_EN;
          }
          const res = await messaging.sendMessage(cId, txt, replyTo, finalMarkup);
          const sentMsgId = res?.result?.message_id;
          if (sentMsgId && storage.trackBotMessage) {
            await storage.trackBotMessage(cId, sentMsgId);
          }
          if (storage.recordChatMessage) {
            await storage.recordChatMessage(cId, {
              role: 'assistant',
              text: txt.replace(/<[^>]+>/g, '').slice(0, 300),
              timestamp: new Date().toISOString(),
              messageId: sentMsgId,
            });
          }
          return res;
        };

        const sessionCtx = {
          storage,
          messaging,
          telegramBotToken: env.TELEGRAM_BOT_TOKEN,
          sendAndTrack,
        };

        // 0. Handle Inline Callback Queries from Menu Buttons & Two-Stage Gating
        const callbackQuery = body?.callback_query;
        if (callbackQuery) {
          return await handleCallbackQuery(callbackQuery, sessionCtx);
        }

        const message = body?.message;

        if (!message) {
          return new Response(JSON.stringify({ ok: true, note: 'ignored_non_message' }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }

        const chatId = String(message.chat?.id || '');
        const messageId = message.message_id ? Number(message.message_id) : undefined;
        const text = String(message.text || '');
        const photos = message.photo;

        // Record incoming user message in rolling chat history
        if (storage.recordChatMessage) {
          const userText = text || (photos ? `[Uploaded ${photos.length} worksheet photo(s)]` : '[Media]');
          await storage.recordChatMessage(chatId, {
            role: 'user',
            text: userText,
            timestamp: new Date().toISOString(),
            messageId,
          });
        }

        // 1. Direct AGY Instruction Loop (#I: ...)
        if (/^#I\s*:/i.test(text)) {
          const instructionText = text.replace(/^#I\s*:\s*/i, '').trim();
          const redisStorage = storage as any;
          let recentTurns: any[] = [];
          if (storage.getRecentChatTurns) {
            recentTurns = await storage.getRecentChatTurns(chatId, 5);
          }

          const taskNumber = `TASK-${Date.now().toString().slice(-4)}`;
          const item = {
            taskNumber,
            chatId,
            instruction: instructionText,
            timestamp: new Date().toISOString(),
            recentTurns,
            status: 'pending_agent_session',
          };

          if (redisStorage.redis) {
            await redisStorage.redis.set(redisKey('instructions:latest'), item);
            await redisStorage.redis.rpush(redisKey('instructions:log'), item);
          }

          console.log(`[Worker] AGY Instruction logged from ${chatId} (${taskNumber}): "${instructionText}" with ${recentTurns.length} recent context turns`);

          await sendAndTrack(chatId,
            `📝 <b>Instruction Logged for AGY (${taskNumber}):</b>\n` +
            `<i>"${instructionText}"</i>\n\n` +
            `🔍 <b>Preceding Context Captured:</b> ${recentTurns.length} recent chat turns attached.\n` +
            `⏳ <i>Pending AGY session pickup & confirmation receipt.</i>`,
            messageId
          );

          return new Response(JSON.stringify({ ok: true, action: 'instruction_captured', taskNumber, text: instructionText, contextTurns: recentTurns.length }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }

        // 2. Clear Chat & Start Over Command
        if (text.startsWith('/clear')) {
          await purgeAndResetSession(chatId, messageId, sessionCtx);
          return new Response(JSON.stringify({ ok: true, action: 'chat_cleared' }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }

        // 2.8 Language Switching Command (/lang, /language, /ar, /en, "🌐 العربية 🇪🇬", "🌐 English 🇬🇧", "🌐 En/Ar")
        const isLangCommand =
          text.startsWith('/lang') ||
          text.startsWith('/language') ||
          text.startsWith('/ar') ||
          text.startsWith('/en') ||
          text.includes('العربية') ||
          text.includes('English') ||
          text.includes('En/Ar') ||
          text.includes('اللغة') ||
          /^(🌐|\s*🌐\s*(?:english|العربية|en\s*\/\s*ar|en\/ar|ar|en|اللغة)\s*)$/i.test(text.trim());

        if (isLangCommand) {
          const currentLang = await getChatLanguage(storage, chatId);
          let newLang: 'en' | 'ar';
          if (text.startsWith('/ar') || text.includes('العربية')) {
            newLang = 'ar';
          } else if (text.startsWith('/en') || text.includes('English')) {
            newLang = 'en';
          } else {
            newLang = currentLang === 'ar' ? 'en' : 'ar';
          }
          await setChatLanguage(storage, chatId, newLang);

          const isAr = newLang === 'ar';
          const confirmText = isAr
            ? `🌐 تم تفعيل اللغة <b>العربية 🇪🇬</b> بنجاح!`
            : `🌐 Language switched to <b>English 🇬🇧</b> successfully!`;

          // Explicitly deliver the persistent reply keyboard so Telegram client immediately swaps bottom buttons
          const targetReplyKeyboard = isAr ? PERSISTENT_REPLY_KEYBOARD_AR : PERSISTENT_REPLY_KEYBOARD_EN;
          await messaging.sendMessage(chatId, confirmText, messageId, targetReplyKeyboard);

          if (messaging.sendInteractiveMenu) {
            await messaging.sendInteractiveMenu(chatId, undefined, newLang);
          }

          return new Response(JSON.stringify({ ok: true, action: 'language_switched', lang: newLang }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }


        // 3. Menu and Control Commands
        const isMenuCommand = text.startsWith('/menu') || /^(\/?menu|🎛️|\s*🎛️\s*(?:menu|القائمة)\s*)$/i.test(text.trim()) || text.includes('Menu') || text.includes('القائمة');
        if (isMenuCommand) {
          const lang = await getChatLanguage(storage, chatId);
          if (messaging.sendInteractiveMenu) {
            const menuRes = await messaging.sendInteractiveMenu(chatId, undefined, lang);
            if (menuRes?.result?.message_id && storage.trackBotMessage) {
              await storage.trackBotMessage(chatId, menuRes.result.message_id);
            }
          }
          return new Response(JSON.stringify({ ok: true, action: 'menu_sent' }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }

        // 4. On-Demand Student Mastery & Progress Report
        const isProgressCommand = text.startsWith('/progress') || text.startsWith('/report') || /^(\/?progress|📊|\s*📊\s*(?:progress|التقدم)\s*)$/i.test(text.trim()) || text.includes('Progress') || text.includes('التقدم');
        if (isProgressCommand) {
          const lang = await getChatLanguage(storage, chatId);
          const isAr = lang === 'ar';
          const progressKeyboard = {
            inline_keyboard: isAr ? [
              [
                { text: '👥 مقارنة جميع الأطفال جنباً إلى جنب', callback_data: 'view_progress:all' }
              ],
              [
                { text: '👧 بطاقة لارا الأكاديمية', callback_data: 'view_progress:lara' },
                { text: '👧 بطاقة مايا الأكاديمية', callback_data: 'view_progress:maya' },
              ],
              [
                { text: '📱 لوحة تحكم AIM المباشرة', web_app: { url: 'https://aim.getvintel.com' } },
                { text: '🌐 English 🇬🇧', callback_data: 'set_lang:en' }
              ],
              [
                { text: '↩️ العودة للقائمة', callback_data: 'open_main_menu' }
              ]
            ] : [
              [
                { text: '👥 All Kids Side-by-Side Snapshot', callback_data: 'view_progress:all' }
              ],
              [
                { text: '👧 Lara Progress Card', callback_data: 'view_progress:lara' },
                { text: '👧 Maya Progress Card', callback_data: 'view_progress:maya' },
              ],
              [
                { text: '📱 Open Full Web Analytics', web_app: { url: 'https://aim.getvintel.com' } },
                { text: '🌐 العربية 🇪🇬', callback_data: 'set_lang:ar' }
              ],
              [
                { text: '↩️ Back to Menu', callback_data: 'open_main_menu' }
              ]
            ]
          };
          const promptText = isAr
            ? `📊 <b>مستويات الإتقان الأكاديمي والتقدم المعرفي:</b>\n\nاختر من الخيارات أدناه للمقارنة بين الأطفال أو فحص مسار كل طفل على حدة:`
            : `📊 <b>On-Demand Student Mastery & Progress:</b>\n\nChoose a view below to compare all children side-by-side or inspect individual diagnostic trajectories:`;
          await sendAndTrack(chatId, promptText, messageId, progressKeyboard);
          return new Response(JSON.stringify({ ok: true, action: 'progress_prompt_sent' }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }

        if (text.startsWith('/console')) {
          await messaging.sendMessage(chatId,
            `📱 <b>AIM Mastery Console:</b>\n` +
            `<i>Open the real-time cognitive progress and diagnostic dashboard:</i>`,
            messageId,
            {
              inline_keyboard: [
                [
                  { text: '📱 Open AIM Mastery Console', web_app: { url: 'https://aim.getvintel.com' } }
                ]
              ]
            }
          );
          return new Response(JSON.stringify({ ok: true, action: 'console_sent' }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }

        if (text.startsWith('/reset') || text.startsWith('/resetsession')) {
          await resetSessionOnly(chatId, sessionCtx);
          return new Response(JSON.stringify({ ok: true, action: 'session_reset' }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }

        if (text.startsWith('/start')) {
          await sendAndTrack(chatId, 
            `👋 <b>Welcome to HEX-AIM (Adaptive Individualized Mastery)!</b>\n\n` +
            `We turn weekly school quizzes into <b>targeted 4-page sprints (6–10 mins)</b> for your child.\n\n` +
            `📸 <b>To begin:</b> Take a clear photo of your child's marked worksheet (or send an album of pages) and send it here!\n\n` +
            `📄 <b>Direct PDF delivery:</b> Printable PDFs are delivered directly to your chat.\n` +
            `📱 <b>Mini-App:</b> Tap the <b>AIM Console</b> button at the bottom left to view the interactive dashboard anytime.`
          );
          if (messaging.sendInteractiveMenu) {
            const menuRes = await messaging.sendInteractiveMenu(chatId);
            if (menuRes?.result?.message_id && storage.trackBotMessage) {
              await storage.trackBotMessage(chatId, menuRes.result.message_id);
            }
          }
          return new Response(JSON.stringify({ ok: true, action: 'welcome_sent' }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }

        if (text.startsWith('/edit')) {
          const match = text.match(/\/edit\s+(\w+)\s+(?:week\s+)?(\d+)/i);
          if (match) {
            const studentName = match[1]!;
            const newWeek = Number(match[2]!);
            const sId = studentName.toLowerCase().includes('maya') ? 'maya' : 'lara';
            
            await messaging.sendMessage(chatId, `🔄 <b>Re-generating sprint for ${studentName} (Week ${newWeek})...</b>`);
            const payload: ProcessAssessmentPayload = {
              studentId: sId,
              guardianId: `guardian_${chatId}`,
              chatId,
              imageUrls: [],
              subjectId: 'english',
              yearGroup: 'Y4',
              termWeek: newWeek,
              schoolId: 'asten-college',
            };
            await processAssessmentJob(payload);
            return new Response(JSON.stringify({ ok: true, action: 'recompiled_edited_week' }), {
              headers: { 'Content-Type': 'application/json' },
            });
          } else {
            await messaging.sendMessage(chatId, `💡 <i>Usage:</i> <code>/edit [Maya|Lara] Week [N]</code>\n<i>Example:</i> <code>/edit Maya Week 3</code>`);
            return new Response(JSON.stringify({ ok: true, action: 'usage_sent' }), {
              headers: { 'Content-Type': 'application/json' },
            });
          }
        }

        // 2. Voice & Audio note intake (Wave 15: Voice-First Socratic Oral Drill)
        if (message.voice || message.audio) {
          return await handleVoiceMessage(message, env, chatId);
        }

        // 3. Photo & Document intake (Assessment upload)
        const doc = message.document;
        const hasPhoto = photos && Array.isArray(photos) && photos.length > 0;
        const hasDoc = doc && (doc.mime_type?.startsWith('image/') || doc.mime_type === 'application/pdf');

        if (hasPhoto || hasDoc) {
          const fileId = hasPhoto ? photos[photos.length - 1].file_id : doc.file_id;
          const fileUniqueId = hasPhoto 
            ? (photos[photos.length - 1].file_unique_id || fileId) 
            : (doc.file_unique_id || fileId);
          const fileSize = hasPhoto ? photos[photos.length - 1].file_size : doc.file_size;
          const fileName = hasDoc ? doc.file_name : `telegram_photo_${fileUniqueId}.jpg`;

          // Resolve real Telegram CDN URL if token is present
          let resolvedImageUrl = `https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN || 'mock'}/${fileId}.jpg`;
          if (env.TELEGRAM_BOT_TOKEN) {
            try {
              const fileRes = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${fileId}`);
              if (fileRes.ok) {
                const fileData = await fileRes.json() as any;
                if (fileData?.result?.file_path) {
                  resolvedImageUrl = `https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${fileData.result.file_path}`;
                }
              }
            } catch (err) {
              console.warn('[Worker] Telegram getFile warning:', err);
            }
          }

          const guardianId = `guardian_${chatId}`;
          const storage = StorageFactory.getStorage();

          // Intake Deduplication & Strike Interception Gate
          const dedupCheck = await IntakeDeduplicator.evaluateUpload(
            {
              guardianId,
              fileIdentifier: fileUniqueId,
              metadata: {
                filename: fileName,
                fileSize,
              },
            },
            storage,
            settings
          );

          if (dedupCheck.isDuplicate) {
            if (dedupCheck.userMessage) {
              await messaging.sendMessage(chatId, dedupCheck.userMessage, messageId);
            }
            return new Response(JSON.stringify({
              ok: true,
              dedup_action: 'intercepted_duplicate',
              strikeCount: dedupCheck.strikeCount,
              status: dedupCheck.status,
              tokensSaved: dedupCheck.tokensSaved,
            }), {
              headers: { 'Content-Type': 'application/json' },
            });
          }

          // UNIFIED CHAT-LEVEL INTAKE BATCH BUFFER (Aggregates split albums e.g. 10 + 2 photos)
          const activeBatchKey = `intake_active:${chatId}`;
          const isFirstPhoto = !(await storage.hasSeenFileHash('intake_active_seen', chatId));

          // Record this photo URL into the active intake batch
          if (storage.addIntakeBatchItem) {
            await storage.addIntakeBatchItem(activeBatchKey, {
              url: resolvedImageUrl,
              fileUniqueId,
              messageId,
            });
          }

          const jobId = `job_${Date.now()}`;

          if (isFirstPhoto) {
            // Set 60-second atomic TTL so edge crashes or aborts can NEVER permanently deadlock intake
            await storage.recordFileHash('intake_active_seen', chatId, { timestamp: new Date().toISOString() }, 60);

            // Minimal temporary receipt notice (deleted when batch starts processing)
            const receiptMsg = await sendAndTrack(chatId, '📥 <b>Receiving worksheet pages...</b> <i>(Gathering all pages in batch)</i>');

            // Sliding debounce: wait until silence gate (from settings) after the LAST photo arrives
            const runUnifiedBatch = async () => {
              try {
                const startTime = Date.now();
                const silenceMs = settings.get<number>('intake.debounce.silence_ms', 5500);
                const maxWaitMs = settings.get<number>('intake.debounce.max_ceiling_ms', 28000);

                while (Date.now() - startTime < maxWaitMs) {
                  await new Promise(r => setTimeout(r, 2000));
                  const lastSeen = storage.getIntakeLastSeen 
                    ? await storage.getIntakeLastSeen(activeBatchKey) 
                    : 0;
                  if (Date.now() - lastSeen >= silenceMs) {
                    break;
                  }
                }

                // Delete the temporary receiving notice to keep chat clean
                if (receiptMsg?.result?.message_id && env.TELEGRAM_BOT_TOKEN) {
                  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/deleteMessage`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ chat_id: chatId, message_id: receiptMsg.result.message_id }),
                    signal: AbortSignal.timeout(5000),
                  }).catch(err => {
                    console.warn('[Worker] Temporary receipt notice deletion warning:', err);
                  });
                }

                let batchImages: string[] = [resolvedImageUrl];
                let batchFileIds: string[] = [fileUniqueId];
                if (storage.getIntakeBatchItems) {
                  const items = await storage.getIntakeBatchItems(activeBatchKey);
                  if (items && items.length > 0) {
                    batchImages = items.map(it => it.url);
                    batchFileIds = items.map(it => it.fileUniqueId);
                  }
                }
                // Taken after the batch snapshot: every page in it was recorded by the intake gate before now.
                const uploadsRecordedBefore = new Date().toISOString();

                if (storage.clearIntakeBatch) {
                  await storage.clearIntakeBatch(activeBatchKey);
                }

                console.log(`[Worker] Processing unified batch for ${chatId} with ${batchImages.length} images`);

                const largeBatchThreshold = settings.get<number>('intake.batch.large_batch_threshold', 18);
                const chunkSize = settings.get<number>('intake.batch.chunk_size', 12);
                const defaultSchool = settings.get<string>('curriculum.default_school', 'asten-college');
                const defaultSubject = settings.get<string>('curriculum.default_subject', 'english');
                const defaultYearGroup = settings.get<string>('curriculum.default_year_group', 'Y4');
                const defaultTermWeek = settings.get<number>('curriculum.default_term_week', 3);

                if (batchImages.length > largeBatchThreshold) {
                  await sendAndTrack(chatId,
                    `📥 <b>Large Archive Intake Received (${batchImages.length} Pages)</b>\n\n` +
                    `⚡ <i>Offloading to background processing queue in slices of ${chunkSize} pages to ensure zero edge timeouts...</i>`
                  );

                  const queue = QueueFactory.getQueue();
                  const totalChunks = Math.ceil(batchImages.length / chunkSize);
                  for (let i = 0; i < batchImages.length; i += chunkSize) {
                    const chunk = batchImages.slice(i, i + chunkSize);
                    await queue.enqueueJob('process-assessment', {
                      chatId,
                      guardianId,
                      imageUrls: chunk,
                      fileUniqueIds: batchFileIds.slice(i, i + chunkSize),
                      uploadsRecordedBefore,
                      schoolId: defaultSchool,
                      chunkIndex: Math.floor(i / chunkSize) + 1,
                      totalChunks,
                    });
                  }
                } else if (batchImages.length > 1) {
                  await processBatchAssessmentJob({
                    chatId,
                    guardianId,
                    imageUrls: batchImages,
                    fileUniqueIds: batchFileIds,
                    uploadsRecordedBefore,
                    schoolId: defaultSchool,
                  });
                } else {
                  await processAssessmentJob({
                    studentId: 'auto',
                    guardianId,
                    chatId,
                    imageUrls: batchImages,
                    fileUniqueIds: batchFileIds,
                    uploadsRecordedBefore,
                    subjectId: defaultSubject,
                    yearGroup: defaultYearGroup,
                    termWeek: defaultTermWeek,
                    schoolId: defaultSchool,
                  });
                }
              } catch (err: any) {
                console.error('[Worker] Batch processing error:', err);
                // FAIL LOUD: never swallow errors!
                await messaging.sendMessage(chatId,
                  `⚠️ <b>Assessment Diagnostic Failed:</b>\n${err?.message || String(err)}\n\n` +
                  `<i>Zero Silent Fallback Active. Error logged to telemetry.</i>`
                );
              } finally {
                // Guaranteed lock release: ensures subsequent batches are never deadlocked
                const redisStorage = storage as any;
                if (redisStorage.redis) {
                  await redisStorage.redis.del(redisKey(`seen_files:intake_active_seen:${chatId}`)).catch((lockErr: unknown) => {
                    console.warn('[Worker] Batch lock release failed:', lockErr);
                  });
                }
              }
            };

            // The batch's own catch can still throw (its Telegram reply may fail): log that too,
            // so it is reported, and never leave the run unawaited outside a Worker.
            const batchRun = runUnifiedBatch().catch((runErr: unknown) => {
              console.error('[Worker] Batch run failed after its own error handling:', runErr);
            });
            if (_ctx && typeof _ctx.waitUntil === 'function') {
              _ctx.waitUntil(batchRun);
            } else {
              await batchRun;
            }

            return new Response(JSON.stringify({ ok: true, queued: true, batchLeader: true, messageId: jobId }), {
              headers: { 'Content-Type': 'application/json' },
            });
          } else {
            // Sibling photo in the same batch: aggregated silently into the batch leader
            return new Response(JSON.stringify({ ok: true, batched: true }), {
              headers: { 'Content-Type': 'application/json' },
            });
          }
        }

        return new Response(JSON.stringify({ ok: true, note: 'unhandled_message_type' }), {
          headers: { 'Content-Type': 'application/json' },
        });
      } catch (err) {
        console.error('[Worker] Telegram webhook handler error:', err);
        return new Response(JSON.stringify({ ok: false, error: String(err) }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    // QStash Callback Endpoint
    if (url.pathname === '/jobs/process-assessment' && request.method === 'POST') {
      // Set once a claim is taken, so the catch block releases only a claim this request owns.
      let claimedMessageId: string | null = null;
      let claimStorage: ReturnType<typeof StorageFactory.getStorage> | null = null;
      // Set by the job just before its first write or message. A failure after that point is not retried.
      let sideEffectsStarted = false;
      let replayTtlForCatch = 0;
      // Ties the claim to this attempt, so a slow attempt can't mark done or free a later attempt's claim.
      const claimOwner = crypto.randomUUID();
      try {
        // Verify the QStash signature over the raw body before any parsing. Fail closed.
        const rawBody = await request.text();
        const verdict = await verifyQStashRequest({
          body: rawBody,
          signature: request.headers.get(QSTASH_SIGNATURE_HEADER),
          currentSigningKey: env.QSTASH_CURRENT_SIGNING_KEY,
          nextSigningKey: env.QSTASH_NEXT_SIGNING_KEY,
          destinationUrl: settings.get<string>('AIM_WORKER_URL'),
        });
        if (!verdict.ok) {
          console.error(`[Worker] QStash request rejected: ${verdict.status} ${verdict.reason} on /jobs/process-assessment`);
          return new Response(JSON.stringify({ ok: false, error: verdict.error }), {
            status: verdict.status,
            headers: { 'Content-Type': 'application/json' },
          });
        }

        // Replay guard. QStash sends one Upstash-Message-Id per message and retries reuse it.
        // A missing id means the request did not come from QStash.
        const messageId = request.headers.get(QSTASH_MESSAGE_ID_HEADER);
        if (!messageId) {
          console.error('[Worker] QStash request rejected: 400 Bad Request, Upstash-Message-Id header missing on /jobs/process-assessment');
          return new Response(JSON.stringify({ ok: false, error: '400 Bad Request' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          });
        }

        // The TTL comes only from the settings registry. A missing or invalid value fails loudly.
        // SettingsManager falls back to the default when an env value is not a number, so the raw
        // QSTASH_REPLAY_TTL_SECONDS is checked here too: a typo must not silently become 86400.
        const replayTtlSeconds = rawSecondsOverride(env as unknown as Record<string, unknown>, 'QSTASH_REPLAY_TTL_SECONDS')
          ?? settings.get<number>('qstash.replay.ttl_seconds');
        if (typeof replayTtlSeconds !== 'number' || !Number.isInteger(replayTtlSeconds) || replayTtlSeconds <= 0) {
          console.error(`[Worker] QStash replay guard misconfigured: qstash.replay.ttl_seconds must be a positive integer, got ${String(replayTtlSeconds)}; 500 Internal Server Error`);
          return new Response(JSON.stringify({ ok: false, error: '500 Internal Server Error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
        }

        // Lease on a delivery still in flight. A crash leaves the claim pending, so this must end inside QStash's
        // retry window, or every retry gets 409 and the job is lost. Same strict check as the TTL above.
        const pendingTtlSeconds = rawSecondsOverride(env as unknown as Record<string, unknown>, 'QSTASH_REPLAY_PENDING_TTL_SECONDS')
          ?? settings.get<number>('qstash.replay.pending_ttl_seconds');
        if (typeof pendingTtlSeconds !== 'number' || !Number.isInteger(pendingTtlSeconds) || pendingTtlSeconds < QSTASH_MIN_PENDING_TTL_SECONDS || pendingTtlSeconds > Math.min(QSTASH_MAX_PENDING_TTL_SECONDS, replayTtlSeconds)) {
          console.error(`[Worker] QStash replay guard misconfigured: qstash.replay.pending_ttl_seconds must be a whole number from ${QSTASH_MIN_PENDING_TTL_SECONDS} to ${QSTASH_MAX_PENDING_TTL_SECONDS}, and no more than qstash.replay.ttl_seconds; got ${String(pendingTtlSeconds)}; 500 Internal Server Error`);
          return new Response(JSON.stringify({ ok: false, error: '500 Internal Server Error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        replayTtlForCatch = replayTtlSeconds;

        claimStorage = StorageFactory.getStorage();
        // A store whose claims are not atomic across instances cannot guard against replays. Refuse rather than process.
        if (!claimStorage.atomicClaims) {
          console.error(`[Worker] QStash replay guard unavailable: storage claims are not atomic across instances, job not processed for ${messageId}; 503 Service Unavailable`);
          return new Response(JSON.stringify({ ok: false, error: '503 Service Unavailable' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const claim = await claimStorage.claimQStashDelivery(messageId, pendingTtlSeconds, claimOwner);
        if (!claim.claimed) {
          if (claim.state === 'done') {
            console.warn(`[Worker] QStash duplicate delivery ${messageId} on /jobs/process-assessment: already processed, not re-run`);
            return new Response(JSON.stringify({ ok: true, duplicate: true }), {
              headers: { 'Content-Type': 'application/json' },
            });
          }
          // First attempt still running. A 200 here would ack a delivery that has not succeeded, so refuse and let QStash retry.
          console.warn(`[Worker] QStash delivery ${messageId} on /jobs/process-assessment: first attempt in flight, 409 Conflict, QStash will retry`);
          return new Response(JSON.stringify({ ok: false, error: '409 Conflict' }), {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        claimedMessageId = messageId;

        const body = JSON.parse(rawBody) as any;
        const payload: ProcessAssessmentPayload = body.payload || body;
        const result = await processAssessmentJob({
          autoCompileSprint: true,
          ...payload,
        }, { onSideEffectsStart: () => { sideEffectsStarted = true; } });

        // The job has run. If marking it done fails, do not release the claim: a release would let a retry run it again.
        try {
          if (!(await claimStorage.completeQStashDelivery(messageId, replayTtlSeconds, claimOwner))) {
            console.warn(`[Worker] QStash delivery ${messageId}: this attempt's lease ended before it finished, so its claim was not marked done`);
          }
        } catch (completeErr) {
          console.error(`[Worker] QStash replay guard could not mark ${messageId} done; later deliveries get 409 Conflict until its lease ends:`, completeErr);
        }
        claimedMessageId = null;

        return new Response(JSON.stringify({ ok: true, result }), {
          headers: { 'Content-Type': 'application/json' },
        });
      } catch (err) {
        // The job failed after it had already written or sent something. A retry would repeat those writes and
        // messages, so keep the claim as done and tell QStash not to retry: the message goes to the DLQ for review.
        if (claimedMessageId !== null && claimStorage !== null && sideEffectsStarted) {
          try {
            await claimStorage.completeQStashDelivery(claimedMessageId, replayTtlForCatch, claimOwner);
          } catch (completeErr) {
            console.error(`[Worker] QStash replay guard could not close claim ${claimedMessageId} after a partial run; later deliveries get 409 Conflict until the lease ends:`, completeErr);
          }
          console.error(`[Worker] QStash job ${claimedMessageId} failed after partial writes or messages; not retried, sent to the DLQ for review:`, err);
          return new Response(JSON.stringify({ ok: false, error: '489 Partial run, not retried' }), {
            status: 489,
            headers: { 'Content-Type': 'application/json', 'Upstash-NonRetryable-Error': 'true' },
          });
        }
        // Job failed before any write or message: release the claim so QStash's retry can run the job.
        if (claimedMessageId !== null && claimStorage !== null) {
          try {
            await claimStorage.releaseQStashDelivery(claimedMessageId, claimOwner);
          } catch (releaseErr) {
            console.error(`[Worker] QStash replay guard could not release claim ${claimedMessageId}; retries get 409 Conflict until its lease ends:`, releaseErr);
          }
        }
        console.error('[Worker] QStash assessment processing error:', err);
        return new Response(JSON.stringify({ ok: false, error: String(err) }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    return new Response('Not Found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;

// Every uncaught error in fetch, and every console.warn/error from a caught failure, goes to Sentry.
export default Sentry.withSentry((env: Env) => sentryOptions(env), handler);
