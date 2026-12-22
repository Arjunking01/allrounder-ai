import test from 'node:test';
import assert from 'node:assert/strict';
import { missionApi, missionButtons, missionSummary, storageBanner } from '../src/lib/mission-client.js';
import { TRANSITIONS } from '../src/lib/agents/mission-machine.js';
const M = (state, extra = {}) => ({ id: 'm', title: 't', state, linkedTasks: [], retryCount: 0, history: [{ to: state }], verification: null, error: null, ...extra });
test('buttons offered are ALWAYS legal transitions (UI can never offer an illegal move)', () => { for (const s of Object.keys(TRANSITIONS)) for (const b of missionButtons(M(s))) assert.ok(TRANSITIONS[s].includes(b.to), `${s}→${b.to}`); });
test('paused offers Resume; terminal missions offer nothing; completion is flagged as needing evidence', () => {
  assert.ok(missionButtons(M('paused')).some(b => b.label === 'Resume' && b.to === 'queued')); assert.deepEqual(missionButtons(M('completed')), []); assert.deepEqual(missionButtons(M('cancelled')), []);
  assert.equal(missionButtons(M('verifying')).find(b => b.to === 'completed').needsEvidence, true);
});
test('summary never overstates: attested ≠ verified; no evidence = Not verified', () => {
  assert.equal(missionSummary(M('completed', { verification: { kind: 'user_attested' } })).evidence, 'Completed by your own statement (not verified)'); assert.equal(missionSummary(M('running')).evidence, 'Not verified'); assert.equal(missionSummary(M('completed', { verification: { kind: 'core_verified' } })).evidence, 'Verified by CORE evidence');
  assert.equal(missionSummary(M('needs_attention')).needsYou, true); assert.equal(missionSummary(M('waiting_for_external_service')).waiting, true);
});
test('storage banner reflects non-durable and same-host honestly', () => { assert.match(storageBanner({ durable: false, scope: 'process', note: 'NOT durable' }), /Not durable/); assert.match(storageBanner({ durable: true, scope: 'same-host', note: 'x' }), /same-host/); assert.match(storageBanner(null), /unknown/); });
test('client: sends same-origin credentials, surfaces server error + code, importLocal sends only id/title/outcome/step text', async () => {
  const seen = []; const f = async (u, i) => { seen.push({ u, i }); return u.includes('fail') ? new Response(JSON.stringify({ error: 'nope', code: 'x' }), { status: 409 }) : new Response(JSON.stringify({ ok: 1 }), { status: 200 }); };
  const api = missionApi(f); await api.importLocal([{ id: 'l1', title: 'T', outcome: 'O', secret: 'DROP', steps: [{ text: 'a', done: true, evidence: 'zz' }] }]); const body = JSON.parse(seen[0].i.body); assert.deepEqual(body.missions[0], { id: 'l1', title: 'T', outcome: 'O', steps: [{ text: 'a' }] }); assert.equal(seen[0].i.credentials, 'same-origin');
  await assert.rejects(missionApi(async () => new Response(JSON.stringify({ error: 'nope', code: 'x' }), { status: 409 })).act({ action: 'transition' }), e => e.code === 'x' && e.status === 409);
});
