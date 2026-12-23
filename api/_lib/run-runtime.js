// Server wiring for the orchestration engine, skills, notifications, grants and config diagnosis. Called from api/missions.js (no new serverless function:
// the Vercel plan function limit is already reached — see docs/INFRASTRUCTURE-DECISIONS.md). Identity is always the signed-in session; request bodies never name an actor.
import { Orchestrator, RunStore, collectRunOutputs } from './orchestrator.js';
import { SkillStore } from './skills.js';
import { NotificationStore } from './notifications.js';
import { PolicyStore, authorize, enforce } from './policy.js';
import { ChangeControl } from './change-control.js';
import { runInference } from './inference.js';
import { domainPreferences, parseStrongModels } from './model-router.js';
import { discoverProviderStatus, getProviders } from './gateway.js';
import { WorkspaceEngine } from './workspace-engine.js';
import { getArtifactStore } from './artifact-runtime.js';
import { DeviceBridgeStore, AI_HANDOFF_URLS } from './termux-bridge.js';
import { LeadPipelineStore } from './lead-pipeline.js';
import { MemoryService } from '../../src/lib/knowledge.js';
import { hasSecretContent } from './project-inventory.js';
import { fetchResearchText } from './web-research.js';
const USER = Object.freeze({ kind: 'user' });
const e = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const MAP = c => (c === 'no_verified_model' ? 'no_verified_model' : c);

/** Provider call for runs: automatic routing with tier + independence (avoid) and evidence recording. Maps failures to codes the orchestrator understands. */
/** Link a run to its mission. Idempotent (upsert by runId). One retry; on failure returns a visible warning instead of swallowing the error. The run record stays authoritative; run_reconcile can repair the link. */

export async function syncLink(ctx, sid, mid, run) {
  let last;
  for (let i = 0; i < 2; i++) { try { await ctx.ms.linkRun(sid, mid, run); return null; } catch (err) { last = err; } }
  return { code: 'mission_link_failed', runId: run?.id || null, message: 'The run is saved, but its link to the mission could not be recorded (' + String(last?.code || last?.message || 'error').slice(0, 80) + '). Use run_reconcile to repair it. Mission completion is unaffected.' };
}

export function makeRunInvoke({ registry, env = process.env, inference = runInference, discover = discoverProviderStatus, deadlineMs = 50_000 }) {
  const strongModels = parseStrongModels(env.ALLROUNDER_STRONG_MODELS);
  return async ({ role, tier, domain = 'general', peerIndex = 0, prefers = [], avoid = [], system, prompt, maxTokens }) => {
    let effAvoid = Array.isArray(avoid) ? [...avoid] : [];
    const modelPreferences = domainPreferences(domain, tier);
    if (tier === 'economical' && peerIndex === 1) {
      const providers = getProviders(env);
      const freeProvider = providers.find(p => p.id === 'freellmapi');
      const status = freeProvider ? await discover(freeProvider) : null;
      const liveFreeModels = status?.verified ? status.models : [];
      const preferred = modelPreferences.find(model => liveFreeModels.includes(model)) ||
        liveFreeModels.find(model => !strongModels.includes(model) && !strongModels.includes(`freellmapi:${model}`));
      const fallback = providers.flatMap(p => (p.models || []).map(m => `${p.id}\u0000${m}`)).find(key => !strongModels.some(s => key.endsWith(`\u0000${s}`) || key.replace('\u0000', ':') === s));
      const peerKey = preferred ? `freellmapi\u0000${preferred}` : fallback;
      if (peerKey && !effAvoid.includes(peerKey)) effAvoid.push(peerKey);
    }
    const t0 = Date.now();
    const r = await inference({ messages: [{ role: 'system', content: system }, { role: 'user', content: prompt.slice(0, 60_000) }], mode: 'auto', temperature: 0.2, maxTokens, deadline: Date.now() + deadlineMs, registry, requires: [], prefers, avoid: effAvoid, tier, strongModels, modelPreferences });
    if (r.status === 499) throw Object.assign(new Error('Cancelled.'), { code: 'cancelled' });
    if (r.status !== 200) throw Object.assign(new Error(String(r.body?.error || 'Provider error').slice(0, 300)), { code: r.body?.code === 'no_verified_model' ? MAP('no_verified_model') : r.body?.code === 'no_candidates' ? 'provider_unavailable' : r.status === 503 ? 'not_configured' : 'provider_exhausted' });
    return { content: r.body.content, provider: r.body.provider, providerId: r.body.providerId, model: r.body.model, usage: r.body.usage || null, latencyMs: Date.now() - t0, routingDecision: r.body.routingDecision || null };
  };
}
/** Safe runtime-config diagnosis: shapes only, never values. `live:true` additionally asks each gateway for its catalogue (network). */
export async function diagnoseConfig(env = process.env, { live = false, discover = null } = {}) {
  const providers = getProviders(env); const out = providers.map(p => { let host = null, path = null; try { const u = new URL(p.base); host = u.host; path = u.pathname; } catch { /* ignore */ } return { id: p.id, name: p.name, baseHost: host, basePath: path, pathLooksOpenAiStyle: /\/v1$/.test(path || ''), keyPresent: !!p.key, keyHints: p.keyHints || null, priority: p.priority, allowlistedModels: p.models.length }; });
  const issues = []; if (!providers.length) issues.push('No gateway is configured: set FREELLMAPI_BASE_URL and FREELLMAPI_API_KEY in the server environment.'); for (const p of out) { if (!p.pathLooksOpenAiStyle) issues.push(`${p.id}: base URL path "${p.basePath}" does not end in /v1.`); if (!p.keyPresent) issues.push(`${p.id}: no usable API key present.`); if (/trycloudflare\.com$/.test(p.baseHost || '')) issues.push(`${p.id}: a Cloudflare Quick Tunnel host changes when cloudflared restarts; this is deployment configuration, not a permanent address.`); }
  let liveResults = null; if (live && discover) { liveResults = []; for (const p of providers) { try { const s = await discover(p); liveResults.push({ id: p.id, catalogueStatus: s.catalogueStatus, models: s.models?.length ?? 0, httpStatus: s.httpStatus ?? null, note: 'Catalogue reachability only; does NOT prove inference.' }); } catch { liveResults.push({ id: p.id, catalogueStatus: 'check_failed' }); } } }
  return { providers: out, strongModelsDeclared: parseStrongModels(env.ALLROUNDER_STRONG_MODELS).length, userAddress: env.ALLROUNDER_USER_ADDRESS ? 'custom' : 'default', issues, live: liveResults, secretsReturned: false };
}
const pubGrant = g => g;

export function buildRuntime({ sid, ms, adapter, env = process.env, invoke = null, now = Date.now }) {
  const store = getArtifactStore(); const engine = new WorkspaceEngine(store); const cc = new ChangeControl(store, engine, { tasks: null });
  const notifications = new NotificationStore(adapter, { env }); const skills = new SkillStore(adapter); const runs = new RunStore(adapter); const policy = new PolicyStore(adapter);
  const orchestratorFor = (mid, wsId) => new Orchestrator({
    store: runs, now, invoke: invoke || makeRunInvoke({ registry: adapter, env }),
    files: async () => (await engine.changes(sid, mid, wsId)).files, readFile: p => engine.readFile(sid, mid, wsId, p),
    skills: q => skills.retrieve(sid, { ...q, budgetChars: 5000, maxSkills: 4 }),
    memory: q => new MemoryService(adapter).retrieve(/^[a-z0-9_-]{1,32}$/.test(wsId) ? wsId : 'allrounder', q, 5),
    research: url => fetchResearchText(url),
    notify: ({ event, title, detail, ref, runId }) => notifications.emit(sid, { event, missionId: mid, runId, ref, title, detail })
  });
  return { store, engine, cc, notifications, skills, runs, policy, orchestratorFor };
}

export const RUN_ACTIONS = ['run_create', 'run_plan', 'run_step', 'run_status', 'run_list', 'run_reconcile', 'run_pause', 'run_resume', 'run_cancel', 'run_preview_edits', 'run_apply_edits', 'run_request_deploy'];
export const SYSTEM_ACTIONS = ['notifications_list', 'notifications_ack', 'skills_list', 'skills_read', 'skills_search', 'skills_create', 'skills_propose', 'skills_approve', 'skills_promote', 'skills_rollback', 'grant_create', 'grant_list', 'grant_revoke', 'first_contact_decide', 'config_diagnose', 'bridge_enqueue', 'bridge_list', 'bridge_cancel', 'bridge_ai_handoff', 'leads_ingest', 'leads_list', 'leads_prepare_contact', 'leads_confirm_sent', 'leads_approve_reply', 'leads_analyze_reply', 'web_research'];

const CATEGORY_HINTS = [
  ['jewellery', /\b(?:jewel(?:lery|ry)|gold|silver|ornament)\b/i],
  ['wallpaper', /\bwallpaper\b/i],
  ['restaurant', /\b(?:restaurant|cafe|coffee|food|bakery)\b/i],
  ['clinic', /\b(?:clinic|doctor|dental|dentist|medical)\b/i],
  ['retail shop', /\b(?:shop|store|retail|boutique)\b/i],
  ['service business', /\b(?:service|repair|salon|plumb|electrician)\b/i]
];

export function analyzeClientReply(input) {
  const text = String(input ?? '').trim();
  if (!text || text.length > 6000) throw e('invalid_reply_context', 'Paste 1–6000 characters of the outbound message and client reply.');
  if (hasSecretContent(text)) throw e('secret_refused', 'Secret-like content cannot be analyzed.', 422);

  const labeled = (label, max = 80) => {
    const match = text.match(new RegExp(`(?:^|\\n)\\s*(?:${label})\\s*[:=-]\\s*([^\\n]{1,${max}})`, 'i'));
    return match?.[1]?.trim().replace(/[.,;]+$/, '') || '';
  };
  const shop = labeled('shop|business|store|brand|name') ||
    text.match(/\b(?:hello|hi|dear)\s+([A-Z][\w&'. -]{1,50}?)(?=[,!.\n])/i)?.[1]?.trim() || '';
  const city = labeled('city|area|location|town', 60) ||
    text.match(/\b(?:in|near|around|from)\s+([A-Z][\w' -]{1,40}?)(?=[,;.!?\n])/i)?.[1]?.trim() || '';
  const cleanLabel = value => value.replace(/[^\p{L}\p{N} &.'-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const shopName = cleanLabel(shop);
  const cityOrArea = cleanLabel(city).slice(0, 40);
  const phone = text.match(/(?:\+?\d[\d\s().-]{6,}\d)/)?.[0]?.replace(/[^\d+]/g, '') || '';
  const category = CATEGORY_HINTS.find(([, pattern]) => pattern.test(text))?.[0] || 'local business';
  const intent = /\b(?:price|cost|budget|charges|quote)\b/i.test(text) ? 'pricing'
    : /\b(?:call|phone|talk|meet|visit|appointment)\b/i.test(text) ? 'contact'
      : /\b(?:send|share|show|demo|example|sample|preview)\b/i.test(text) ? 'demo'
        : /\b(?:interested|yes|sure|okay|ok|sounds good)\b/i.test(text) ? 'positive'
          : /\b(?:later|busy|not now)\b/i.test(text) ? 'follow_up_later' : 'needs_clarification';

  const safeShop = shopName || 'your business';
  const safeCity = cityOrArea;
  const safeCategory = category;
  const followUpReply = intent === 'pricing'
    ? `Thanks for asking, ${safeShop}. Pricing depends on the pages and features you need. I can first prepare a simple mobile-friendly preview for your ${safeCategory}${safeCity ? ` in ${safeCity}` : ''}. What products or services should it highlight?`
    : intent === 'follow_up_later'
      ? `Thanks for letting me know, ${safeShop}. No rush—I can share a simple mobile-friendly preview whenever it suits you. Is there a better time to check back?`
      : `Thanks for getting back to me, ${safeShop}. I can prepare a simple mobile-friendly preview for your ${safeCategory}${safeCity ? ` in ${safeCity}` : ''}. Which products or services would you like it to feature?`;
  const demoBuilderPrompt = [
    'Build a single-file, mobile-first website preview in index.html. Use only inline HTML, CSS, and minimal vanilla JavaScript; no external libraries, tracking, network calls, or paid services.',
    `Business: ${safeShop}.`,
    `Category: ${safeCategory}.`,
    safeCity ? `City/area: ${safeCity}.` : 'City/area: ask the owner or use an editable placeholder.',
    'Include a clear hero, locally relevant service/product sections, visible WhatsApp/contact CTA using an owner-supplied number, responsive accessible styling, and clearly editable sample copy.',
    'Do not invent prices, reviews, guarantees, address, phone number, or business claims. Mark unknown details as placeholders and do not auto-submit forms.'
  ].join(' ');
  return {
    extracted: { shopName, cityOrArea, category, phone, intent },
    followUpReply,
    demoBuilderPrompt,
    sent: false,
    note: 'Draft only. Review and explicitly approve any message handoff; nothing was sent or deployed.'
  };
}

/** Dispatch. Returns { status, body }. Every action is authorised through policy.js first (deny by default). */
export async function runtimeAction(ctx, b) {
  const rt = buildRuntime(ctx); const sid = ctx.sid; const a = b.action; const mid = String(b.id || '');
  const gate = (action, extra = {}) => { const d = authorize({ action, actor: USER, ...extra }); if (!d.allowed) throw e('permission_denied', d.reason, 403); return d; };
  const ok = (body, status = 200) => ({ status, body });
  // ---- system-level (no mission needed) ----
  if (a === 'notifications_list') { gate('notifications_list'); return ok(await rt.notifications.list(sid, { unreadOnly: b.unreadOnly === true, limit: Number(b.limit) || 50 })); }
  if (a === 'notifications_ack') { gate('notifications_ack'); return ok(await rt.notifications.ack(sid, b.ids)); }
  if (a === 'skills_list') { gate('skills_read'); return ok({ skills: await rt.skills.list(sid) }); }
  if (a === 'skills_read') { gate('skills_read'); return ok({ skill: await rt.skills.read(sid, String(b.skillId || '')) }); }
  if (a === 'skills_search') { gate('skills_search'); return ok({ retrieval: await (async () => { const r = await rt.skills.retrieve(sid, { taskKind: b.taskKind ? String(b.taskKind) : null, query: String(b.query || '').slice(0, 500), budgetChars: Math.min(Number(b.budgetChars) || 5000, 9000), maxSkills: Math.min(Number(b.maxSkills) || 4, 8) }); return { ...r, loaded: r.loaded.map(({ body, ...x }) => ({ ...x, chars: body.length })), policies: r.policies.map(({ body, ...x }) => x) }; })() }); }
  if (a === 'skills_create') { gate('skills_propose'); return ok({ skill: await rt.skills.create(sid, USER, b.skill, { acceptance: b.acceptance }) }, 201); }
  if (a === 'skills_propose') { gate('skills_propose'); return ok({ proposal: await rt.skills.propose(sid, USER, String(b.skillId || ''), { body: b.body, title: b.title, tags: b.tags, summary: b.summary, why: b.why, provenance: b.provenance, evidence: b.evidence, acceptance: b.acceptance }) }, 201); }
  if (a === 'skills_approve') return ok({ skill: await rt.skills.approve(sid, USER, String(b.skillId || ''), String(b.proposalId || ''), { confirm: b.confirm === true, reject: b.reject === true }) });
  if (a === 'skills_promote') return ok({ skill: await rt.skills.promoteDraft(sid, USER, String(b.skillId || ''), { confirm: b.confirm === true }) });
  if (a === 'skills_rollback') return ok({ skill: await rt.skills.rollback(sid, USER, String(b.skillId || ''), b.version, { confirm: b.confirm === true }) });
  if (a === 'grant_create') return ok({ grant: pubGrant(await rt.policy.createGrant(sid, USER, { template: b.template, recipientCategory: b.recipientCategory, channel: b.channel, maxPerDay: b.maxPerDay, ttlHours: b.ttlHours, confirm: b.confirm === true })) }, 201);
  if (a === 'grant_list') { gate('notifications_list'); return ok({ grants: await rt.policy.list(sid) }); }
  if (a === 'grant_revoke') return ok({ grant: await rt.policy.revoke(sid, USER, String(b.grantId || ''), { confirm: b.confirm === true }) });
  if (a === 'first_contact_decide') { const d = await rt.policy.decideFirstContact(sid, { grantId: b.grantId, channel: b.channel, recipientCategory: b.recipientCategory, recipientId: b.recipientId, vars: b.vars, message: b.message }); const p = authorize({ action: 'first_contact_send', actor: USER, grantDecision: { ...d, grantId: d.grantId } }); return ok({ decision: { ...d, policy: p }, sent: false, note: 'Authorisation decision only. No message was sent; no sending integration exists in this build.' }); }
  if (a === 'config_diagnose') { gate('config_diagnose'); return ok({ config: await diagnoseConfig(ctx.env || process.env, { live: b.live === true, discover: ctx.discover || null }) }); }
  if (a === 'web_research') { gate('research'); return ok({ research: await fetchResearchText(b.url) }); }
  if (a === 'leads_analyze_reply') { gate('research'); return ok({ analysis: analyzeClientReply(b.text) }); }
  if (a === 'bridge_list') { const br = new DeviceBridgeStore(ctx.adapter); return ok({ jobs: await br.list(sid) }); }
  if (a === 'bridge_enqueue') { const br = new DeviceBridgeStore(ctx.adapter); return ok({ job: await br.enqueue(sid, USER, { action: b.bridgeAction, args: b.args, confirm: b.confirm === true, ttlMs: b.ttlMs }) }, 201); }
  if (a === 'bridge_cancel') { const br = new DeviceBridgeStore(ctx.adapter); return ok({ job: await br.cancel(sid, String(b.jobId || '')) }); }
  if (a === 'bridge_ai_handoff') {
    const prov = String(b.provider || '').toLowerCase(); const url = AI_HANDOFF_URLS[prov];
    if (!url) throw e('invalid_provider', `Provider must be one of: ${Object.keys(AI_HANDOFF_URLS).join(', ')}.`);
    const br = new DeviceBridgeStore(ctx.adapter);
    const clipJob = await br.enqueue(sid, USER, { action: 'termux.clipboard_set', args: { text: String(b.prompt || '') } });
    const urlJob = await br.enqueue(sid, USER, { action: 'termux.open_url', args: { url } });
    return ok({ provider: prov, url, jobs: [clipJob, urlJob], note: 'Prompt copied to tablet clipboard and AI site queued to open. Review and press Send yourself.' }, 201);
  }
  if (a === 'leads_ingest') { const lp = new LeadPipelineStore(ctx.adapter); return ok(await lp.ingest(sid, b.leads, { source: b.source }), 201); }
  if (a === 'leads_list') { const lp = new LeadPipelineStore(ctx.adapter); return ok({ leads: await lp.list(sid, { status: b.status || null, channel: b.channel || null }) }); }
  if (a === 'leads_prepare_contact') { const lp = new LeadPipelineStore(ctx.adapter); const br = b.queueBridge === false ? null : new DeviceBridgeStore(ctx.adapter); return ok(await lp.prepareFirstContact(sid, b.leadId, { policyStore: rt.policy, bridgeStore: br, grantId: b.grantId, recipientCategory: b.recipientCategory, vars: b.vars, message: b.message, actor: USER })); }
  if (a === 'leads_confirm_sent') { const lp = new LeadPipelineStore(ctx.adapter); return ok({ lead: await lp.confirmSent(sid, b.leadId, USER, { confirm: b.confirm === true }) }); }
  if (a === 'leads_approve_reply') { const lp = new LeadPipelineStore(ctx.adapter); const br = b.queueBridge === false ? null : new DeviceBridgeStore(ctx.adapter); return ok(await lp.approveReply(sid, b.leadId, USER, { replyText: b.replyText, confirm: b.confirm === true, bridgeStore: br })); }
  // ---- run actions (mission-scoped) ----
  if (!mid) throw e('invalid_request', 'id required.');
  if (!(await ctx.ms.get(sid, mid))) throw e('not_found', 'Mission not found.', 404);
  const wsId = String(b.workspaceId || ''); const runId = String(b.runId || '');
  if (a === 'run_reconcile') { gate('run_status'); const runs = await rt.runs.list(sid, mid); const m = await ctx.ms.get(sid, mid); const linked = new Set((m.linkedRuns || []).map(x => x.runId)); const repaired = [], failed = []; for (const r of runs) { const w = await syncLink(ctx, sid, mid, r); if (w) failed.push(r.id); else if (!linked.has(String(r.id).slice(0, 40))) repaired.push(r.id); } return ok({ reconciled: true, runs: runs.length, repaired, failed }); }
  if (a === 'run_list') { gate('run_status'); return ok({ runs: (await rt.runs.list(sid, mid)).map(r => rt.orchestratorFor(mid, r.workspaceId || wsId).view(r)) }); }
  if (a === 'run_create') {
    gate('run_create'); const cs = await rt.cc.state(sid, mid, wsId); const plan = cs.plans.find(p => p.id === String(b.planId || '')); if (!plan || plan.status !== 'approved') throw e('plan_not_approved', 'A run needs a plan you have approved: it fixes the file scope the run may touch.', 403);
    const o = rt.orchestratorFor(mid, wsId); const run = await o.create(sid, mid, { objective: b.objective || plan.summary, planId: plan.id, scope: plan.scope, title: b.title, workspaceId: wsId, mode: b.mode, limits: b.limits || {} }); const linkWarning = await syncLink(ctx, sid, mid, run); await rt.notifications.emit(sid, { event: 'started', missionId: mid, runId: run.id, ref: 'started', title: run.title, detail: 'Nothing has been sent to a model yet.' }).catch(() => {}); return ok({ run: o.view(run), note: 'Created. Nothing has been sent to a model yet. Call run_plan, then run_step repeatedly.', ...(linkWarning ? { linkWarning } : {}) }, 201);
  }
  const existing = runId ? await rt.runs.get(sid, mid, runId) : null; if (!existing) throw e('not_found', 'Run not found.', 404);
  const o = rt.orchestratorFor(mid, existing.workspaceId || wsId); const before = existing.state;
  const finish = async out => { const linkWarning = await syncLink(ctx, sid, mid, out.run); if (linkWarning) out = { ...out, linkWarning }; const s = out.run?.state; if (a === 'run_resume' && before !== out.run?.state) await rt.notifications.emit(sid, { event: 'resumed', missionId: mid, runId, ref: `resumed:${out.run.updatedAt}`, title: out.run.title }).catch(() => {});     if (s && s !== before && ['awaiting_approval', 'completed', 'needs_attention', 'failed', 'waiting_external_service', 'paused'].includes(s)) { try { await ctx.ms.addCheckpoint(sid, mid, `Run ${runId}: ${s}`); } catch { /* best effort */ } if (s === 'waiting_external_service') await rt.notifications.emit(sid, { event: 'waiting_external', missionId: mid, runId, ref: `wait:${out.run.waiting?.since}`, title: out.run.title, detail: 'The AI gateway/provider is unavailable. Your progress is saved; resume when it is back.' }).catch(() => {}); if (s === 'paused') await rt.notifications.emit(sid, { event: 'paused', missionId: mid, runId, ref: `paused:${out.run.updatedAt}`, title: out.run.title }).catch(() => {}); if (s === 'failed') await rt.notifications.emit(sid, { event: 'failed', missionId: mid, runId, ref: 'failed', title: out.run.title, detail: out.run.error?.message }).catch(() => {}); } return ok(out); };
  if (a === 'run_status') { gate('run_status'); return ok(await o.status(sid, mid, runId)); }
  if (a === 'run_plan') { gate('run_plan'); return finish(await o.plan(sid, mid, runId)); }
  if (a === 'run_step') { gate('run_step'); return finish(await o.step(sid, mid, runId)); }
  if (a === 'run_pause') { gate('run_pause'); return finish(await o.pause(sid, mid, runId)); }
  if (a === 'run_resume') { gate('run_resume'); return finish(await o.resume(sid, mid, runId)); }
  if (a === 'run_cancel') { gate('run_cancel'); return finish(await o.cancel(sid, mid, runId)); }
  if (a === 'run_preview_edits') { gate('run_preview_edits'); return ok({ preview: await rt.cc.previewRunEdits(sid, mid, existing.workspaceId, existing.planId, existing, collectRunOutputs), executed: false }); }
  if (a === 'run_request_deploy') {
    gate('production_deploy', { confirm: b.confirm === true }); // Level 3: explicit owner approval required
    if (!['completed', 'awaiting_approval'].includes(existing.state)) throw e('invalid_state', `Run is "${existing.state}"; finish or reach awaiting_approval before approving deploy.`, 409);
    const br = new DeviceBridgeStore(ctx.adapter);
    let notifyJob = null;
    try { notifyJob = await br.enqueue(sid, USER, { action: 'termux.notify', args: { title: 'ALLROUNDER Deploy Approved', content: `Run ${existing.title.slice(0, 60)} approved for Vercel deploy.` } }); } catch { /* best effort */ }
    await rt.notifications.emit(sid, { event: 'completed', missionId: mid, runId, ref: `deploy:${Date.now()}`, title: existing.title, detail: 'Final deployment approved by owner (Level 3). Trigger Vercel deploy with verified release ZIP.' }).catch(() => {});
    return ok({ approved: true, level: 3, runId, missionId: mid, title: existing.title, notifyJob, deployed: false, note: 'Explicit Level-3 deploy approval recorded. Upload/push the verified release ZIP to Vercel to complete production rollout.' });
  }
  if (a === 'run_apply_edits') {
    gate('run_apply_edits', { confirm: b.confirm === true }); // Level 3: signed-in user + explicit confirm
    const applied = await rt.cc.applyRunEdits(sid, mid, existing.workspaceId, existing.planId, existing, collectRunOutputs, b.expected);
    const out = applied.batchId ? await o.markApplied(sid, mid, runId, { batchId: applied.batchId, paths: (applied.edits || []).map(x => x.path) }) : await o.status(sid, mid, runId); const linkWarning = await syncLink(ctx, sid, mid, out.run); return ok({ applied, ...out, executed: false, ...(linkWarning ? { linkWarning } : {}) });
  }
  throw e('unknown_action', 'Unknown action.');
}
void enforce;
