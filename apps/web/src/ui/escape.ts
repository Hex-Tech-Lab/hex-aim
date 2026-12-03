/**
 * Escape helpers for registry values rendered into the web console (finding F3, PR #3 review).
 *
 * Use escapeHtml for text nodes and quoted HTML attributes, escapeJsString for a value placed INSIDE
 * a quoted JavaScript string literal in an inline script (or an inline on* handler), and jsonForScript
 * for a whole value serialised into an inline <script> block. Rules follow the OWASP XSS Prevention
 * Cheat Sheet. The set is small and fixed, so it is hand-written rather than adding a dependency.
 */

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escapes a value for HTML text nodes and quoted attribute values. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

/** Matches characters that must not appear raw inside a JavaScript string literal or template literal. */
const JS_UNSAFE = /[\u0000-\u001f\\'"`$<>&\u2028\u2029]/g;

function unicodeEscape(ch: string): string {
  return `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
}

/**
 * Escapes a value for use inside a single- or double-quoted JavaScript string (and template literal),
 * including an inline on* attribute. The output contains no raw quote, angle bracket or ampersand.
 */
export function escapeJsString(value: string): string {
  return value.replace(JS_UNSAFE, unicodeEscape);
}

const JSON_UNSAFE = /[<>&\u2028\u2029]/g;

/** JSON-serialises a value so it can sit inside an inline <script> block without closing the tag. */
export function jsonForScript(value: unknown): string {
  return (JSON.stringify(value) ?? 'null').replace(JSON_UNSAFE, unicodeEscape);
}
