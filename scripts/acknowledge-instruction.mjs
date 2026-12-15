// The Worker URL comes from the environment only, with no default host. Plain http is refused, so the secret
// header is never sent in clear text, except to localhost when AIM_ALLOW_INSECURE_LOCAL=1 is set explicitly.
const WORKER_URL = process.env.AIM_WORKER_URL || '';

function workerUrlOrFail(raw) {
  if (!raw) {
    console.error('AIM_WORKER_URL is not set. Nothing was sent. Set it to the Worker https URL.');
    process.exit(1);
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    console.error('AIM_WORKER_URL is not a valid URL. Nothing was sent. Set it to the Worker https URL.');
    process.exit(1);
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(local && process.env.AIM_ALLOW_INSECURE_LOCAL === '1')) {
    console.error('AIM_WORKER_URL must be https. Plain http would send the secret in clear text. Nothing was sent.');
    process.exit(1);
  }
  return url.origin;
}

async function main() {
  const workerOrigin = workerUrlOrFail(WORKER_URL);
  const taskNumber = process.argv[2] || 'TASK-20A';
  const action = process.argv[3] || 'Completed & Live in Production';
  const summary = process.argv[4] || 'Delivered side-by-side all-kids comparative progress card in Telegram and established AGY session acknowledgement loop.';
  // AGY_ACK_CHAT_ID may list several allowed chats, comma-separated; the first is the default.
  const chatId = (process.argv[5] || (process.env.AGY_ACK_CHAT_ID || '').split(',')[0] || '').trim();
  // The secret and the chat come from the environment. Nothing is hard-coded, and the secret is never printed.
  const secret = process.env.AGY_ACK_SECRET || '';
  if (!secret || !chatId) {
    console.error('Set AGY_ACK_SECRET and AGY_ACK_CHAT_ID (or pass the chat as the fourth argument: <task> <action> <summary> <chat>). Nothing was sent.');
    process.exit(1);
  }

  console.log(`📤 Sending AGY session confirmation receipt to chat ${chatId}...`);
  console.log(`📌 Task: ${taskNumber}`);
  console.log(`⚡ Action: ${action}`);
  console.log(`📝 Summary: "${summary}"`);

  const res = await fetch(`${workerOrigin}/api/telegram/acknowledge`, {
    method: 'POST',
    // A redirect could carry the secret header to another origin or to plain http, so redirects are refused.
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-AGY-Ack-Secret': secret },
    body: JSON.stringify({
      chatId,
      taskNumber,
      action,
      summary,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error(`❌ Failed to send Telegram acknowledgement (HTTP ${res.status}): ${errText}`);
    process.exit(1);
  }

  const json = await res.json();
  console.log(`✅ Acknowledged successfully via worker:`, json);
}

main().catch(err => {
  console.error('Fatal error acknowledging instruction:', err);
  process.exit(1);
});
