// Phase E: browser-companion protocol + server job store + extension static checks. MOCKED (no live site, no real browser extension run).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { PROVIDERS, JOB_TRANSITIONS, JOB_STATES, canJobTransition, detectBlock } from '../src/lib/browser-jobs.js';
import { BrowserJobStore } from '../api/_lib/browser-jobs.js';
import { MemoryAdapter, TaskStore, setTaskStoreForTests } from '../api/_lib/task-store.js';
import { setSession } from '../api/_lib/auth.js';
import missionsRoute from '../api/missions.js';
const sha = s => createHash('sha256').update(s).digest('hex');
const ok = async (st, owner, mid, id, ...states) => { let j; const origin = (await st.list(owner, mid)).find(x => x.id === id).origin; for (const s of states) j = await st.report(owner, mid, id, { pageOrigin: origin, ...(typeof s === 'string' ? { state: s } : s) }); return j; };

test('state machine: every state is declared, terminal states have no exits, no skipping to collected', () => {
  for (const [k, v] of Object.entries(JOB_TRANSITIONS)) { assert.ok(JOB_STATES.includes(k)); for (const t of v) assert.ok(JOB_STATES.includes(t)); }
  for (const t of ['collected', 'failed', 'cancelled']) assert.deepEqual(JOB_TRANSITIONS[t], []); assert.equal(canJobTransition('approved', 'collected'), false); assert.equal(canJobTransition('ready', 'sent'), false);
});
test('detectBlock only STOPS: captcha/login -> needs_user, usage limit -> waiting_for_external_service; ordinary text -> nothing', () => {
  assert.equal(detectBlock('Please verify you are human (CAPTCHA)').state, 'needs_user'); assert.equal(detectBlock('Sign in to continue').kind, 'login'); assert.equal(detectBlock('Enter the verification code we sent').kind, 'login');
  const l = detectBlock('You have reached your usage limit. Resets at 9 PM.'); assert.equal(l.state, 'waiting_for_external_service'); assert.match(l.reason, /No account switching/); assert.equal(detectBlock('Here is your answer about limits in calculus.').kind, null); assert.equal(detectBlock('Here is a recipe for soup.').kind, null);
});
test('approval binds the exact prompt hash; secret-like prompts, unknown providers and missing confirmation are refused', async () => {
  const st = new BrowserJobStore(new MemoryAdapter()); const good = { provider: 'grok', prompt: 'Review this plan briefly.', confirm: true, mode: 'companion_assisted', termsAcknowledged: true };
  await assert.rejects(st.create('o', 'm', { ...good, confirm: false }), x => x.code === 'confirmation_required'); await assert.rejects(st.create('o', 'm', { ...good, provider: 'evil' }), x => x.code === 'unknown_provider'); await assert.rejects(st.create('o', 'm', { ...good, prompt: 'use sk-' + 'a'.repeat(40) }), x => x.code === 'credential_like_content'); await assert.rejects(st.create('o', 'm', { ...good, prompt: ' ' }), x => x.code === 'invalid_prompt');
  const j = await st.create('o', 'm', good); assert.equal(j.promptSha256, sha(good.prompt)); assert.equal(j.mode, 'companion_assisted'); assert.equal(j.origin, PROVIDERS.grok.origin);
  await ok(st, 'o', 'm', j.id, 'opening', 'ready'); await assert.rejects(st.report('o', 'm', j.id, { state: 'prompt_inserted', pageOrigin: j.origin, promptSha256: sha('a different prompt') }), x => x.code === 'prompt_mismatch'); assert.equal((await st.report('o', 'm', j.id, { state: 'prompt_inserted', pageOrigin: j.origin, promptSha256: j.promptSha256 })).state, 'prompt_inserted');
});
test('results: need a recorded send, are redacted + capped + labelled UNVERIFIED; illegal transitions and terminal reuse refused; owner isolation', async () => {
  const st = new BrowserJobStore(new MemoryAdapter()); const j = await st.create('o', 'm', { provider: 'chatgpt', prompt: 'Summarise X', confirm: true, mode: 'companion_assisted', termsAcknowledged: true });
  await assert.rejects(ok(st, 'o', 'm', j.id, 'collected'), x => x.code === 'illegal_transition'); await ok(st, 'o', 'm', j.id, 'opening', 'ready', { state: 'prompt_inserted', promptSha256: j.promptSha256 }, 'sent', 'collecting');
  await assert.rejects(st.report('o', 'm', j.id, { state: 'collected', pageOrigin: j.origin, resultText: '  ' }), x => x.code === 'empty_result');
  const done = await st.report('o', 'm', j.id, { state: 'collected', pageOrigin: j.origin, resultText: 'Answer with key sk-' + 'z'.repeat(40) + ' end' }); assert.equal(done.result.verified, false); assert.equal(done.result.source, 'browser_companion'); assert.ok(!done.result.text.includes('z'.repeat(40))); assert.match(done.result.producedBy, /not provable/);
  await assert.rejects(st.report('o', 'm', j.id, { state: 'failed' }), x => x.code === 'job_terminal'); await assert.rejects(st.report('intruder', 'm', j.id, { state: 'failed' }), x => x.code === 'not_found'); assert.deepEqual(await st.list('intruder', 'm'), []);
  const j2 = await st.create('o', 'm', { provider: 'gemini', prompt: 'Hello there', confirm: true, mode: 'companion_assisted', termsAcknowledged: true }); await ok(st, 'o', 'm', j2.id, 'opening', 'ready'); await assert.rejects(st.report('o', 'm', j2.id, { state: 'collected', pageOrigin: j2.origin, resultText: 'x' }), x => x.code === 'illegal_transition');
});
test('service limit -> waiting_for_external_service keeps the task + prompt and can resume later; user can cancel', async () => {
  const st = new BrowserJobStore(new MemoryAdapter()); const j = await st.create('o', 'm', { provider: 'chatgpt', prompt: 'Long task here', confirm: true, mode: 'companion_assisted', termsAcknowledged: true }); await ok(st, 'o', 'm', j.id, 'opening', 'ready', { state: 'prompt_inserted', promptSha256: j.promptSha256 }, 'sent', { state: 'waiting_for_external_service', note: 'limit' });
  const w = (await st.list('o', 'm'))[0]; assert.equal(w.state, 'waiting_for_external_service'); assert.equal(w.prompt, 'Long task here'); assert.equal((await st.report('o', 'm', j.id, { state: 'opening' })).state, 'opening'); assert.equal((await st.cancel('o', 'm', j.id)).state, 'cancelled');
});
test('API: create needs session + mission + confirm; report round trip writes mission checkpoints', async () => {
  process.env.SESSION_SECRET = 'e-secret'; const ts = new TaskStore(new MemoryAdapter()); setTaskStoreForTests(ts); const r0 = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r0); const ck = r0.headers['Set-Cookie'].split(';')[0];
  const call = async body => { const res = { statusCode: 200, status(x) { this.statusCode = x; return this; }, json(d) { this.data = d; return this; }, setHeader() {} }; await missionsRoute(Object.assign(new EventEmitter(), { method: 'POST', body, query: {}, headers: { cookie: ck } }), res); return res; };
  const mid = (await call({ action: 'create', mission: { title: 'b' } })).data.mission.id;
  assert.equal((await call({ action: 'browser_job_create', id: 'nope', provider: 'grok', prompt: 'abc', confirm: true, mode: 'companion_assisted', termsAcknowledged: true })).statusCode, 404); assert.equal((await call({ action: 'browser_job_create', id: mid, provider: 'grok', prompt: 'abc def', confirm: false })).statusCode, 400);
  const j = (await call({ action: 'browser_job_create', id: mid, provider: 'grok', prompt: 'abc def', confirm: true, mode: 'companion_assisted', termsAcknowledged: true, purpose: 'review' })).data.job; assert.equal(j.state, 'approved');
  for (const s of ['opening', 'ready']) assert.equal((await call({ action: 'browser_job_report', id: mid, jobId: j.id, state: s, pageOrigin: j.origin })).statusCode, 200);
  assert.equal((await call({ action: 'browser_job_report', id: mid, jobId: j.id, state: 'prompt_inserted', pageOrigin: j.origin, promptSha256: 'bad' })).statusCode, 409);
  for (const [s, x] of [['prompt_inserted', { promptSha256: j.promptSha256 }], ['sent', {}], ['collecting', {}], ['collected', { resultText: 'Done.' }]]) assert.equal((await call({ action: 'browser_job_report', id: mid, jobId: j.id, state: s, pageOrigin: j.origin, ...x })).statusCode, 200);
  const list = (await call({ action: 'browser_job_list', id: mid })).data.jobs; assert.equal(list[0].result.verified, false); const m = (await call({ action: 'recover' })); const got = await new (await import('../api/_lib/mission-store.js')).MissionStore(ts).get((await ts.a.get(`mission:${mid}`)).value.owner, mid); assert.ok(got.checkpoints.some(c => /result collected \(unverified\)/.test(c.note)));
});
test('companion extension: valid MV3 manifest, narrow permissions, no remote code, scripts parse, never presses Send or handles credentials', () => {
  const mf = JSON.parse(readFileSync('companion/manifest.json', 'utf8')); assert.equal(mf.manifest_version, 3); assert.ok(!JSON.stringify(mf).includes('claude.ai'), 'extension must not load on claude.ai'); assert.ok(!readFileSync('companion/content.js', 'utf8').includes("'claude.ai':")); assert.deepEqual(mf.permissions, ['storage']); assert.ok(!JSON.stringify(mf).includes('<all_urls>')); assert.ok(mf.host_permissions.every(h => Object.values(PROVIDERS).some(p => h === `${p.origin}/*`)));
  assert.match(mf.content_security_policy.extension_pages, /script-src 'self'/); for (const f of ['content.js', 'popup.js']) execFileSync(process.execPath, ['--check', `companion/${f}`]);
  const src = readFileSync('companion/content.js', 'utf8') + readFileSync('companion/popup.js', 'utf8'); assert.ok(!/\.click\(\)|requestSubmit|\.submit\(|type\s*=\s*['"]password|document\.cookie|localStorage|eval\(|new Function|importScripts|fetch\(['"]http/.test(src), 'no send-click, credential, cookie or remote-code access'); assert.match(src, /press Send yourself/);
});

test('origin is ENFORCED server-side (wrong/missing origin refused, state unchanged) and every event is in the audit trail without prompt/result text', async () => {
  const st = new BrowserJobStore(new MemoryAdapter()); const j = await st.create('o', 'm', { provider: 'grok', prompt: 'Secret-free prompt', confirm: true, mode: 'companion_assisted', termsAcknowledged: true }); await st.report('o', 'm', j.id, { state: 'opening' });
  for (const bad of [undefined, null, 'https://evil.example', 'https://grok.com.evil.example', 'http://claude.ai']) await assert.rejects(st.report('o', 'm', j.id, { state: 'ready', pageOrigin: bad }), x => x.code === 'wrong_origin');
  assert.equal((await st.list('o', 'm'))[0].state, 'opening'); await ok(st, 'o', 'm', j.id, 'ready', { state: 'prompt_inserted', promptSha256: j.promptSha256 }, 'sent', 'collecting', { state: 'collected', resultText: 'Answer' });
  const a = (await st.audit('o', 'm'))[0]; assert.equal(a.approval.by, 'session_user'); assert.equal(a.approval.promptSha256, j.promptSha256); assert.deepEqual(a.events.map(e => e.state), ['approved', 'opening', 'ready', 'prompt_inserted', 'sent', 'collecting', 'collected']); assert.ok(a.events.slice(2).every(e => e.pageOrigin === 'https://grok.com')); assert.equal(a.events.at(-1).resultSha256.length, 64);
  assert.ok(!JSON.stringify(a).includes('Secret-free prompt') && !JSON.stringify(a).includes('Answer'));
});

test('Claude is manual-handoff ONLY (terms restrict scripted access); assisted mode needs a terms acknowledgement; manual jobs accept pasted results as UNVERIFIED and never run the companion path', async () => {
  const st = new BrowserJobStore(new MemoryAdapter()); const base = { prompt: 'Please review this plan', confirm: true };
  await assert.rejects(st.create('o', 'm', { ...base, provider: 'claude', mode: 'companion_assisted', termsAcknowledged: true }), x => x.code === 'automation_restricted_by_terms'); await assert.rejects(st.create('o', 'm', { ...base, provider: 'grok', mode: 'companion_assisted' }), x => x.code === 'terms_acknowledgement_required'); await assert.rejects(st.create('o', 'm', { ...base, provider: 'grok', mode: 'robot' }), x => x.code === 'invalid_mode');
  assert.equal(PROVIDERS.claude.automation, 'RESTRICTED_BY_TERMS'); const j = await st.create('o', 'm', { ...base, provider: 'claude' }); assert.equal(j.mode, 'manual_handoff'); assert.equal(j.termsAcknowledged, false);
  for (const s of ['opening', 'ready', 'sent', 'collecting']) await assert.rejects(st.report('o', 'm', j.id, { state: s, pageOrigin: j.origin }), x => x.code === 'illegal_transition');
  await assert.rejects(st.report('o', 'm', j.id, { state: 'collected', resultText: ' ' }), x => x.code === 'empty_result'); const d = await st.report('o', 'm', j.id, { state: 'collected', resultText: 'pasted answer sk-' + 'q'.repeat(40) });
  assert.equal(d.result.source, 'user_pasted'); assert.equal(d.result.verified, false); assert.ok(!d.result.text.includes('q'.repeat(40))); assert.equal((await st.audit('o', 'm'))[0].events.at(-1).by, 'session_user');
  const src = readFileSync('companion/popup.js', 'utf8'); assert.match(src, /j\.mode === 'companion_assisted'/);
});
