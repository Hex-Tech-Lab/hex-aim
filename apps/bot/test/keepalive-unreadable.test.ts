import { describe, expect, it } from 'vitest';
import { sendOpsAlert } from '../src/keepalive.js';

const env = { TELEGRAM_BOT_TOKEN: '123:FAKE', OPS_ALERT_CHAT_ID: '1' } as any;
const fakeFetch = (res: () => Response) => async () => res();

describe('sendOpsAlert unreadable Telegram response', () => {
  it('counts a non-JSON 200 body as not delivered', async () => {
    const ok = await sendOpsAlert(env, 'x', { fetch: fakeFetch(() => new Response('<html>oops</html>', { status: 200 })) as any });
    expect(ok).toBe(false);
  });
  it('counts an empty 200 body as not delivered', async () => {
    const ok = await sendOpsAlert(env, 'x', { fetch: fakeFetch(() => new Response('', { status: 200 })) as any });
    expect(ok).toBe(false);
  });
});
