// Phase G — server-side notification records + history. Delivery to the device (in-app list / Notification API / push) is a client concern;
// this module guarantees the RECORD is durable (as far as the adapter), de-duplicated and truthful about the real outcome. No push service is provisioned.
import { createHash } from 'node:crypto';
import { redactDeep } from '../../src/lib/agents/guardian.js';
const e = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
export const EVENTS = Object.freeze({
  completed: { severity: 'success', verb: 'has been completed' }, failed: { severity: 'error', verb: 'has failed' }, blocked: { severity: 'warning', verb: 'needs your attention' },
  waiting_external: { severity: 'info', verb: 'is waiting for an external service' }, ready_for_approval: { severity: 'action', verb: 'is ready for your approval' },
  started: { severity: 'info', verb: 'has been started' }, paused: { severity: 'info', verb: 'has been paused' }, resumed: { severity: 'info', verb: 'has been resumed' },
  release_ready: { severity: 'success', verb: 'has a release artifact ready' }, resume_reminder: { severity: 'info', verb: 'is paused and can be resumed' }
});
export const address = (env = process.env) => String(env.ALLROUNDER_USER_ADDRESS || 'Arjun sir').replace(/[^\p{L}\p{N} .'-]/gu, '').slice(0, 40) || 'Arjun sir';
/** Wording: "Arjun sir, your task "X" has been completed." + the real result line. Never states more than the recorded outcome. */
export function buildMessage(event, { title, detail = '' }, env = process.env) {
  const def = EVENTS[event]; if (!def) throw e('unknown_event', 'Unknown notification event.');
  const t = String(title || 'task').replace(/\s+/g, ' ').slice(0, 80);
  return { title: `${def.severity === 'success' ? 'Done' : def.severity === 'error' ? 'Failed' : def.severity === 'action' ? 'Action needed' : 'Update'}: ${t}`, body: `${address(env)}, your task "${t}" ${def.verb}.${detail ? ` ${String(detail).slice(0, 240)}` : ''}`, severity: def.severity };
}
export class NotificationStore {
  constructor(adapter, { now = () => Date.now(), env = process.env } = {}) { this.a = adapter; this.now = now; this.env = env; }
  /** Idempotent per (mission, event, ref): recovery or a repeated step can never produce a duplicate notification. */
  async emit(owner, { event, missionId, runId = null, ref = '', title, detail = '' }) {
    const m = buildMessage(event, { title, detail }, this.env); const dk = createHash('sha256').update(`${owner}|${missionId}|${runId}|${event}|${ref}`).digest('hex').slice(0, 20);
    const t = this.now(); const rec = redactDeep({ id: `n-${String(t).padStart(14, '0')}-${dk.slice(0, 6)}`, dedupe: dk, event, missionId, runId, ref: String(ref).slice(0, 80), ...m, at: t, readAt: null });
    const g = await this.a.putIfAbsent(`notifdedupe:${owner}:${dk}`, { at: t }); if (!g.ok) return { duplicate: true };
    const r = await this.a.putIfAbsent(`notif:${owner}:${rec.id}`, rec); return r.ok ? { duplicate: false, notification: rec } : { duplicate: true };
  }
  async list(owner, { unreadOnly = false, limit = 50 } = {}) { const rows = (await this.a.list(`notif:${owner}:`, 500)).map(r => r.value).sort((x, y) => y.at - x.at); const out = unreadOnly ? rows.filter(r => !r.readAt) : rows; return { notifications: out.slice(0, Math.min(Math.max(limit, 1), 200)), unread: rows.filter(r => !r.readAt).length }; }
  async ack(owner, ids) { let n = 0; for (const id of (Array.isArray(ids) ? ids : [ids]).slice(0, 100)) { for (let i = 0; i < 3; i++) { const r = await this.a.get(`notif:${owner}:${String(id)}`); if (!r || r.value.readAt) break; const w = await this.a.compareAndSet(`notif:${owner}:${String(id)}`, r.version, { ...r.value, readAt: this.now() }); if (w.ok) { n++; break; } } } return { acknowledged: n }; }
}
