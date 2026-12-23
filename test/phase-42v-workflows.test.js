import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MemoryAdapter } from '../api/_lib/task-store.js';
import { PolicyStore } from '../api/_lib/policy.js';
import { DeviceBridgeStore, validateBridgeAction } from '../api/_lib/termux-bridge.js';
import { LeadPipelineStore, buildAssistedHandoff } from '../api/_lib/lead-pipeline.js';
import { runtimeAction, makeRunInvoke } from '../api/_lib/run-runtime.js';
import {
  checkMikaHealth, exportMikaTaskLog, submitMikaTask, waitMikaTask
} from '../companion/termux-bridge/mika-task.mjs';

test('4.2v M1: makeRunInvoke avoids first economical model when peerIndex=1 so 2 small workers use distinct models', async () => {
  const seen = [];
  const env = {
    FREELLMAPI_BASE_URL: 'https://example.trycloudflare.com/v1',
    FREELLMAPI_API_KEY: 'key-123',
    FREELLMAPI_MODELS: 'strong-1,small-a,small-b',
    ALLROUNDER_STRONG_MODELS: 'strong-1'
  };
  const invoke = makeRunInvoke({
    registry: new MemoryAdapter(),
    env,
    discover: async () => ({ verified: true, models: ['strong-1', 'small-a', 'small-b'] }),
    inference: async args => {
      seen.push({ avoid: args.avoid, tier: args.tier });
      return { status: 200, body: { content: '{}', provider: 'FreeLLMAPI', providerId: 'freellmapi', model: args.avoid.length ? 'small-b' : 'small-a' } };
    }
  });
  await invoke({ role: 'worker_a', tier: 'economical', peerIndex: 0, system: 's', prompt: 'p', maxTokens: 100 });
  await invoke({ role: 'worker_b', tier: 'economical', peerIndex: 1, system: 's', prompt: 'p', maxTokens: 100 });

  assert.equal(seen[0].avoid.length, 0);
  assert.equal(seen[1].avoid.length, 1);
  assert.match(seen[1].avoid[0], /small-a$/);
});

test('4.2v M2: termux.toast validates bounds/secrets and bridge_ai_handoff queues clipboard + open_url atomically', async () => {
  assert.throws(() => validateBridgeAction('termux.toast', { text: '' }), /1–200/);
  assert.throws(() => validateBridgeAction('termux.toast', { text: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc' }), /Secret-like/);
  assert.equal(validateBridgeAction('termux.toast', { text: 'Build ready' }).cleanArgs.text, 'Build ready');

  const adapter = new MemoryAdapter();
  const out = await runtimeAction({ sid: 'owner_v', ms: null, adapter }, {
    action: 'bridge_ai_handoff',
    provider: 'grok',
    prompt: 'Find 5 local businesses needing a website in Vijayawada.'
  });
  assert.equal(out.status, 201);
  assert.equal(out.body.provider, 'grok');
  assert.equal(out.body.url, 'https://grok.com/');
  assert.equal(out.body.jobs.length, 2);
  assert.equal(out.body.jobs[0].action, 'termux.clipboard_set');
  assert.equal(out.body.jobs[1].action, 'termux.open_url');
  assert.equal(out.body.jobs[1].args.url, 'https://grok.com/');
});

test('Termux Mika handoff validates tasks, requires Level-3 user approval, and invokes the official CLI without a shell', async () => {
  assert.throws(() => validateBridgeAction('termux.mika_task', { goal: '  ' }), /1–2000/);
  assert.throws(() => validateBridgeAction('termux.mika_task', { goal: 'Bearer eyJhbGciOiJIUzI1NiJ9.abc' }), /Secret-like/);
  assert.deepEqual(validateBridgeAction('termux.mika_task', { goal: '  Summarize this page  ' }).cleanArgs, {
    goal: 'Summarize this page', wait: false, timeoutSec: 45
  });
  assert.deepEqual(validateBridgeAction('termux.mika_task', {
    goal: 'Summarize this page', wait: true, timeoutSec: 90
  }).cleanArgs, { goal: 'Summarize this page', wait: true, timeoutSec: 90 });
  assert.throws(() => validateBridgeAction('termux.mika_task', { goal: 'Task', wait: 'yes' }), /boolean/);
  assert.throws(() => validateBridgeAction('termux.mika_task', { goal: 'Task', timeoutSec: 9 }), /10–90/);
  assert.throws(() => validateBridgeAction('termux.mika_export', { taskId: '../../etc/passwd' }), /valid Mika task ID/);
  assert.equal(validateBridgeAction('termux.mika_doctor', {}).spec.level, 1);
  assert.equal(validateBridgeAction('termux.mika_export', { taskId: 'task_123-abc' }).spec.level, 1);

  const bridge = new DeviceBridgeStore(new MemoryAdapter());
  await assert.rejects(() => bridge.enqueue('owner_mika', { kind: 'model' }, {
    action: 'termux.mika_task', args: { goal: 'Read this page' }, confirm: true
  }), /Level 3/);
  await assert.rejects(() => bridge.enqueue('owner_mika', { kind: 'user' }, {
    action: 'termux.mika_task', args: { goal: 'Read this page' }, confirm: false
  }), /Level 3/);
  const job = await bridge.enqueue('owner_mika', { kind: 'user' }, {
    action: 'termux.mika_task', args: { goal: 'Read this page' }, confirm: true
  });
  assert.equal(job.state, 'queued');
  await assert.rejects(() => bridge.enqueue('owner_mika', { kind: 'user' }, {
    action: 'termux.mika_task', args: { goal: 'Use sk-12345678901234567890' }, confirm: true
  }), /Secret-like/);
  assert.equal((await bridge.enqueue('owner_mika', { kind: 'user' }, {
    action: 'termux.mika_doctor', args: {}
  })).level, 1);

  let invocation;
  const receipt = await submitMikaTask('Read this page', {
    env: { MIKA_URL: 'http://192.168.1.23:8765', MIKA_TOKEN_FILE: '/private/mika-token' },
    runFile: async (...args) => {
      invocation = args;
      return { stdout: JSON.stringify({ task_id: 'task-123', status: 'queued' }) };
    }
  });
  assert.equal(invocation[0], 'mika');
  assert.deepEqual(invocation[1], [
    '--url', 'http://192.168.1.23:8765', '--token-file', '/private/mika-token',
    'task', 'run', '--goal', 'Read this page', '--json'
  ]);
  assert.equal(invocation[2].timeout, 30_000);
  assert.deepEqual(receipt, { taskId: 'task-123', status: 'queued', output: '' });
  await assert.rejects(() => submitMikaTask('Read this page', { env: {}, runFile: async () => ({ stdout: '{}' }) }), /configuration is incomplete/);
  await assert.rejects(() => submitMikaTask('Use sk-12345678901234567890', {
    env: { MIKA_URL: 'http://192.168.1.23:8765', MIKA_TOKEN_FILE: '/private/mika-token' },
    runFile: async () => { throw new Error('must reject before invoking CLI'); }
  }), /Secret-like/);

  const pyReceipt = await submitMikaTask('Read this page', {
    env: { MIKA_URL: 'https://mika.example', MIKA_TOKEN_FILE: '/private/mika-token', MIKA_CLI_PATH: '/opt/mika/mika_cli.py' },
    runFile: async (command, args) => {
      assert.equal(command, 'python3');
      assert.equal(args[0], '/opt/mika/mika_cli.py');
      return { stdout: JSON.stringify({ task_id: 'task-456', status: 'queued' }) };
    }
  });
  assert.equal(pyReceipt.taskId, 'task-456');

  const waitedInvocations = [];
  const waitedReceipt = await submitMikaTask('Read this page', {
    env: { MIKA_URL: 'http://192.168.1.23:8765', MIKA_TOKEN_FILE: '/private/mika-token' },
    waitForResult: true,
    timeoutSec: 60,
    runFile: async (command, args, options) => {
      waitedInvocations.push({ command, args, options });
      return { stdout: waitedInvocations.length === 1
        ? JSON.stringify({ task_id: 'task-789', status: 'queued' })
        : waitedInvocations.length === 2
          ? JSON.stringify({ task_id: 'task-789', status: 'running' })
          : JSON.stringify({ task_id: 'task-789', status: 'done', output: 'Finished safely' }) };
    }
  });
  assert.equal(waitedInvocations[1].args[5], 'wait');
  assert.ok(Number(waitedInvocations[1].args[8]) <= 50);
  assert.ok(Number(waitedInvocations[2].args[8]) <= 50);
  assert.deepEqual(waitedReceipt, { taskId: 'task-789', status: 'done', output: 'Finished safely' });

  let doctorOptions;
  const health = await checkMikaHealth({
    env: { MIKA_URL: 'http://192.168.1.23:8765', MIKA_TOKEN_FILE: '/private/mika-token' },
    runFile: async (command, args, options) => {
      doctorOptions = { command, args, options };
      return { stdout: JSON.stringify({ connection: 'ok', diagnostic: 'sk-12345678901234567890' }) };
    }
  });
  assert.deepEqual(health, { ok: true, reachable: true, summary: 'Mika is reachable.' });
  assert.equal(doctorOptions.args.at(-2), 'doctor');
  assert.equal(doctorOptions.args.at(-1), '--json');
  assert.equal(doctorOptions.options.timeout, 15_000);
  assert.deepEqual(await checkMikaHealth({
    env: {},
    runFile: async () => { throw new Error('test failure'); }
  }), { ok: false, reachable: false, summary: 'Mika health check failed.' });

  const waitArgs = [];
  const waited = await waitMikaTask('task_123-abc', {
    env: { MIKA_URL: 'http://192.168.1.23:8765', MIKA_TOKEN_FILE: '/private/mika-token' },
    timeoutSec: 90,
    runFile: async (command, args) => {
      waitArgs.push({ command, args });
      return { stdout: JSON.stringify({
        task_id: 'task_123-abc', status: 'done', output: 'Result sk-12345678901234567890'
      }) };
    }
  });
  assert.equal(waitArgs[0].args[5], 'wait');
  assert.equal(waitArgs[0].args[8], '50');
  assert.deepEqual(waited, { taskId: 'task_123-abc', status: 'done', output: 'Result [REDACTED]' });
  await assert.rejects(() => waitMikaTask('../invalid', { runFile: async () => { throw new Error('must not run'); } }), /task ID is invalid/);
  await assert.rejects(() => waitMikaTask('task-1', { timeoutSec: 91, runFile: async () => ({ stdout: '{}' }) }), /10–90/);

  let exportArgs;
  const exported = await exportMikaTaskLog('task-123', {
    env: { MIKA_URL: 'http://192.168.1.23:8765', MIKA_TOKEN_FILE: '/private/mika-token' },
    runFile: async (command, args) => {
      exportArgs = args;
      return { stdout: JSON.stringify({
        task_id: 'task-123', conversation_id: 'conv-456', run_id: 'run-789',
        partial: false, includesScreenshots: false,
        events: [
          { type: 'tool_call', at: '2026-12-20T12:00:00Z', summary: 'Completed safely' },
          { type: 'model', message: 'Bearer abcdefghijklmnopqrstuvwxyz' },
          { type: 'long', summary: '🙂'.repeat(300) }
        ]
      }) };
    }
  });
  assert.deepEqual(exportArgs.slice(-3), ['export', 'task-123', '--json']);
  assert.deepEqual(exported, {
    task_id: 'task-123', conversation_id: 'conv-456', run_id: 'run-789', partial: false,
    events: [
      { type: 'tool_call', at: '2026-12-20T12:00:00Z', summary: 'Completed safely' },
      { type: 'model', at: null, summary: '[REDACTED]' },
      { type: 'long', at: null, summary: `${'🙂'.repeat(239)}…` }
    ]
  });
  await assert.rejects(() => exportMikaTaskLog('bad/id', { runFile: async () => ({ stdout: '{}' }) }), /task ID is invalid/);

  const runner = fs.readFileSync(path.resolve('companion/termux-bridge/bridge.mjs'), 'utf8');
  assert.match(runner, /submitMikaTask\(args\.goal/);
  assert.match(runner, /checkMikaHealth/);
  assert.match(runner, /exportMikaTaskLog/);
  assert.match(runner, /termux\.mika_task/);
});

test('Android background tasks are secret-safe, Level-3 gated, and isolated from Termux claims', async () => {
  const task = { packageName: 'com.example.notes', goal: 'Summarize the visible note' };
  assert.equal(validateBridgeAction('android.bg_task', task).spec.level, 3);
  assert.throws(() => validateBridgeAction('android.bg_task', { ...task, packageName: 'com.phonepe.app' }), /blocked/);
  assert.throws(() => validateBridgeAction('android.bg_task', { ...task, goal: 'Use Bearer abcdefghijklmnopqrstuvwxyz' }), /Secret-like/);
  const bridge = new DeviceBridgeStore(new MemoryAdapter());
  await assert.rejects(() => bridge.enqueue('owner_android', { kind: 'model' }, {
    action: 'android.bg_task', args: task, confirm: true
  }), /Level 3/);
  await assert.rejects(() => bridge.enqueue('owner_android', { kind: 'user' }, {
    action: 'android.bg_task', args: task, confirm: false
  }), /Level 3/);
  const queued = await bridge.enqueue('owner_android', { kind: 'user' }, {
    action: 'android.bg_task', args: task, confirm: true
  });
  assert.equal(queued.level, 3);
  assert.equal(await bridge.claimNext('owner_android', 'termux-device'), null);
  const android = await bridge.claimNext('owner_android', 'android-device', ['android.bg_task']);
  assert.equal(android.job.id, queued.id);
  await assert.rejects(() => bridge.claimNext('owner_android', 'android-device', ['arbitrary.command']), /allowlisted/);
  assert.ok(fs.readdirSync(path.resolve('api')).filter(name => name.endsWith('.js')).length <= 12);
});

test('4.2v M3: LeadPipelineStore deduplicates leads, enforces Level-2 WhatsApp grant, queues wa.me handoff, and gates replies at Level-3', async () => {
  const adapter = new MemoryAdapter();
  const policy = new PolicyStore(adapter);
  const bridge = new DeviceBridgeStore(adapter);
  const leads = new LeadPipelineStore(adapter);

  const ing = await leads.ingest('own_lead', [
    { businessName: 'Sri Sai Dental', channel: 'whatsapp', contact: '+91 98765 43210', city: 'Vijayawada', score: 90 },
    { businessName: 'Sri Sai Dental Dup', channel: 'whatsapp', contact: '+919876543210', city: 'Vijayawada', score: 70 }
  ], { source: 'grok_daily' });
  assert.equal(ing.added.length, 1);
  assert.equal(ing.skipped.length, 1);
  const leadId = ing.added[0].id;

  // Without grant -> denied
  const denied = await leads.prepareFirstContact('own_lead', leadId, {
    policyStore: policy, bridgeStore: bridge, grantId: 'missing',
    recipientCategory: 'local clinics', vars: { business_name: 'Sri Sai Dental' },
    message: 'Hello Sri Sai Dental, we build clean mobile websites for local clinics.'
  });
  assert.equal(denied.allowed, false);

  // Create Level-2 WhatsApp grant (explicit user confirm)
  const grant = await policy.createGrant('own_lead', { kind: 'user' }, {
    template: 'Hello {{business_name}}, we build clean mobile websites for local clinics.',
    recipientCategory: 'local clinics',
    channel: 'whatsapp',
    maxPerDay: 5,
    ttlHours: 24,
    confirm: true
  });

  const prep = await leads.prepareFirstContact('own_lead', leadId, {
    policyStore: policy, bridgeStore: bridge, grantId: grant.id,
    recipientCategory: 'local clinics', vars: { business_name: 'Sri Sai Dental' },
    message: 'Hello Sri Sai Dental, we build clean mobile websites for local clinics.'
  });
  assert.equal(prep.allowed, true);
  assert.equal(prep.sent, false);
  assert.equal(prep.lead.status, 'handoff_queued');
  assert.match(prep.handoff.url, /^https:\/\/wa\.me\/919876543210\?text=/);
  assert.equal(prep.bridgeJobs.length, 2);

  // Confirm sent requires explicit user confirmation
  await assert.rejects(() => leads.confirmSent('own_lead', leadId, { kind: 'model' }, { confirm: true }), /Only the signed-in user/);
  const confirmed = await leads.confirmSent('own_lead', leadId, { kind: 'user' }, { confirm: true });
  assert.equal(confirmed.status, 'sent_confirmed');

  // Client replies strictly require Level-3 user approval
  await assert.rejects(() => leads.approveReply('own_lead', leadId, { kind: 'model' }, { replyText: 'Thanks!', confirm: true }), /Level 3/);
  await assert.rejects(() => leads.approveReply('own_lead', leadId, { kind: 'user' }, { replyText: 'Thanks!', confirm: false }), /Level 3/);
  const rep = await leads.approveReply('own_lead', leadId, { kind: 'user' }, { replyText: 'Thanks! Here is our portfolio summary.', confirm: true, bridgeStore: bridge });
  assert.equal(rep.lead.status, 'reply_approved');
  assert.equal(rep.bridgeJobs.length, 2);

  // Assisted handoff for Instagram DM
  const ig = buildAssistedHandoff({ channel: 'instagram_dm', contact: '@aura_studio' }, 'Hi there');
  assert.equal(ig.url, 'https://www.instagram.com/aura_studio/');
});

test('4.2v UI & Infra: LeadsPanel mounted in BackendMissions and api/*.js strictly <= 12', () => {
  const apiFiles = fs.readdirSync(path.resolve('api')).filter(f => f.endsWith('.js'));
  assert.ok(apiFiles.length <= 12, `Found ${apiFiles.length} serverless functions`);
  assert.equal(apiFiles.length, 12);
  const bm = fs.readFileSync(path.resolve('src/BackendMissions.jsx'), 'utf8');
  assert.match(bm, /<LeadsPanel api=\{api\}\/>/);
});

test('4.2w UI wiring: RunPanel exposes Level-3 deploy approval and LeadsPanel exposes grant_create, prepare_contact, and approve_reply', () => {
  const rp = fs.readFileSync(path.resolve('src/RunPanel.jsx'), 'utf8');
  const rc = fs.readFileSync(path.resolve('src/lib/run-client.js'), 'utf8');
  const lp = fs.readFileSync(path.resolve('src/LeadsPanel.jsx'), 'utf8');
  assert.match(rc, /run_request_deploy/);
  assert.match(rp, /Approve final Vercel deploy/);
  assert.match(lp, /grant_create/);
  assert.match(lp, /leads_prepare_contact/);
  assert.match(lp, /leads_approve_reply/);
});

test('4.2x: DeviceBridgePanel exposes live FreeLLMAPI config_diagnose check and start-all-services.sh exists', () => {
  const dp = fs.readFileSync(path.resolve('src/DeviceBridgePanel.jsx'), 'utf8');
  assert.match(dp, /config_diagnose/);
  assert.match(dp, /Check FreeLLMAPI gateway/);
  assert.match(dp, /termux\.mika_task/);
  assert.match(dp, /Check Mika Status/);
  assert.match(dp, /Wait for final result/);
  assert.match(dp, /View redacted Mika log/);
  assert.match(dp, /Background task log/);
  assert.match(dp, /Background App Task \(Level 3\)/);
  assert.match(dp, /Cross-AI Tablet Handoff/);
  const css = fs.readFileSync(path.resolve('src/style.css'), 'utf8');
  assert.match(css, /\.app\{color-scheme:dark\}\.app\.light\{color-scheme:light\}/);
  const sh = fs.readFileSync(path.resolve('companion/termux-bridge/start-all-services.sh'), 'utf8');
  assert.match(sh, /termux-wake-lock/);
  assert.match(sh, /cloudflared tunnel/);
  assert.match(sh, /bridge\.mjs/);
});

test('4.2y: /api/missions x-bridge-token supports op=ingest_leads for hourly Termux automation', async () => {
  const { default: missionsHandler } = await import('../api/missions.js');
  const prev = { ...process.env };
  try {
    process.env.SESSION_SECRET = '0123456789abcdef0123456789abcdef';
    process.env.ENABLE_STABLE_OWNER_ID = 'true';
    process.env.TERMUX_BRIDGE_TOKEN = 'termux-hourly-secret-token-987654321';
    const res = { statusCode: 200, body: null, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await missionsHandler({
      method: 'POST',
      headers: { 'x-bridge-token': process.env.TERMUX_BRIDGE_TOKEN, 'content-type': 'application/json' },
      body: { op: 'ingest_leads', source: 'termux_hourly', leads: [{ businessName: 'Hourly Cafe', channel: 'whatsapp', contact: '+919111222333', city: 'Nuzvid', score: 85 }] }
    }, res);
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.added.length, 1);
  } finally {
    process.env = prev;
  }
});

test('4.2y: SkillsPanel is mounted in BackendMissions and hourly-leads.mjs exists with api/*.js <= 12', () => {
  const apiFiles = fs.readdirSync(path.resolve('api')).filter(f => f.endsWith('.js'));
  assert.ok(apiFiles.length <= 12);
  const bm = fs.readFileSync(path.resolve('src/BackendMissions.jsx'), 'utf8');
  assert.match(bm, /<SkillsPanel api=\{api\}\/>/);
  const hl = fs.readFileSync(path.resolve('companion/termux-bridge/hourly-leads.mjs'), 'utf8');
  assert.match(hl, /ingest_leads/);
});
