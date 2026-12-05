import { resolveImageMime } from './imageMime.js';

/**
 * Turns an image reference into a data URI for a vision model.
 *
 * A Telegram file URL carries the bot token in its path. So this function never returns the URL, and never puts
 * it in an error or a log. A failed fetch throws with its status and no URL, and the image is not sent to the model.
 * Nothing falls back silently.
 */
export async function imageToDataUri(url: string, timeoutMs: number): Promise<string> {
  if (url.startsWith('data:')) return url;
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    throw new Error('Image reference is neither a data URI nor an HTTP(S) URL. The page was not sent to the vision model.');
  }

  let res: Response;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HEX-AIM-Intake/1.0)' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (fetchErr) {
    const name = fetchErr instanceof Error ? fetchErr.name : 'unknown error';
    throw new Error(`Image fetch failed before a response (${name}). The page was not sent to the vision model.`);
  }
  if (!res.ok) {
    throw new Error(`Image fetch failed: HTTP ${res.status} ${res.statusText}. The page was not sent to the vision model.`);
  }

  const bytes = new Uint8Array(await res.arrayBuffer());
  const mimeType = resolveImageMime(bytes, res.headers.get('content-type'), url);
  return `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`;
}
