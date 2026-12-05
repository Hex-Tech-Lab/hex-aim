import { createHash, timingSafeEqual } from 'node:crypto';
import { redisKey } from '@hex-aim/core';
import { MessagingFactory, QueueFactory, StorageFactory, TelegramMessagingAdapter, verifyQStashDelivery } from '@hex-aim/adapters';
import { IntakeDeduplicator, SettingsManager } from '@hex-aim/core';
import { processAssessmentJob, processBatchAssessmentJob, CommittedDeliveryError, IntakeAwaitingConfirmationError, UnresolvedStudentError, type ProcessAssessmentPayload } from './jobs/processAssessment.js';
import { intakeCopy } from './jobs/intakeCopy.js';
import { handleIntakeLifecycleJob, IntakeLifecycleNotDueError } from './handlers/intakeConfirmation.js';
import { redactBotToken } from './jobs/pendingIntakeStore.js';
import { escapeTelegramHtml } from './telegramHtml.js';
import type { IPendingIntakeStore } from '@hex-aim/types';
import { publicUrl } from './publicUrl.js';
import { handleCallbackQuery } from './handlers/callbackHandler.js';
import { purgeAndResetSession, resetSessionOnly, getChatLanguage, setChatLanguage } from './handlers/sessionHandler.js';
import { handleDiagRoutes } from './handlers/diagHandler.js';
import { handleVoiceMessage } from './handlers/voiceHandler.js';

export { PERSISTENT_REPLY_KEYBOARD_EN, PERSISTENT_REPLY_KEYBOARD_AR, PERSISTENT_REPLY_KEYBOARD } from './keyboards.js';
import { PERSISTENT_REPLY_KEYBOARD_EN, PERSISTENT_REPLY_KEYBOARD_AR } from './keyboards.js';
import { displayNameAt, getStudentRegistry, studentIdAt, UnknownStudentError } from '@hex-aim/core';
import { arabicNameAt } from '@hex-aim/core';

export interface Env {
  STORAGE_PROVIDER?: string;
  MESSAGING_PROVIDER?: string;
  QUEUE_PROVIDER?: string;
  VISION_PROVIDER?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_SECRET_TOKEN?: string;
  AGY_ACK_SECRET?: string;
  STUDENT_REGISTRY_JSON?: string; // private registry as JSON (ADR-006); never in the repository // shared secret for POST /api/telegram/acknowledge; the route stays closed while it is unset
  PUBLIC_BASE_URL?: string;
  AGY_ACK_CHAT_ID?: string;
  QSTASH_TOKEN?: string;
  QSTASH_CURRENT_SIGNING_KEY?: string; // verifies that a job delivery came from QStash
  QSTASH_NEXT_SIGNING_KEY?: string;
  UPSTASH_REDIS_REST_URL?: string;
  REDIS_PREFIX?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  GEMINI_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_VISION_MODEL?: string;
  DUB_API_KEY?: string;
  DUB_DOMAIN?: string;
}

/** Header Telegram sends on every webhook call when the bot was registered with a secret_token (Bot API setWebhook). */
export const TELEGRAM_SECRET_HEADER = 'X-Telegram-Bot-Api-Secret-Token';

/**
 * Webhook authentication, fail closed. Returns false when the expected secret is unset, the header is absent, or it differs.
 * Both values are SHA-256 hashed first, so timingSafeEqual always compares two 32-byte buffers in constant time,
 * whatever the lengths of the received and expected secrets.
 */
export function isSecretHeaderAuthorised(request: Request, headerName: string, expectedSecret: string | undefined): boolean {
  if (!expectedSecret) return false;
  const received = request.headers.get(headerName);
  if (received === null) return false;
  const receivedDigest = createHash('sha256').update(received, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expectedSecret, 'utf8').digest();
  return timingSafeEqual(receivedDigest, expectedDigest);
}

export function isTelegramWebhookAuthorised(request: Request, expectedSecret: string | undefined): boolean {
  return isSecretHeaderAuthorised(request, TELEGRAM_SECRET_HEADER, expectedSecret);
}

/** Header that authorises an AGY acknowledgement. The route posts through the bot to any chat, so it must not be open. */
export const AGY_ACK_SECRET_HEADER = 'X-AGY-Ack-Secret';

export default {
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
    if (env.PUBLIC_BASE_URL) settings.set('public.base_url', env.PUBLIC_BASE_URL);
    if (env.AGY_ACK_CHAT_ID) settings.set('agy.ack_chat_id', env.AGY_ACK_CHAT_ID);
    // The private student registry (ADR-006). StudentRegistry reads the dot-case key, not the env name.
    if (env.STUDENT_REGISTRY_JSON) settings.set('student.registry.json', env.STUDENT_REGISTRY_JSON);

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
      if (!isSecretHeaderAuthorised(request, AGY_ACK_SECRET_HEADER, env.AGY_ACK_SECRET)) {
        console.error(`[Worker] AGY acknowledgement rejected: ${AGY_ACK_SECRET_HEADER} header missing or wrong, or AGY_ACK_SECRET is not set (401 Unauthorized, fail closed)`);
        return new Response(JSON.stringify({ ok: false, error: '401 Unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
      }
      try {
        const body = await request.json() as any;
        const { taskNumber, summary, action = 'In Progress' } = body;
        // No founder chat ID in code: the request names the chat, or the AGY_ACK_CHAT_ID setting supplies it.
        const chatId = String(body.chatId || settings.get<string>('agy.ack_chat_id') || '');
        if (chatId === '') {
          console.error('[Worker] AGY acknowledgement rejected: no chatId in the request and AGY_ACK_CHAT_ID is not set (400 Bad Request)');
          return new Response(JSON.stringify({ ok: false, error: 'chatId is required: send chatId or set AGY_ACK_CHAT_ID' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          });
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
        return new Response(JSON.stringify({ ok: false, error: err?.message || String(err) }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    // Telegram Webhook Intake
    if (url.pathname === '/webhook/telegram' && request.method === 'POST') {
      // Authenticate before reading the body. Nothing from the update is logged on rejection.
      if (!isTelegramWebhookAuthorised(request, env.TELEGRAM_SECRET_TOKEN)) {
        if (!env.TELEGRAM_SECRET_TOKEN) {
          console.error('[Worker] TELEGRAM_SECRET_TOKEN is not set: every Telegram webhook request is rejected (401 Unauthorized, fail closed)');
        } else {
          console.error(`[Worker] Telegram webhook rejected: ${TELEGRAM_SECRET_HEADER} header missing or invalid (401 Unauthorized)`);
        }
        return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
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
                { text: `👧 بطاقة ${arabicNameAt(1)} الأكاديمية`, callback_data: `view_progress:${studentIdAt(1)}` },
                { text: `👧 بطاقة ${arabicNameAt(2)} الأكاديمية`, callback_data: `view_progress:${studentIdAt(2)}` },
              ],
              [
                { text: '📱 لوحة تحكم AIM المباشرة', web_app: { url: publicUrl('') } },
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
                { text: `👧 ${displayNameAt(1)} Progress Card`, callback_data: `view_progress:${studentIdAt(1)}` },
                { text: `👧 ${displayNameAt(2)} Progress Card`, callback_data: `view_progress:${studentIdAt(2)}` },
              ],
              [
                { text: '📱 Open Full Web Analytics', web_app: { url: publicUrl('') } },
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
                  { text: '📱 Open AIM Mastery Console', web_app: { url: publicUrl('') } }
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
            // The command carries a typed display name, so it is resolved against the registry, not against IDs.
            let sId: string;
            try {
              sId = getStudentRegistry().resolve(studentName);
            } catch (err) {
              if (!(err instanceof UnknownStudentError)) throw err;
              console.error(`[Worker] /edit rejected: ${err.message} (400 Bad Request)`);
              await messaging.sendMessage(chatId, `⚠️ <b>Unknown student name.</b> No sprint was generated. Use a name from the registered students.`);
              return new Response(JSON.stringify({ ok: false, action: 'unknown_student' }), {
                headers: { 'Content-Type': 'application/json' },
              });
            }
            
            await messaging.sendMessage(chatId, `🔄 <b>Re-generating sprint for ${studentName} (Week ${newWeek})...</b>`);
            const payload: ProcessAssessmentPayload = {
              studentId: sId,
              guardianId: `guardian_${chatId}`,
              chatId,
              imageUrls: [],
              subjectId: settings.get<string>('curriculum.default_subject'),
              yearGroup: settings.get<string>('curriculum.default_year_group'),
              termWeek: newWeek,
              schoolId: settings.get<string>('curriculum.default_school'),
            };
            await processAssessmentJob(payload);
            return new Response(JSON.stringify({ ok: true, action: 'recompiled_edited_week' }), {
              headers: { 'Content-Type': 'application/json' },
            });
          } else {
            await messaging.sendMessage(chatId, `💡 <i>Usage:</i> <code>/edit [${displayNameAt(2)}|${displayNameAt(1)}] Week [N]</code>\n<i>Example:</i> <code>/edit ${displayNameAt(2)} Week 3</code>`);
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
              url: redactBotToken(resolvedImageUrl, env.TELEGRAM_BOT_TOKEN ?? ''),
              fileUniqueId,
              messageId,
              fingerprint: IntakeDeduplicator.computeFingerprint(fileUniqueId, fileName, fileSize),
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
                const silenceMs = settings.get<number>('intake.debounce.silence_ms');
                const maxWaitMs = settings.get<number>('intake.debounce.max_ceiling_ms');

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

                let batchImages: string[] = [redactBotToken(resolvedImageUrl, env.TELEGRAM_BOT_TOKEN ?? '')];
                let batchFingerprints: string[] = [IntakeDeduplicator.computeFingerprint(fileUniqueId, fileName, fileSize)];
                if (storage.getIntakeBatchItems) {
                  const items = await storage.getIntakeBatchItems(activeBatchKey);
                  if (items && items.length > 0) {
                    batchImages = items.map(it => it.url);
                    batchFingerprints = items.map(it => it.fingerprint ?? '');
                  }
                }

                if (storage.clearIntakeBatch) {
                  await storage.clearIntakeBatch(activeBatchKey);
                }

                console.log(`[Worker] Processing unified batch for ${chatId} with ${batchImages.length} images`);

                const largeBatchThreshold = settings.get<number>('intake.batch.large_batch_threshold');
                const chunkSize = settings.get<number>('intake.batch.chunk_size');
                const defaultSchool = settings.get<string>('curriculum.default_school');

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
                      imageUrls: chunk.map((url) => redactBotToken(url, env.TELEGRAM_BOT_TOKEN ?? '')),
                      dedupFingerprints: batchFingerprints.slice(i, i + chunkSize),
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
                    dedupFingerprints: batchFingerprints,
                    schoolId: defaultSchool,
                  });
                } else {
                  // No studentId: the student is read from the worksheet and must resolve in the registry, or the intake is rejected.
                  await processAssessmentJob({
                    guardianId,
                    chatId,
                    imageUrls: batchImages,
                    dedupFingerprints: batchFingerprints,
                    subjectId: settings.get<string>('curriculum.default_subject'),
                    yearGroup: settings.get<string>('curriculum.default_year_group'),
                    termWeek: settings.get<number>('curriculum.default_term_week'),
                    schoolId: defaultSchool,
                  });
                }
              } catch (err: any) {
                console.error('[Worker] Batch processing error:', err);
                // FAIL LOUD: never swallow errors!
                // A rejected unresolved intake already got its explicit reply from processAssessment: do not send a second one.
                if (err instanceof CommittedDeliveryError) {
                  // Saved already: nothing is re-filed. The parent gets the delivery notice, not the generic failure.
                  const lang = await getChatLanguage(storage, chatId).catch(() => 'en' as const);
                  await messaging.sendMessage(chatId, intakeCopy(lang).deliveryFailed)
                    .catch((sendErr) => console.error('[Worker] the delivery-failed notice was not delivered:', sendErr));
                } else if (!(err instanceof UnresolvedStudentError)) await messaging.sendMessage(chatId,
                  `⚠️ <b>Assessment Diagnostic Failed:</b>\n${escapeTelegramHtml(err?.message || String(err))}\n\n` +
                  `<i>Zero Silent Fallback Active. Error logged to telemetry.</i>`
                );
              } finally {
                // Guaranteed lock release, through the same key recordFileHash wrote, so later batches are never deadlocked.
                const releaseLock = (storage as Partial<IPendingIntakeStore>).releaseFileHash;
                if (releaseLock) {
                  await releaseLock.call(storage, 'intake_active_seen', chatId)
                    .catch((releaseErr) => console.error('[Worker] batch lock release failed; the next batch for this chat waits for its TTL:', releaseErr));
                } else {
                  console.error('[Worker] batch lock not released: the storage adapter cannot release file hashes');
                }
              }
            };

            if (_ctx && typeof _ctx.waitUntil === 'function') {
              _ctx.waitUntil(runUnifiedBatch());
            } else {
              runUnifiedBatch();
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
      try {
        // Authenticate before parsing: only QStash may trigger a job (fail closed).
        const rawBody = await request.text();
        const deliveryAuthorised = await verifyQStashDelivery(request.headers.get('upstash-signature'), rawBody, request.url, {
          currentSigningKey: env.QSTASH_CURRENT_SIGNING_KEY,
          nextSigningKey: env.QSTASH_NEXT_SIGNING_KEY,
        });
        if (!deliveryAuthorised) {
          console.error('[Worker] job delivery rejected: Upstash-Signature missing or invalid, or no signing key configured (401 Unauthorized, fail closed)');
          return new Response('Unauthorized', { status: 401 });
        }
        const body = JSON.parse(rawBody) as any;
        if (body.jobName === 'intake-reminder' || body.jobName === 'intake-expire') {
          let outcome: 'sent' | 'noop';
          try {
            outcome = await handleIntakeLifecycleJob(body.jobName, body.payload ?? {}, {
              storage: StorageFactory.getStorage(),
              messaging: MessagingFactory.getMessaging(),
            });
          } catch (err) {
            if (err instanceof IntakeLifecycleNotDueError) {
              return new Response(JSON.stringify({ ok: false, retry: 'not_due' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
            }
            throw err;
          }
          return new Response(JSON.stringify({ ok: true, outcome }), { headers: { 'Content-Type': 'application/json' } });
        }
        const payload: ProcessAssessmentPayload = body.payload || body;
        const result = await processAssessmentJob({
          autoCompileSprint: true,
          ...payload,
        });

        return new Response(JSON.stringify({ ok: true, result }), {
          headers: { 'Content-Type': 'application/json' },
        });
      } catch (err) {
        if (err instanceof CommittedDeliveryError) {
          // The assessment is saved. A retry would file it a second time, so answer 200 and tell the parent once.
          console.error('[Worker] job saved the assessment, then a delivery step failed. Not retried, so it is not filed twice.', err);
          const lang = await getChatLanguage(StorageFactory.getStorage(), err.chatId).catch(() => 'en' as const);
          await MessagingFactory.getMessaging().sendMessage(err.chatId, intakeCopy(lang).deliveryFailed)
            .catch((sendErr) => console.error('[Worker] the delivery-failed notice was not delivered:', sendErr));
          return new Response(JSON.stringify({ ok: false, rejected: 'delivery_failed' }), { headers: { 'Content-Type': 'application/json' } });
        }
        if (err instanceof UnresolvedStudentError) {
          // Permanent rejection, already logged and answered in chat. 200 stops QStash retrying an intake that can never resolve.
          return new Response(JSON.stringify({ ok: false, rejected: err instanceof IntakeAwaitingConfirmationError ? 'awaiting_confirmation' : 'unresolved_student' }), {
            headers: { 'Content-Type': 'application/json' },
          });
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
};
