// Builds the /api/chat messages array so it always satisfies the server contract
// (api/_lib/gateway.js validateChatInput + api/_lib/request.js size limit).
// Without this, a long conversation, a long assistant reply stored in history, or a large attachment
// produced a permanent HTTP 400/413 even though the user did nothing wrong.
export const CHAT_CONTRACT = Object.freeze({ maxMessages: 60, maxMessageChars: 20000, maxTotalChars: 60000, maxBodyBytes: 120000 });
const TRUNC = '\n[…earlier message shortened to fit the request limit…]';
// Cut at a code-point boundary so emoji/astral characters are never split into lone surrogates.
function safeSlice(text, max) { let end = Math.max(0, max); if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] || '')) end--; return text.slice(0, end); }
const bodyBytes = messages => new TextEncoder().encode(JSON.stringify({ messages })).length;

export function buildChatPayload(history, latest, limits = CHAT_CONTRACT) {
  const latestContent = String(latest?.content ?? '') + String(latest?.attachmentPrompt ?? '');
  if (latestContent.length > limits.maxMessageChars) {
    throw new Error(`This prompt plus attachment text is ${latestContent.length.toLocaleString()} characters; the limit is ${limits.maxMessageChars.toLocaleString()} per message. Shorten the prompt or attach less text. Nothing was sent and your prompt and files are kept.`);
  }
  const last = { role: 'user', content: latestContent };
  if (bodyBytes([last]) > limits.maxBodyBytes) {
    throw new Error('This prompt plus attachment text is too large for one request (multi-byte text counts more). Shorten it. Nothing was sent and your prompt and files are kept.');
  }
  const kept = [];
  let chars = latestContent.length;
  let truncated = 0;
  const older = (Array.isArray(history) ? history : []).filter(m => m && ['user', 'assistant', 'system'].includes(m.role) && typeof m.content === 'string');
  for (let i = older.length - 1; i >= 0 && kept.length < limits.maxMessages - 1; i--) {
    let content = older[i].content;
    if (content.length > limits.maxMessageChars) { content = safeSlice(content, limits.maxMessageChars - TRUNC.length) + TRUNC; truncated++; }
    if (chars + content.length > limits.maxTotalChars) break;
    const candidate = [{ role: older[i].role, content }, ...kept, last];
    if (bodyBytes(candidate) > limits.maxBodyBytes) break;
    kept.unshift({ role: older[i].role, content });
    chars += content.length;
  }
  return { messages: [...kept, last], dropped: older.length - kept.length, truncated };
}
