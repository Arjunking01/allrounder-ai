import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import loginHandler from '../api/auth-login.js';
import statusHandler from '../api/auth-status.js';
import missionsHandler from '../api/missions.js';
import { setSession, getSessionInfo, deriveOwnerId, resolveOwnerId, requireOwnerSession } from '../api/_lib/auth.js';
import { Orchestrator, RunStore } from '../api/_lib/orchestrator.js';
import { DeviceBridgeStore, validateBridgeAction, verifyBridgeToken } from '../api/_lib/termux-bridge.js';
import { MemoryAdapter } from '../api/_lib/task-store.js';
import { runApi, bridgeApi } from '../src/lib/run-client.js';

function mockRes() {
  const headers = {};
  return {
    statusCode: 200,
    body: null,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; }
  };
}

// ---------- VERCEL HOBBY LIMIT GUARD ----------

test('Infra guard: top-level api/*.js serverless functions stay within Vercel Hobby limit (<= 12)', () => {
  const files = fs.readdirSync(path.resolve('api')).filter(f => f.endsWith('.js'));
  assert.ok(files.length <= 12, `Expected <= 12 serverless functions in api/, found ${files.length}: ${files.join(', ')}`);
});

// ---------- MILESTONE 1: Optional APP_USERNAME & Stable ownerId ----------

test('M1: optional APP_USERNAME enforces username + password and reports usernameRequired', async () => {
  const prev = { ...process.env };
  try {
    process.env.SESSION_SECRET = '0123456789abcdef0123456789abcdef';
    process.env.APP_PASSWORD = 'secret-pass-value';
    process.env.APP_USERNAME = 'owner_admin';
    process.env.LOGIN_FAILURE_DELAY_MS = '0';

    const stRes = mockRes();
    await statusHandler({ method: 'GET', headers: {} }, stRes);
    assert.equal(stRes.statusCode, 200);
    assert.equal(stRes.body.usernameRequired, true);

    const badUser = mockRes();
    await loginHandler({ method: 'POST', headers: { 'content-type': 'application/json' }, body: { username: 'wrong', password: 'secret-pass-value' } }, badUser);
    assert.equal(badUser.statusCode, 401);

    const okRes = mockRes();
    await loginHandler({ method: 'POST', headers: { 'content-type': 'application/json' }, body: { username: 'owner_admin', password: 'secret-pass-value' } }, okRes);
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.body.ok, true);
    assert.match(String(okRes.getHeader('set-cookie')), /^arai_session=/);
  } finally {
    process.env = prev;
  }
});

test('M1: stable ownerId stays identical across two logins while sessionId rotates', async () => {
  const prev = { ...process.env };
  try {
    process.env.SESSION_SECRET = '0123456789abcdef0123456789abcdef';
    process.env.ENABLE_STABLE_OWNER_ID = 'true';

    const r1 = mockRes(); setSession(r1);
    const r2 = mockRes(); setSession(r2);
    const c1 = String(r1.getHeader('set-cookie')).split(';')[0];
    const c2 = String(r2.getHeader('set-cookie')).split(';')[0];

    const i1 = getSessionInfo({ headers: { cookie: c1 } });
    const i2 = getSessionInfo({ headers: { cookie: c2 } });
    assert.notEqual(i1.sid, i2.sid, 'sessionId must rotate per login');
    assert.equal(i1.oid, i2.oid, 'ownerId in cookie must be stable');
    assert.equal(resolveOwnerId(i1), resolveOwnerId(i2));
    assert.equal(resolveOwnerId(i1), deriveOwnerId());

    delete process.env.ENABLE_STABLE_OWNER_ID;
    assert.equal(resolveOwnerId(i1), i1.sid);
    assert.notEqual(resolveOwnerId(i1), resolveOwnerId(i2));

    process.env.ENABLE_STABLE_OWNER_ID = 'true';
    const sess = await requireOwnerSession({ headers: { cookie: c1 } }, mockRes());
    assert.equal(sess.sid, i1.sid);
    assert.equal(sess.ownerId, deriveOwnerId());
  } finally {
    process.env = prev;
  }
});

// ---------- MILESTONE 2: Multi-Model Dual-Small-Worker Orchestration ----------

function makeDualOrchestrator(invoke) {
  const store = new RunStore(new MemoryAdapter());
  return new Orchestrator({
    store,
    invoke,
    files: async () => [{ path: 'src/app.js', size: 40 }],
    readFile: async () => Buffer.from('export const v = 1;\n'),
    skills: async () => ({ loaded: [], skipped: [], warnings: [], noMatch: true, policies: [] })
  });
}

test('M2: dual_small_worker runs 2 economical models in parallel and accepts on agreement without strong synthesizer', async () => {
  const rolesCalled = [];
  const orch = makeDualOrchestrator(async ({ role, tier }) => {
    rolesCalled.push(`${role}:${tier}`);
    if (role === 'planner') {
      return {
        provider: 'freellmapi', model: 'strong-planner',
        content: JSON.stringify({
          summary: 'Update app constant', architecture: 'Single file update', deliverables: ['src/app.js'],
          subtasks: [{ id: 't1', title: 'Bump v', objective: 'Update exported constant v to 2', tier: 'economical', scope: ['src/app.js'], contextPaths: ['src/app.js'], completionCriteria: ['exports v = 2'] }]
        })
      };
    }
    return {
      provider: 'freellmapi', model: role === 'worker_a' ? 'small-a' : 'small-b',
      content: JSON.stringify({ files: [{ path: 'src/app.js', content: 'export const v = 2;\n' }], notes: 'done' })
    };
  });

  const run = await orch.create('owner1', 'm1', { objective: 'Update v to 2 cleanly', scope: ['src/app.js'], mode: 'dual_small_worker' });
  await orch.plan('owner1', 'm1', run.id);
  const st = await orch.step('owner1', 'm1', run.id);

  assert.equal(st.run.mode, 'dual_small_worker');
  assert.equal(st.run.subtasks[0].state, 'produced');
  assert.deepEqual(rolesCalled, ['planner:strong', 'worker_a:economical', 'worker_b:economical']);
});

test('M2: dual_small_worker escalates to strong synthesizer when two small workers disagree', async () => {
  const rolesCalled = [];
  const orch = makeDualOrchestrator(async ({ role, tier }) => {
    rolesCalled.push(`${role}:${tier}`);
    if (role === 'planner') {
      return {
        provider: 'freellmapi', model: 'strong-planner',
        content: JSON.stringify({
          summary: 'Update app constant', architecture: 'Single file', deliverables: ['src/app.js'],
          subtasks: [{ id: 't1', title: 'Bump v', objective: 'Update exported constant v to 3', tier: 'economical', scope: ['src/app.js'], contextPaths: ['src/app.js'], completionCriteria: ['exports v = 3'] }]
        })
      };
    }
    if (role === 'worker_a') return { provider: 'freellmapi', model: 'small-a', content: JSON.stringify({ files: [{ path: 'src/app.js', content: 'export const v = 2;\n' }] }) };
    if (role === 'worker_b') return { provider: 'freellmapi', model: 'small-b', content: JSON.stringify({ files: [{ path: 'src/app.js', content: 'export const v = 3;\n' }] }) };
    if (role === 'synthesizer') return { provider: 'freellmapi', model: 'strong-synth', content: JSON.stringify({ files: [{ path: 'src/app.js', content: 'export const v = 3;\n' }], notes: 'picked B' }) };
    throw new Error('unexpected role');
  });

  const run = await orch.create('owner1', 'm2', { objective: 'Update v to 3 cleanly', scope: ['src/app.js'], mode: 'dual_small_worker' });
  await orch.plan('owner1', 'm2', run.id);
  const st = await orch.step('owner1', 'm2', run.id);

  assert.equal(st.run.subtasks[0].state, 'produced');
  assert.deepEqual(rolesCalled, ['planner:strong', 'worker_a:economical', 'worker_b:economical', 'synthesizer:strong']);
});

test('M2: dual_small_worker escalates to strong synthesizer when a worker fails deterministic checks', async () => {
  const rolesCalled = [];
  const orch = makeDualOrchestrator(async ({ role, tier }) => {
    rolesCalled.push(`${role}:${tier}`);
    if (role === 'planner') {
      return {
        provider: 'freellmapi', model: 'strong-planner',
        content: JSON.stringify({
          summary: 'Update app constant', architecture: 'Single file', deliverables: ['src/app.js'],
          subtasks: [{ id: 't1', title: 'Bump v', objective: 'Update exported constant v to 4', tier: 'economical', scope: ['src/app.js'], contextPaths: ['src/app.js'], completionCriteria: ['exports v = 4'] }]
        })
      };
    }
    if (role === 'worker_a') return { provider: 'freellmapi', model: 'small-a', content: JSON.stringify({ files: [{ path: 'src/app.js', content: 'export const v = 4;\n' }] }) };
    if (role === 'worker_b') return { provider: 'freellmapi', model: 'small-b', content: JSON.stringify({ files: [{ path: 'src/app.js', content: 'export const v = 3;\n' }] }) };
    if (role === 'synthesizer') return { provider: 'freellmapi', model: 'strong-synth', content: JSON.stringify({ files: [{ path: 'src/app.js', content: 'export const v = 4;\n' }], notes: 'corrected failed candidate' }) };
    throw new Error('unexpected role');
  });

  const run = await orch.create('owner1', 'm2-checks', { objective: 'Update v to 4 cleanly', scope: ['src/app.js'], mode: 'super_agent' });
  await orch.plan('owner1', 'm2-checks', run.id);
  const st = await orch.step('owner1', 'm2-checks', run.id);

  assert.equal(st.run.subtasks[0].state, 'produced');
  assert.deepEqual(rolesCalled, ['planner:strong', 'worker_a:economical', 'worker_b:economical', 'synthesizer:strong']);
});

test('M2: dual_small_worker handles provider outage honestly and run-client passes mode', async () => {
  const sent = [];
  const client = runApi({ act: payload => sent.push(payload) }, 'm1', 'ws1');
  client.create('plan1', 'Objective text here', 'Title', undefined, 'dual_small_worker');
  assert.equal(sent[0].mode, 'dual_small_worker');

  const orch = makeDualOrchestrator(async ({ role }) => {
    if (role === 'planner') {
      return {
        provider: 'freellmapi', model: 'strong-planner',
        content: JSON.stringify({
          summary: 'Update app', architecture: 'Single', deliverables: ['src/app.js'],
          subtasks: [{ id: 't1', title: 'Bump v', objective: 'Update exported constant v to 4', tier: 'economical', scope: ['src/app.js'], contextPaths: ['src/app.js'], completionCriteria: ['exports v = 4'] }]
        })
      };
    }
    throw Object.assign(new Error('Tunnel down'), { code: 'provider_unavailable' });
  });

  const run = await orch.create('owner1', 'm3', { objective: 'Update v to 4 cleanly', scope: ['src/app.js'], mode: 'dual_small_worker' });
  await orch.plan('owner1', 'm3', run.id);
  const st = await orch.step('owner1', 'm3', run.id);

  assert.equal(st.run.state, 'waiting_external_service');
  assert.equal(st.run.waiting.reason, 'provider_unavailable');
});

// ---------- MILESTONE 3: Scoped Termux Local Bridge via /api/missions ----------

test('M3: Termux bridge enforces strict allowlist, URL safety, secret refusal, and Level-3 approval', async () => {
  assert.throws(() => validateBridgeAction('termux.exec_shell', { cmd: 'rm -rf /' }), /not in the Termux bridge allowlist/);
  assert.throws(() => validateBridgeAction('termux.open_url', { url: 'javascript:alert(1)' }), /Only http:\/\/ and https:\/\//);
  assert.throws(() => validateBridgeAction('termux.clipboard_set', { text: 'OPENAI_API_KEY=sk-1234567890abcdef1234567890abcdef' }), /Secret-like content/);

  const bridge = new DeviceBridgeStore(new MemoryAdapter());
  await assert.rejects(() => bridge.enqueue('own1', { kind: 'model' }, { action: 'termux.run_approved_test', args: { preset: 'npm_test' }, confirm: true }), /Level 3/);
  await assert.rejects(() => bridge.enqueue('own1', { kind: 'user' }, { action: 'termux.run_approved_test', args: { preset: 'npm_test' }, confirm: false }), /Level 3/);

  const job = await bridge.enqueue('own1', { kind: 'user' }, { action: 'termux.open_url', args: { url: 'https://example.com' } });
  assert.equal(job.state, 'queued');
  assert.equal(job.nonce, undefined);

  const claimed = await bridge.claimNext('own1', 'android-tab-1');
  assert.equal(claimed.job.id, job.id);
  assert.equal(await bridge.claimNext('own1', 'android-tab-2'), null);

  await assert.rejects(() => bridge.complete('own1', job.id, { deviceId: 'android-tab-1', nonce: 'wrong', ok: true }), /nonce/);
  const done = await bridge.complete('own1', job.id, { deviceId: 'android-tab-1', nonce: claimed.nonce, ok: true, summary: 'Opened URL', exitCode: 0 });
  assert.equal(done.state, 'completed');
});

test('M3: /api/missions handles Termux bridge end-to-end and preserves data across logins when ENABLE_STABLE_OWNER_ID=true', async () => {
  const prev = { ...process.env };
  try {
    process.env.SESSION_SECRET = '0123456789abcdef0123456789abcdef';
    process.env.ENABLE_STABLE_OWNER_ID = 'true';
    delete process.env.TERMUX_BRIDGE_TOKEN;

    assert.equal(verifyBridgeToken('abc').code, 'bridge_not_configured');
    const unconf = mockRes();
    await missionsHandler({ method: 'POST', headers: { 'x-bridge-token': 'abc', 'content-type': 'application/json' }, body: { op: 'claim', deviceId: 'tab-1' } }, unconf);
    assert.equal(unconf.statusCode, 503);

    process.env.TERMUX_BRIDGE_TOKEN = 'termux-secret-token-1234567890';
    const rSess1 = mockRes(); setSession(rSess1);
    const cookie1 = String(rSess1.getHeader('set-cookie')).split(';')[0];

    // Owner login #1 enqueues bridge job
    const enq = mockRes();
    await missionsHandler({ method: 'POST', headers: { cookie: cookie1, 'content-type': 'application/json' }, body: { action: 'bridge_enqueue', bridgeAction: 'termux.notify', args: { title: 'ALLROUNDER', content: 'Task ready' } } }, enq);
    assert.equal(enq.statusCode, 201);
    assert.equal(enq.body.job.state, 'queued');

    // Termux runner polls & completes via x-bridge-token on /api/missions
    const claim = mockRes();
    await missionsHandler({ method: 'POST', headers: { 'x-bridge-token': process.env.TERMUX_BRIDGE_TOKEN, 'content-type': 'application/json' }, body: { op: 'claim', deviceId: 'tab-1' } }, claim);
    assert.equal(claim.statusCode, 200);
    assert.equal(claim.body.claimed.job.id, enq.body.job.id);

    const comp = mockRes();
    await missionsHandler({ method: 'POST', headers: { 'x-bridge-token': process.env.TERMUX_BRIDGE_TOKEN, 'content-type': 'application/json' }, body: { op: 'complete', jobId: enq.body.job.id, deviceId: 'tab-1', nonce: claim.body.claimed.nonce, ok: true, summary: 'Shown', exitCode: 0 } }, comp);
    assert.equal(comp.statusCode, 200);
    assert.equal(comp.body.job.state, 'completed');

    // Owner login #2 (new sid, same stable ownerId) sees the completed job!
    const rSess2 = mockRes(); setSession(rSess2);
    const cookie2 = String(rSess2.getHeader('set-cookie')).split(';')[0];
    const listRes = mockRes();
    await missionsHandler({ method: 'POST', headers: { cookie: cookie2, 'content-type': 'application/json' }, body: { action: 'bridge_list' } }, listRes);
    assert.equal(listRes.statusCode, 200);
    assert.ok(listRes.body.jobs.some(j => j.id === enq.body.job.id && j.state === 'completed'));

    // Client helper check
    const sent = [];
    const ba = bridgeApi({ act: p => sent.push(p) });
    ba.enqueue('termux.open_url', { url: 'https://example.com' });
    assert.equal(sent[0].action, 'bridge_enqueue');
  } finally {
    process.env = prev;
  }
});

test('Phase 4.2s: CORE orchestrator injects user-approved project memory into planner and dual small workers', async () => {
  const seenSystems = [];
  const store = new RunStore(new MemoryAdapter());
  const orch = new Orchestrator({
    store,
    invoke: async ({ role, system }) => {
      seenSystems.push({ role, system });
      if (role === 'planner') {
        return {
          provider: 'freellmapi', model: 'strong-planner',
          content: JSON.stringify({
            summary: 'Use dark theme', architecture: 'Single file', deliverables: ['src/app.js'],
            subtasks: [{ id: 't1', title: 'Apply preference', objective: 'Update app theme constant', tier: 'economical', scope: ['src/app.js'], contextPaths: ['src/app.js'], completionCriteria: ['sets dark theme'] }]
          })
        };
      }
      return { provider: 'freellmapi', model: role, content: JSON.stringify({ files: [{ path: 'src/app.js', content: 'export const theme = "dark";\n' }] }) };
    },
    files: async () => [{ path: 'src/app.js', size: 40 }],
    readFile: async () => Buffer.from('export const theme = "light";\n'),
    skills: async () => ({ loaded: [], skipped: [], warnings: [], noMatch: true, policies: [] }),
    memory: async () => [{ id: 'theme-pref', project: 'allrounder', topic: 'UI theme', value: 'Always default to dark theme', kind: 'preference' }]
  });

  const run = await orch.create('owner1', 'm_mem', { objective: 'Update UI theme preference in app', scope: ['src/app.js'], mode: 'dual_small_worker' });
  await orch.plan('owner1', 'm_mem', run.id);
  await orch.step('owner1', 'm_mem', run.id);

  assert.equal(seenSystems.length, 3);
  for (const s of seenSystems) {
    assert.match(s.system, /<user_approved_memory project="allrounder">/);
    assert.match(s.system, /Always default to dark theme/);
  }
});

test('Phase 4.2s: DeviceBridgePanel UI is mounted in BackendMissions and uses bridgeApi', () => {
  const panel = fs.readFileSync(path.resolve('src/DeviceBridgePanel.jsx'), 'utf8');
  const bm = fs.readFileSync(path.resolve('src/BackendMissions.jsx'), 'utf8');
  assert.match(panel, /bridgeApi/);
  assert.match(panel, /termux\.run_approved_test/);
  assert.match(bm, /<DeviceBridgePanel api=\{api\}\/>/);
});

test('Phase 4.2t: MemoryService retrieve supports prefix matching and recency tie-breaking', async () => {
  const { MemoryService } = await import('../src/lib/knowledge.js');
  let t = 1000;
  const mem = new MemoryService(new MemoryAdapter(), { now: () => (t += 100) });
  await mem.save({ project: 'allrounder', topic: 'Deployment target', value: 'Deploy only on Vercel Hobby free tier', kind: 'decision' });
  await mem.save({ project: 'allrounder', topic: 'Older note', value: 'Legacy deploy hint', kind: 'fact' });
  await mem.save({ project: 'allrounder', topic: 'Newer note', value: 'Fresh deploy hint', kind: 'fact' });

  // Prefix match: "deploy" matches "Deployment" (topic +1) and "deploy" (value +1)
  const hits = await mem.retrieve('allrounder', 'deploying', 5);
  assert.ok(hits.length >= 2);
  assert.equal(hits[0].topic, 'Deployment target');

  // Recency tie-breaker when score is equal
  const tied = await mem.retrieve('allrounder', 'hint', 5);
  assert.equal(tied[0].topic, 'Newer note');
  assert.equal(tied[1].topic, 'Older note');
});

test('Phase 4.2t: KnowledgePanel UI is mounted in BackendMissions and connects to /api/knowledge', () => {
  const kp = fs.readFileSync(path.resolve('src/KnowledgePanel.jsx'), 'utf8');
  const bm = fs.readFileSync(path.resolve('src/BackendMissions.jsx'), 'utf8');
  assert.match(kp, /\/api\/knowledge/);
  assert.match(bm, /<KnowledgePanel\/>/);
});

test('Phase 4.2u: dark-mode CSS styles Server Missions, Termux Bridge, Project Memory controls and inline .run-ack checkbox', () => {
  const css = fs.readFileSync(path.resolve('src/style.css'), 'utf8');
  assert.match(css, /\.storage-panel/);
  assert.match(css, /\.ws-form label\.run-ack/);
  assert.match(css, /\.backend-missions button:disabled/);
});
