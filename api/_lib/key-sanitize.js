// Secret-safe key cleanup (no imports; avoids cycles).
/** Clean an env-supplied key: trim, strip wrapping quotes and an accidental "Bearer " prefix. Returns { key, hints }. */
export function sanitizeKey(raw) {
  const original = typeof raw === 'string' ? raw : ''; let key = original.trim(); const hints = { configured: Boolean(original), length: 0, hadOuterWhitespace: original !== original.trim(), hadQuotes: false, hadBearerPrefix: false, hasInnerWhitespace: false, hasNonAscii: false };
  if (/^(["'`]).*\1$/s.test(key)) { key = key.slice(1, -1).trim(); hints.hadQuotes = true; }
  if (/^bearer\s+/i.test(key)) { key = key.replace(/^bearer\s+/i, '').trim(); hints.hadBearerPrefix = true; }
  hints.hasInnerWhitespace = /\s/.test(key); hints.hasNonAscii = /[^\x21-\x7e]/.test(key); hints.length = key.length;
  if (hints.hasInnerWhitespace || hints.hasNonAscii) key = ''; // unusable as an HTTP header value; treated as not configured rather than sent
  return { key, hints };
}
