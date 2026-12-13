/**
 * Telegram media references.
 *
 * Telegram file URLs embed the bot token (https://api.telegram.org/file/bot<TOKEN>/...).
 * Anything we store, queue or log must never contain that token. So intake keeps a
 * token-free reference, and the token is used only in memory, at the moment an image
 * is fetched.
 *
 *   tg-path://<file_path>   a known Telegram file path, e.g. tg-path://photos/file_3.jpg
 *   tg-file://<file_id>     a file id whose path was not resolved at intake
 *
 * Any other string is returned unchanged, so non-Telegram URLs keep working.
 */

export const TG_PATH_SCHEME = 'tg-path://';
export const TG_FILE_SCHEME = 'tg-file://';

const TOKEN_URL = /^https:\/\/api\.telegram\.org\/file\/bot[^/]+\/(.+)$/;

let botToken: string | undefined;

/** Called once per request with the secret from the environment. Held in memory only. */
export function configureTelegramMedia(token: string | undefined): void {
  botToken = token && token.trim() !== '' ? token.trim() : undefined;
}

/** Convert a token-bearing Telegram URL into a token-free reference. Other strings pass through. */
export function toStoredMediaRef(url: string): string {
  const m = url.match(TOKEN_URL);
  return m && m[1] ? `${TG_PATH_SCHEME}${m[1]}` : url;
}

/** Replace any bot token in a URL with a placeholder, for logs and error messages. */
export function redactMediaUrl(url: string): string {
  return url.replace(/(api\.telegram\.org\/(?:file\/)?bot)[^/]+/g, '$1<redacted>');
}

/** True when the string is a Telegram reference that must be resolved before fetching. */
export function isMediaRef(value: string): boolean {
  return value.startsWith(TG_PATH_SCHEME) || value.startsWith(TG_FILE_SCHEME);
}

/**
 * Turn a reference into a fetchable URL. The token is used here and nowhere else.
 * Throws when a reference needs the token and none is configured.
 */
export async function resolveMediaRef(
  ref: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (ref.startsWith(TG_PATH_SCHEME)) {
    const path = ref.slice(TG_PATH_SCHEME.length);
    return `https://api.telegram.org/file/bot${requireToken()}/${path}`;
  }
  if (ref.startsWith(TG_FILE_SCHEME)) {
    const fileId = ref.slice(TG_FILE_SCHEME.length);
    const res = await fetchImpl(
      `https://api.telegram.org/bot${requireToken()}/getFile?file_id=${encodeURIComponent(fileId)}`,
      { signal: AbortSignal.timeout(10000) },
    );
    if (!res.ok) throw new Error(`Telegram getFile failed with HTTP ${res.status}`);
    const data = (await res.json()) as { result?: { file_path?: string } };
    const path = data.result?.file_path;
    if (!path) throw new Error('Telegram getFile returned no file_path');
    return `https://api.telegram.org/file/bot${requireToken()}/${path}`;
  }
  return ref;
}

function requireToken(): string {
  if (!botToken) throw new Error('Telegram media reference used before configureTelegramMedia()');
  return botToken;
}
