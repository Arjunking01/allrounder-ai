export function mergeRecordsById(existing = [], incoming = [], limit = 500) {
  const output = [];
  const seen = new Set();
  for (const record of [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    if (!record || typeof record.id !== 'string' || !record.id || seen.has(record.id)) continue;
    seen.add(record.id);
    output.push(record);
  }
  return output.slice(-Math.max(1, limit));
}

export function mergeChats(existing = [], incoming = [], chatLimit = 200) {
  const current = Array.isArray(existing) ? existing : [];
  const imported = Array.isArray(incoming) ? incoming : [];
  const byId = new Map(current.filter(chat => chat && typeof chat.id === 'string').map(chat => [chat.id, chat]));
  for (const chat of imported) {
    if (!chat || typeof chat.id !== 'string' || !chat.id) continue;
    const previous = byId.get(chat.id);
    if (!previous) {
      byId.set(chat.id, { ...chat, messages: mergeRecordsById([], chat.messages, 2000) });
      continue;
    }
    byId.set(chat.id, {
      ...previous,
      title: previous.title || chat.title,
      messages: mergeRecordsById(previous.messages, chat.messages, 2000),
      updatedAt: Math.max(Number(previous.updatedAt) || 0, Number(chat.updatedAt) || 0)
    });
  }
  return [...byId.values()].slice(-Math.max(1, chatLimit));
}

export function sanitizeAttachmentContext(items, maxChars = 60000) {
  if (!Array.isArray(items)) return [];
  let remaining = Math.max(0, Math.min(Number(maxChars) || 0, 60000));
  const output = [];
  for (const item of items.slice(0, 5)) {
    if (!item || typeof item.name !== 'string' || typeof item.text !== 'string' || remaining <= 0) continue;
    const text = item.text.slice(0, remaining);
    if (!text) continue;
    output.push({ name: item.name.slice(0, 160), text });
    remaining -= text.length;
  }
  return output;
}
