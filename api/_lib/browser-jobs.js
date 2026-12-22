// Phase E — server side of browser-companion jobs. The USER approves an exact prompt hash + provider + files; the companion can only report progress/results.
// Reported results are stored as UNVERIFIED evidence (source browser_companion); the server cannot prove which model or account produced them.
import { createHash, randomUUID } from 'node:crypto';
import { PROVIDERS, JOB_MODES, JOB_STATES, TERMINAL, canJobTransition, JOB_LIMITS } from '../../src/lib/browser-jobs.js';
import { hasSecretContent } from './project-inventory.js';
import { redactSecrets } from '../../src/lib/agents/guardian.js';
const e = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const ORIGIN_BOUND = new Set(['ready', 'prompt_inserted', 'sent', 'collecting', 'collected']); // states that assert the companion is on the approved site
const sha = s => createHash('sha256').update(s).digest('hex');
export class BrowserJobStore {
  constructor(adapter) { this.a = adapter; }
  #key = mid => `bjobs:${mid}`;
  async #mutate(owner, mid, fn) { for (let i = 0; i < 6; i++) { const r = await this.a.get(this.#key(mid)); if (r && r.value.owner !== owner) throw e('not_found', 'Mission not found.', 404); const cur = r ? structuredClone(r.value) : { owner, jobs: [] }; const next = await fn(cur); const w = r ? await this.a.compareAndSet(this.#key(mid), r.version, next) : await this.a.putIfAbsent(this.#key(mid), next); if (w.ok) return next; } throw e('conflict', 'Concurrent update; retry.', 409); }
  async list(owner, mid) { const r = await this.a.get(this.#key(mid)); return r && r.value.owner === owner ? r.value.jobs : []; }
  /** Approval is explicit (`confirm === true`) and binds the EXACT prompt via its hash. Secret-like prompts are refused, never silently redacted into something the user did not approve. */
  async create(owner, mid, { provider, prompt, files = [], confirm, purpose = '', mode = 'manual_handoff', termsAcknowledged = false }) {
    if (confirm !== true) throw e('confirmation_required', 'Approving a browser task needs explicit confirmation of the exact prompt.');
    const P = PROVIDERS[provider]; if (!P) throw e('unknown_provider', 'Unsupported provider.'); if (!JOB_MODES.includes(mode)) throw e('invalid_mode', 'Unknown mode.');
    if (mode === 'companion_assisted') { if (P.automation === 'RESTRICTED_BY_TERMS') throw e('automation_restricted_by_terms', `${P.label}: ${P.note}`, 403); if (termsAcknowledged !== true) throw e('terms_acknowledgement_required', `Confirm you have checked ${P.label}'s current terms allow assisted use of your account.`, 403); } const text = String(prompt ?? ''); if (text.trim().length < 3 || text.length > JOB_LIMITS.promptChars) throw e('invalid_prompt', `Prompt must be 3–${JOB_LIMITS.promptChars} characters.`);
    if (hasSecretContent(text) || redactSecrets(text) !== text) throw e('credential_like_content', 'The prompt contains credential-like content and cannot be sent to an external AI site.', 422);
    const fl = (Array.isArray(files) ? files : []).slice(0, JOB_LIMITS.files).map(f => ({ path: String(f.path).slice(0, 240), sha256: String(f.sha256 || '').slice(0, 64) }));
    const job = { id: `bj-${randomUUID().slice(0, 12)}`, provider, origin: P.origin, state: 'approved', purpose: String(purpose).slice(0, 200), prompt: text, promptSha256: sha(text), files: fl, approvedAt: Date.now(), updatedAt: Date.now(), approval: { by: 'session_user', promptSha256: sha(text), files: fl, provider, origin: P.origin, at: Date.now() }, history: [{ state: 'approved', at: Date.now(), by: 'session_user', promptSha256: sha(text) }], mode, automation: P.automation, termsAcknowledged: mode === 'companion_assisted', note: mode === 'manual_handoff' ? 'Manual handoff: copy the approved prompt yourself, use the site yourself, paste the result back. No script touches the site.' : 'The companion inserts the approved prompt; YOU press Send in the site.' };
    await this.#mutate(owner, mid, s => { if (s.jobs.length >= JOB_LIMITS.perMission) throw e('too_many_jobs', 'Too many browser tasks for this mission.', 409); s.jobs.push(job); return s; }); return job;
  }
  /** Companion progress report. Transitions are validated; prompt insertion must echo the approved hash; results are redacted, capped and labelled unverified. */
  async report(owner, mid, jobId, { state, note = '', promptSha256 = null, resultText = null, pageOrigin = null }) {
    if (!JOB_STATES.includes(state)) throw e('invalid_state', 'Unknown state.'); let out;
    await this.#mutate(owner, mid, s => { const j = s.jobs.find(x => x.id === jobId); if (!j) throw e('job_not_found', 'Browser task not found.', 404); if (TERMINAL.has(j.state)) throw e('job_terminal', `Task is already ${j.state}.`, 409);
      if (j.mode === 'manual_handoff') { if (!['collected', 'cancelled', 'failed'].includes(state)) throw e('illegal_transition', 'Manual-handoff tasks only accept pasted results, cancel or failure.', 409); if (state === 'collected') { if (typeof resultText !== 'string' || !resultText.trim()) throw e('empty_result', 'Paste the result text.', 422); const clean = redactSecrets(resultText).slice(0, JOB_LIMITS.resultChars); j.result = { text: clean, chars: clean.length, sha256: sha(clean), truncated: resultText.length > JOB_LIMITS.resultChars, source: 'user_pasted', verified: false, producedBy: 'unknown (pasted by the user; not provable)', at: Date.now() }; } j.state = state; j.updatedAt = Date.now(); j.history.push({ state, at: Date.now(), by: 'session_user', ...(state === 'collected' ? { resultSha256: j.result.sha256 } : {}), note: String(note).slice(0, 200) }); out = j; return s; }
      if (!canJobTransition(j.state, state)) throw e('illegal_transition', `${j.state} -> ${state} is not allowed.`, 409);
      if (ORIGIN_BOUND.has(state) && pageOrigin !== j.origin) throw e('wrong_origin', `The page origin reported (${String(pageOrigin).slice(0, 60)}) is not the approved origin for this task.`, 403);
      if (state === 'prompt_inserted' && promptSha256 !== j.promptSha256) throw e('prompt_mismatch', 'The inserted prompt does not match the approved prompt.', 409);
      if (state === 'collected') { if (typeof resultText !== 'string' || !resultText.trim()) throw e('empty_result', 'A collected task needs result text.', 422); if (j.history.every(h => h.state !== 'sent')) throw e('never_sent', 'Result reported but the prompt was never recorded as sent.', 409); const clean = redactSecrets(resultText).slice(0, JOB_LIMITS.resultChars); j.result = { text: clean, chars: clean.length, sha256: sha(clean), truncated: resultText.length > JOB_LIMITS.resultChars, source: 'browser_companion', verified: false, producedBy: 'unknown (site/account not provable by the server)', at: Date.now() }; }
      j.state = state; j.updatedAt = Date.now(); j.history.push({ state, at: Date.now(), by: 'companion_report', pageOrigin: pageOrigin ? String(pageOrigin).slice(0, 80) : null, ...(state === 'prompt_inserted' ? { promptSha256 } : {}), ...(state === 'collected' ? { resultSha256: j.result.sha256 } : {}), note: String(note).slice(0, 200) }); j.history = j.history.slice(-40); out = j; return s; }); return out;
  }
  cancel(owner, mid, jobId) { return this.report(owner, mid, jobId, { state: 'cancelled', note: 'cancelled by user' }); }
  /** Append-only audit view: every approval and report with actor, origin and hashes (no prompt/result text). */
  async audit(owner, mid) { return (await this.list(owner, mid)).map(j => ({ jobId: j.id, provider: j.provider, approval: j.approval, events: j.history })); }
}
