/**
 * Telegram parse_mode HTML accepts only the &, <, > characters as markup-sensitive. Any text that comes from
 * a model, a worksheet, or an error message must be escaped before it is placed in an HTML message. Otherwise
 * Telegram rejects the message (400 Bad Request: can't parse entities) or renders injected tags.
 */
export function escapeTelegramHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
