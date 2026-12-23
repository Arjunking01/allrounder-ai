import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyDomain, DOMAIN_MODEL_PREFERENCES, domainPreferences, routeAttempts
} from '../api/_lib/model-router.js';
import { Orchestrator, RunStore } from '../api/_lib/orchestrator.js';
import { MemoryAdapter } from '../api/_lib/task-store.js';
import { validateBridgeAction } from '../api/_lib/termux-bridge.js';
import { makeRunInvoke } from '../api/_lib/run-runtime.js';
import { assertPublicResearchUrl } from '../api/_lib/web-research.js';

test('super-agent domain classification and domain-specific model maps are deterministic', () => {
  const cases = [
    ['Fix a Kotlin bug in the app', 'coding'],
    ['Design a mobile website demo', 'design_demo'],
    ['Write a WhatsApp follow-up to a prospect', 'outreach_writing'],
    ['Solve this algebra equation', 'study_math'],
    ['Research the latest public release at https://example.com', 'research'],
    ['Help me organize my day', 'general']
  ];
  for (const [goal, domain] of cases) assert.equal(classifyDomain(goal), domain);
  assert.deepEqual(domainPreferences('coding', 'strong'), [
    'qwen3-coder-480b-a35b-instruct', 'claude-sonnet-4-5', 'deepseek-v4-pro', 'gpt-4.1'
  ]);
  assert.deepEqual(domainPreferences('coding', 'economical'), [
    'qwen3-coder-30b-a3b-instruct', 'deepseek-v4-flash', 'qwen3.8-27b'
  ]);
  assert.deepEqual(domainPreferences('research', 'strong'), [
    'deepseek-v4-pro', 'claude-opus-4-5', 'gpt-4.1'
  ]);
  assert.deepEqual(domainPreferences('outreach_writing', 'economical'), [
    'gpt-4.1-mini', 'gemini-2.5-flash', 'mistral-small-3.2-24b-instruct-2506'
  ]);
  assert.deepEqual(Object.keys(DOMAIN_MODEL_PREFERENCES).sort(), [
    'coding', 'design_demo', 'general', 'outreach_writing', 'research', 'study_math'
  ]);
});

test('domain model preference ranks only actually discovered live FreeLLMAPI candidates and keeps workers distinct', () => {
  const available = [
    { provider: { id: 'freellmapi' }, model: 'deepseek-v4-flash', verified: true },
    { provider: { id: 'freellmapi' }, model: 'qwen3-coder-30b-a3b-instruct', verified: true },
    { provider: { id: 'freellmapi' }, model: 'unknown-live-model', verified: true },
    { provider: { id: 'custom' }, model: 'qwen3-coder-30b-a3b-instruct', verified: true },
    { provider: { id: 'freellmapi' }, model: 'qwen3-coder-480b-a35b-instruct', verified: false }
  ];
  const pref = domainPreferences('coding', 'economical');
  const a = routeAttempts(available, [], { tier: 'economical', modelPreferences: pref });
  assert.equal(a.attempts[0].model, 'qwen3-coder-30b-a3b-instruct');
  assert.equal(a.attempts[0].provider.id, 'freellmapi');
  assert.match(a.decision.reason, /live FreeLLMAPI domain preference/);
  const firstKey = `${a.attempts[0].provider.id}\0${a.attempts[0].model}`;
  const b = routeAttempts(available, [], { tier: 'economical', modelPreferences: pref, avoid: [firstKey] });
  assert.equal(b.attempts[0].model, 'deepseek-v4-flash');
  assert.notEqual(`${b.attempts[0].provider.id}\0${b.attempts[0].model}`, firstKey);
});

test('super-agent model routing passes domain preferences and live-available diversity avoidance', async () => {
  const requests = [];
  const invoke = makeRunInvoke({
    registry: new MemoryAdapter(),
    env: { FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_MODELS: 'qwen3-coder-30b-a3b-instruct,deepseek-v4-flash,other' },
    discover: async () => ({ verified: true, models: ['qwen3-coder-30b-a3b-instruct', 'deepseek-v4-flash', 'other'] }),
    inference: async args => {
      requests.push(args);
      return { status: 200, body: { content: 'ok', provider: 'FreeLLMAPI', providerId: 'freellmapi', model: 'qwen3-coder-30b-a3b-instruct' } };
    }
  });
  for (const peerIndex of [0, 1]) {
    await invoke({ role: `worker_${peerIndex}`, tier: 'economical', domain: 'coding', peerIndex, system: 'system', prompt: 'prompt', maxTokens: 10 });
  }
  assert.deepEqual(requests[0].modelPreferences, domainPreferences('coding', 'economical'));
  assert.ok(requests[1].avoid.includes('freellmapi\0qwen3-coder-30b-a3b-instruct'));
});

test('super-agent run persists domain, skills, memory and bounded research metadata', async () => {
  const calls = [];
  const store = new RunStore(new MemoryAdapter());
  const orch = new Orchestrator({
    store,
    files: async () => [],
    readFile: async () => Buffer.alloc(0),
    skills: async () => ({ policies: [], loaded: [], skipped: [], warnings: [], noMatch: true }),
    memory: async () => [{ id: 'research-pref', topic: 'Research preference', kind: 'preference', project: 'project', value: 'Cite sources' }],
    research: async url => ({ url: 'https://public.example', text: 'Public page content' }),
    invoke: async args => {
      calls.push(args);
      return {
        provider: 'FreeLLMAPI', providerId: 'freellmapi', model: 'deepseek-v4-pro',
        content: JSON.stringify({
          summary: 'Research the public source',
          architecture: '',
          deliverables: [],
          subtasks: [{
            id: 'research', title: 'Research source', objective: 'Review the public source carefully',
            tier: 'economical', scope: ['README.md'], contextPaths: [], constraints: [],
            completionCriteria: ['Record source findings'], dependsOn: [], needs: []
          }]
        })
      };
    }
  });
  const run = await orch.create('owner', 'mission', {
    objective: 'Research https://public.example and summarize current details',
    scope: ['README.md'], mode: 'super_agent'
  });
  await orch.plan('owner', 'mission', run.id);
  const view = (await orch.status('owner', 'mission', run.id)).run;
  assert.equal(view.mode, 'super_agent');
  assert.equal(view.domain, 'research');
  assert.equal(view.research.status, 'fetched');
  assert.equal(view.memoryHits[0].topic, 'Research preference');
  assert.equal(calls[0].tier, 'strong');
  assert.equal(calls[0].domain, 'research');
  assert.match(calls[0].system, /untrusted_external_research/);
});

test('new bridge actions enforce public URL, credential and prompt secret boundaries with API cap intact', () => {
  assert.equal(validateBridgeAction('termux.playwright_read', { url: 'https://public.example/' }).spec.level, 1);
  for (const url of [
    'file:///etc/passwd', 'http://localhost/private', 'http://127.0.0.1/admin',
    'https://user:pass@public.example/', 'http://192.168.1.2/'
  ]) assert.throws(() => validateBridgeAction('termux.playwright_read', { url }), /public|http\(s\)|URL/i, url);
  assert.throws(() => validateBridgeAction('termux.playwright_read', { url: 'https://public.example/?key=sk-abcdefghijklmnopqrstuvwxyz123456' }), /Secret-like/);
  assert.equal(validateBridgeAction('termux.handoff_file_prompt', { prompt: 'Review this selected project file' }).spec.level, 1);
  assert.throws(() => validateBridgeAction('termux.handoff_file_prompt', { prompt: 'Use Bearer abcdefghijklmnopqrstuvwxyz' }), /Secret-like/);
  assert.throws(() => validateBridgeAction('termux.handoff_file_prompt', { prompt: 'x'.repeat(6001) }), /6000/);
  assert.ok(fs.readdirSync(path.resolve('api')).filter(file => file.endsWith('.js')).length <= 12);
});

test('local Playwright helper uses public-only routing, fetch fallback, and no interaction automation', async () => {
  await assert.rejects(assertPublicResearchUrl('https://rebind.example/', {
    lookup: async () => [{ address: '10.0.0.4', family: 4 }]
  }), /non-public address/);
  const helper = fs.readFileSync(path.resolve('companion/termux-bridge/playwright-fetch.mjs'), 'utf8');
  assert.match(helper, /fetchResearchText/);
  assert.match(helper, /assertPublicResearchUrl\(request\.url\(\)\)/);
  assert.match(helper, /redactDeep/);
  assert.doesNotMatch(helper, /\.click\s*\(|\.fill\s*\(|captcha|login bypass|submit\(/i);
});
