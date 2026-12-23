// Scoped Android Device Bridge Contract.
// Deny-by-default allowlist of narrow, parameterized local device actions.
// NEVER accepts arbitrary shell commands. Outbound polling uses TERMUX_BRIDGE_TOKEN.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { hasSecretContent } from './project-inventory.js';
import { redactDeep } from '../../src/lib/agents/guardian.js';
import { isBlockedResearchHostname, isPublicResearchAddress } from './web-research.js';
import { isIP } from 'node:net';

const err = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const sha = s => createHash('sha256').update(String(s)).digest('hex');

export const APPROVED_TEST_PRESETS = Object.freeze(['npm_test', 'live_turso', 'freellmapi_health']);

export const AI_HANDOFF_URLS = Object.freeze({
  chatgpt: 'https://chatgpt.com/',
  gemini: 'https://gemini.google.com/',
  claude: 'https://claude.ai/',
  grok: 'https://grok.com/'
});

export const TERMUX_ACTIONS = Object.freeze({
  'termux.open_url': { level: 1, description: 'Open an http(s) URL in the tablet browser' },
  'termux.notify': { level: 1, description: 'Show a bounded Android notification via termux-notification' },
  'termux.toast': { level: 1, description: 'Show a brief on-screen Android toast via termux-toast' },
  'termux.clipboard_set': { level: 1, description: 'Copy non-secret text to the tablet clipboard' },
  'termux.mika_task': { level: 3, description: 'Submit a user-approved task to Mika on the tablet' },
  'termux.mika_doctor': { level: 1, description: 'Check Mika CLI connectivity without starting a task' },
  'termux.mika_export': { level: 1, description: 'Fetch a redacted Mika task log' },
  'termux.playwright_read': { level: 1, description: 'Read public page text with local Playwright or bounded HTTP fetch' },
  'termux.handoff_file_prompt': { level: 1, description: 'Open the native Downloads file handoff with a safe prompt' },
  'termux.run_approved_test': { level: 3, description: 'Run one fixed, pre-approved local diagnostic preset (no arbitrary shell)' }
});

const BRIDGE_ACTIONS = Object.freeze({
  ...TERMUX_ACTIONS,
  'android.bg_task': { level: 3, description: 'Run a user-approved bounded task in an Android virtual display' }
});
const SENSITIVE_PACKAGE = /(?:bank|upi|payment|wallet|paytm|phonepe|gpay|googlepay|bhim|amazonpay|paypal|stripe)/i;

export function validateBridgeAction(action, args = {}) {
  const spec = BRIDGE_ACTIONS[action];
  if (!spec) throw err('unknown_action', `Action "${String(action).slice(0, 40)}" is not in the Termux bridge allowlist.`, 403);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw err('invalid_args', 'Action arguments must be an object.');

  if (action === 'termux.open_url') {
    const raw = String(args.url || '').trim();
    let u;
    try { u = new URL(raw); } catch { throw err('invalid_url', 'A valid http(s) URL is required.'); }
    if (!['https:', 'http:'].includes(u.protocol)) throw err('unsafe_url', 'Only http:// and https:// URLs are allowed.');
    if (raw.length > 1000) throw err('invalid_url', 'URL is too long.');
    return { spec, cleanArgs: { url: u.toString() } };
  }
  if (action === 'termux.notify') {
    const title = String(args.title || '').trim();
    const content = String(args.content || '').trim();
    if (!title || title.length > 80) throw err('invalid_args', 'Notification title must be 1–80 characters.');
    if (!content || content.length > 300) throw err('invalid_args', 'Notification content must be 1–300 characters.');
    if (hasSecretContent(title) || hasSecretContent(content)) throw err('secret_refused', 'Secret-like content cannot be sent to notifications.', 422);
    return { spec, cleanArgs: { title, content } };
  }
  if (action === 'termux.toast') {
    const text = String(args.text || '').trim();
    if (!text || text.length > 200) throw err('invalid_args', 'Toast text must be 1–200 characters.');
    if (hasSecretContent(text)) throw err('secret_refused', 'Secret-like content cannot be shown in toast.', 422);
    return { spec, cleanArgs: { text } };
  }
  if (action === 'termux.clipboard_set') {
    const text = String(args.text || '');
    if (!text.trim() || text.length > 2000) throw err('invalid_args', 'Clipboard text must be 1–2000 characters.');
    if (hasSecretContent(text)) throw err('secret_refused', 'Secret-like content cannot be queued for clipboard.', 422);
    return { spec, cleanArgs: { text } };
  }
  if (action === 'termux.mika_task') {
    const goal = String(args.goal || '').trim();
    if (!goal || goal.length > 2000) throw err('invalid_args', 'Mika task must be 1–2000 characters.');
    if (hasSecretContent(goal)) throw err('secret_refused', 'Secret-like content cannot be sent to Mika.', 422);
    const wait = args.wait ?? false;
    const timeoutSec = args.timeoutSec ?? 45;
    if (typeof wait !== 'boolean') throw err('invalid_args', 'Mika wait must be a boolean.');
    if (!Number.isInteger(timeoutSec) || timeoutSec < 10 || timeoutSec > 90) {
      throw err('invalid_args', 'Mika wait timeout must be 10–90 seconds.');
    }
    return { spec, cleanArgs: { goal, wait, timeoutSec } };
  }
  if (action === 'termux.mika_doctor') return { spec, cleanArgs: {} };
  if (action === 'termux.mika_export') {
    const taskId = String(args.taskId || '');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(taskId)) throw err('invalid_args', 'A valid Mika task ID is required.');
    return { spec, cleanArgs: { taskId } };
  }
  if (action === 'termux.playwright_read') {
    const raw = String(args.url || '').trim();
    let url;
    try { url = new URL(raw); } catch { throw err('invalid_url', 'A valid public http(s) URL is required.'); }
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || raw.length > 2048 ||
        isBlockedResearchHostname(host) || (isIP(host) && !isPublicResearchAddress(host))) {
      throw err('unsafe_url', 'Only credential-free public http(s) URLs are allowed.');
    }
    if (hasSecretContent(raw)) throw err('secret_refused', 'Secret-like content cannot be sent to web research.', 422);
    return { spec, cleanArgs: { url: url.toString() } };
  }
  if (action === 'termux.handoff_file_prompt') {
    const prompt = String(args.prompt || '').trim();
    if (!prompt || prompt.length > 6000) throw err('invalid_args', 'File handoff prompt must be 1–6000 characters.');
    if (hasSecretContent(prompt)) throw err('secret_refused', 'Secret-like content cannot be queued for file handoff.', 422);
    return { spec, cleanArgs: { prompt } };
  }
  if (action === 'termux.run_approved_test') {
    const preset = String(args.preset || '').trim();
    if (!APPROVED_TEST_PRESETS.includes(preset)) throw err('invalid_preset', `Preset must be one of: ${APPROVED_TEST_PRESETS.join(', ')}.`);
    return { spec, cleanArgs: { preset } };
  }
  if (action === 'android.bg_task') {
    const packageName = String(args.packageName || '').trim();
    const goal = String(args.goal || '').trim();
    if (!/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*){1,15}$/.test(packageName)) {
      throw err('invalid_args', 'A valid Android package name is required.');
    }
    if (SENSITIVE_PACKAGE.test(packageName)) throw err('sensitive_app_blocked', 'Financial and payment apps are blocked.', 403);
    if (!goal || goal.length > 2000) throw err('invalid_args', 'Android task must be 1–2000 characters.');
    if (hasSecretContent(goal)) throw err('secret_refused', 'Secret-like content cannot be sent to an Android task.', 422);
    return { spec, cleanArgs: { packageName, goal } };
  }
  throw err('unknown_action', 'Action denied.');
}

export function verifyBridgeToken(supplied, env = process.env) {
  const expected = env.TERMUX_BRIDGE_TOKEN ? String(env.TERMUX_BRIDGE_TOKEN) : '';
  if (!expected || expected.length < 16) return { ok: false, code: 'bridge_not_configured' };
  const s = typeof supplied === 'string' ? supplied.trim() : '';
  if (!s) return { ok: false, code: 'missing_bridge_token' };
  const key = env.SESSION_SECRET || expected;
  const d = v => createHmac('sha256', String(key)).update(v).digest();
  return timingSafeEqual(d(s), d(expected)) ? { ok: true } : { ok: false, code: 'invalid_bridge_token' };
}

export class DeviceBridgeStore {
  constructor(adapter, { now = () => Date.now() } = {}) { this.a = adapter; this.now = now; }
  #k(owner, id) { return `bridge:${owner}:${id}`; }

  async enqueue(owner, actor, { action, args = {}, confirm = false, ttlMs = 10 * 60_000 } = {}) {
    if (!actor || !['user', 'model', 'system'].includes(actor.kind)) throw err('permission_denied', 'Unidentified actor.', 403);
    const { spec, cleanArgs } = validateBridgeAction(action, args);
    if (spec.level === 3) {
      if (actor.kind !== 'user' || confirm !== true) throw err('permission_denied', `Action "${action}" is Level 3 and requires explicit user confirmation.`, 403);
    }
    const at = this.now();
    const boundedTtl = Math.min(Math.max(Number(ttlMs) || 60_000, 30_000), 15 * 60_000);
    const id = `job-${sha(`${owner}:${action}:${at}:${randomBytes(6).toString('hex')}`).slice(0, 12)}`;
    const nonce = randomBytes(16).toString('hex');
    const job = {
      id, owner, action, level: spec.level, args: cleanArgs,
      state: 'queued', nonce, deviceId: null,
      createdAt: at, expiresAt: at + boundedTtl, claimedAt: null, completedAt: null,
      result: null, actor: actor.kind
    };
    const r = await this.a.putIfAbsent(this.#k(owner, id), job);
    if (!r.ok) throw err('conflict', 'Job id collision.', 409);
    return this.#pub(job);
  }

  async list(owner) {
    const rows = await this.a.list(`bridge:${owner}:`, 100);
    return rows.map(r => this.#pub(r.value)).sort((a, b) => b.createdAt - a.createdAt);
  }

  /** Atomic CAS claim of the oldest unexpired queued job. Returns { job, nonce } or null. */
  async claimNext(owner, deviceId, actions = Object.keys(TERMUX_ACTIONS)) {
    const dev = String(deviceId || '').trim();
    if (!/^[a-zA-Z0-9._-]{3,64}$/.test(dev)) throw err('invalid_device', 'Valid deviceId (3–64 safe chars) is required.');
    if (!Array.isArray(actions) || !actions.length || actions.length > 16 ||
        actions.some(action => !Object.hasOwn(BRIDGE_ACTIONS, action))) {
      throw err('invalid_actions', 'Runner actions must be a non-empty list of allowlisted actions.');
    }
    const accepted = new Set(actions);
    const now = this.now();
    const rows = (await this.a.list(`bridge:${owner}:`, 100))
      .map(r => r.value)
      .filter(j => j.state === 'queued' && j.expiresAt > now && accepted.has(j.action))
      .sort((a, b) => a.createdAt - b.createdAt);
    for (const candidate of rows) {
      const cur = await this.a.get(this.#k(owner, candidate.id));
      if (!cur || cur.value.state !== 'queued' || cur.value.expiresAt <= now) continue;
      const next = { ...cur.value, state: 'claimed', deviceId: dev, claimedAt: now };
      const w = await this.a.compareAndSet(this.#k(owner, candidate.id), cur.version, next);
      if (w.ok) return { job: this.#pub(next), nonce: next.nonce };
    }
    return null;
  }

  /** Complete a claimed job using its single-use nonce and matching deviceId. Secrets are redacted before saving. */
  async complete(owner, jobId, { deviceId, nonce, ok, summary = '', exitCode = null, output = '' } = {}) {
    const cur = await this.a.get(this.#k(owner, String(jobId || '')));
    if (!cur) throw err('not_found', 'Bridge job not found.', 404);
    const j = cur.value;
    if (j.state !== 'claimed') throw err('invalid_state', `Job is "${j.state}", not claimed.`, 409);
    if (j.deviceId !== String(deviceId || '').trim()) throw err('device_mismatch', 'Device id does not match the claimant.', 403);
    if (!nonce || String(nonce) !== j.nonce) throw err('invalid_nonce', 'Invalid or replayed job nonce.', 403);
    const next = {
      ...j,
      state: ok ? 'completed' : 'failed',
      nonce: null, // single-use: consumed immediately
      completedAt: this.now(),
      result: redactDeep({ ok: Boolean(ok), summary: String(summary || '').slice(0, 300), exitCode: Number.isInteger(exitCode) ? exitCode : null, output: String(output || '').slice(0, 4000) })
    };
    const w = await this.a.compareAndSet(this.#k(owner, j.id), cur.version, next);
    if (!w.ok) throw err('conflict', 'Concurrent update.', 409);
    return this.#pub(next);
  }

  async cancel(owner, jobId) {
    const cur = await this.a.get(this.#k(owner, String(jobId || '')));
    if (!cur) throw err('not_found', 'Bridge job not found.', 404);
    if (['completed', 'failed', 'cancelled'].includes(cur.value.state)) throw err('invalid_state', `Job is already ${cur.value.state}.`, 409);
    const next = { ...cur.value, state: 'cancelled', nonce: null, completedAt: this.now() };
    const w = await this.a.compareAndSet(this.#k(owner, cur.value.id), cur.version, next);
    if (!w.ok) throw err('conflict', 'Concurrent update.', 409);
    return this.#pub(next);
  }

  #pub(j) { const { nonce, ...rest } = j; return rest; }
}
