// CORE orchestrator: understand → Guardian preflight → plan (dependency graph) → agent selection → gateway-governed execution in
// parallel-safe waves → result handoff → verification (+conflict reconciliation, corrective retry) → output gate → evidence-based report.
import { AGENTS, agentAvailable, isLocal } from './registry.js';
import { TaskEngine, runBounded } from './task-engine.js';
import { scanUntrusted, redactSecrets, wrapUntrusted, redactDeep, preflight, gateOutputs } from './guardian.js';
import { authorize } from './gateway.js';
import { LOCAL_AGENTS } from './local-agents.js';
import { memoryContext } from '../knowledge.js';
export const MAX_AGENT_OUTPUT_CHARS = 12000;

const RX = { code: /\b(implement|write|add|refactor|code|function|component|feature|patch)\b/i, bug: /\b(bug|error|exception|crash|fails?|failing|broken|stack ?trace|not working)\b/i, research: /\b(research|latest|current|compare|documentation|docs|release notes|advisory|cve)\b/i, decision: /\b(architecture|design decision|trade-?off|should we|which approach|plan)\b/i, excel: /\b(excel|xlsx|workbook)\b/i, data: /\b(csv|tsv|google sheets?|spreadsheet|table)\b/i, sensitive: /\b(send|upload|publish|deploy|delete|purchase|pay|email|share)\b/i, device: /\b(android|device|app on my tablet|open the app)\b/i,
  knowledge: /\b(remember|recall|forget|memory|memories|what do you know about|saved notes?)\b/i, maintenance: /\b(diagnos\w*|health ?check|system health|maintenance|troubleshoot|what'?s wrong with the system|why (?:did|is|are|do)\b.*\b(?:fail\w*|down|broken))\b/i, tool: /\b(use the tool|run the tool|analy[sz]e (?:this|the) text|word count|validate (?:this )?json)\b/i };
export function classify(request, opts = {}) {
  const r = String(request || ''); const hit = Object.fromEntries(Object.entries(RX).map(([k, re]) => [k, re.test(r)]));
  let category = 'simple', agents = [];
  if (hit.knowledge && !hit.excel) { category = 'knowledge'; agents = ['security', 'knowledge', 'verification']; }
  else if (hit.maintenance) { category = 'maintenance'; agents = ['security', 'maintenance', 'verification']; }
  else if (hit.excel) { category = 'excel'; agents = ['data_excel', 'verification']; }
  else if (hit.data || opts.hasSheet) { category = 'data'; agents = ['planning', 'security', 'data_excel', 'verification']; }
  else if (hit.device || hit.tool) { category = hit.device ? 'device' : 'tool'; agents = ['security', 'device_operator', 'verification']; }
  else if (hit.sensitive) { category = 'sensitive_external'; agents = ['security', 'device_operator', 'verification']; }
  else if (hit.bug) { category = 'bug'; agents = ['debugging', ...(hit.code ? ['coding'] : []), 'verification']; }
  else if (hit.code) { category = 'coding'; agents = ['planning', 'coding', 'verification']; }
  else if (hit.decision) { category = 'decision'; agents = ['research', 'planning', 'verification']; }
  else if (hit.research) { category = 'research'; agents = ['research', 'verification']; }
  const risk = ['sensitive_external', 'device'].includes(category) ? 'high' : category === 'simple' ? 'low' : ['knowledge', 'data'].includes(category) && (opts.hasWrite || category === 'knowledge') ? 'medium' : 'medium';
  const needs = { workspace: ['coding', 'bug', 'research', 'decision'].includes(category), sheet: Boolean(opts.hasSheet), memory: category === 'knowledge', snapshot: category === 'maintenance' };
  const missing = []; if (category === 'knowledge' && !opts.project) missing.push('project'); if (category === 'data' && !opts.hasSheet && !opts.hasContext) missing.push('data (attach a CSV context item or provide a Google Sheets range)');
  return { category, agents, risk, needs, missing, readOnly: !['sensitive_external', 'device'].includes(category) && !opts.hasWrite && category !== 'knowledge' };
}
// Dependency graph. Agents with no unmet dependency run in the same wave (in parallel). Only read-only/deterministic or independent agents share a wave.
const DEPS = { decision: { planning: ['research'] }, coding: { coding: ['planning'] }, bug: { coding: ['debugging'] } };
export const buildPlan = c => c.agents.filter(a => !['verification', 'security'].includes(a) || a === 'security').map(a => ({ agent: a, dependsOn: (DEPS[c.category]?.[a] || []).filter(d => c.agents.includes(d)), kind: isLocal(a) ? 'local' : AGENTS[a]?.deterministic ? 'deterministic' : 'model', parallelSafe: true }));

const compact = (v, n = 1500) => JSON.stringify(v).slice(0, n);
function parseStructured(agent, text) {
  if (String(text).length > MAX_AGENT_OUTPUT_CHARS) return { ok: false, error: 'output_too_large' };
  let obj; try { obj = JSON.parse(String(text).replace(/^```json|```$/g, '').trim()); } catch { return { ok: false, error: 'not_json' }; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'not_object' };
  const missing = (agent.required || []).filter(k => !(k in obj));
  return missing.length ? { ok: false, error: `missing:${missing.join(',')}` } : { ok: true, value: obj };
}
const norm = v => String(typeof v === 'string' ? v : JSON.stringify(v)).trim().toLowerCase().replace(/\s+/g, ' ');
/** Conflicts between agents: same `claims[].subject` with different values, plus conflicts an agent reports itself. */
export function detectConflicts(results) {
  const by = new Map(); const out = [];
  for (const r of results) if (r.status === 'ok') for (const c of Array.isArray(r.value.claims) ? r.value.claims : []) { if (!c || c.subject === undefined) continue; const k = norm(c.subject); if (!by.has(k)) by.set(k, []); by.get(k).push({ agent: r.agent, subject: String(c.subject), value: c.value }); }
  for (const [, list] of by) if (new Set(list.map(x => norm(x.value))).size > 1) out.push({ subject: list[0].subject, positions: list.map(x => ({ agent: x.agent, value: x.value })) });
  for (const r of results) if (r.status === 'ok' && Array.isArray(r.value.conflicts) && r.value.conflicts.length) out.push({ subject: `${r.agent} reported conflicts`, positions: [{ agent: r.agent, value: r.value.conflicts.slice(0, 3) }], selfReported: true });
  return out;
}
const sane = s => s && s.count > 0 && s.min <= s.mean + 1e-9 && s.mean <= s.max + 1e-9;
/** Independent, deterministic verification. Never upgrades unverified work. */
export function verifyResults(task) {
  const out = [];
  for (const r of task.results) {
    if (r.status === 'skipped_dependency') { out.push({ agent: r.agent, status: 'NOT TESTED', detail: r.error }); continue; }
    if (r.status !== 'ok') { out.push({ agent: r.agent, status: 'FAIL', detail: r.error }); continue; }
    const v = r.value;
    if (r.agent === 'coding') out.push({ agent: 'coding', status: 'IMPLEMENTED, NOT VERIFIED', detail: 'Proposal only: no tests/build executed by this agent.' });
    else if (r.agent === 'research') {
      const bad = (v.findings || []).filter(f => f.status === 'verified' && !f.source);
      out.push(bad.length ? { agent: 'research', status: 'FAIL', detail: `${bad.length} "verified" claim(s) without source.` } : { agent: 'research', status: 'PASS', detail: 'Structure valid. Model knowledge only: no live web retrieval, sources not independently fetched.' });
    } else if (r.agent === 'data_excel') {
      if (['blocked', 'no_data'].includes(v.status)) out.push({ agent: 'data_excel', status: 'NOT TESTED', detail: v.validation?.issues?.[0]?.detail || v.status });
      else if (v.writeValidation && !v.writeValidation.ok) out.push({ agent: 'data_excel', status: 'FAIL', detail: `Write rejected: ${v.writeValidation.error}` });
      else { const bad = Object.entries(v.stats || {}).filter(([, s]) => !sane(s)); out.push(bad.length ? { agent: 'data_excel', status: 'FAIL', detail: `Statistics failed invariant check: ${bad.map(b => b[0]).join(', ')}` } : { agent: 'data_excel', status: 'PASS', detail: `Computed deterministically from the supplied data (${v.table?.rowCount ?? 0} row(s)); invariants hold; ${v.validation?.issues?.length || 0} data issue(s) reported.` }); }
    } else if (r.agent === 'knowledge') out.push(['needs_project', 'refused'].includes(v.status) ? { agent: 'knowledge', status: 'NOT TESTED', detail: v.notes?.[0] || v.status } : { agent: 'knowledge', status: 'PASS', detail: v.proposal ? 'Proposal validated; nothing is persisted until you approve it.' : `Retrieved ${v.results?.length || 0} project-scoped note(s).` });
    else if (r.agent === 'maintenance') out.push({ agent: 'maintenance', status: v.status === 'ok' ? 'PASS' : 'NOT TESTED', detail: v.status === 'ok' ? `Diagnostics computed from the supplied snapshot (${v.overall}); no repair executed.` : 'No health snapshot.' });
    else if (r.agent === 'device_operator') out.push(v.executed?.length ? { agent: 'device_operator', status: v.executed.every(e => e.status === 'completed') ? 'PASS' : 'FAIL', detail: `Ran ${v.executed.map(e => e.toolId).join(', ')} through the permission gateway.` } : { agent: 'device_operator', status: 'NOT TESTED', detail: `Nothing executed: ${(v.blocked || []).map(b => `${b.toolId || 'request'}: ${b.reason}`).join('; ') || 'blocked'}.` });
    else out.push({ agent: r.agent, status: 'PASS', detail: 'Structured output valid.' });
  }
  for (const t of task.toolCalls || []) {
    const id = `tool:${t.toolId}`;
    if (t.status === 'ok') {
      if (t.toolId === 'sheets.write_range') out.push(t.evidence?.readBackVerified === true ? { agent: id, status: 'PASS', detail: 'Write confirmed by reading the range back from Google Sheets.' } : t.evidence?.readBackVerified === false ? { agent: id, status: 'FAIL', detail: 'Google accepted the write but the read-back did not match.' } : { agent: id, status: 'IMPLEMENTED, NOT VERIFIED', detail: 'No read-back evidence.' });
      else if (t.toolId.startsWith('memory.')) out.push(t.evidence?.persisted === true ? { agent: id, status: 'PASS', detail: 'Stored and confirmed present in project memory.' } : { agent: id, status: 'IMPLEMENTED, NOT VERIFIED', detail: 'No persistence evidence.' });
      else out.push({ agent: id, status: 'PASS', detail: 'Ran through the permission gateway within size limits; output redacted and treated as untrusted data.' });
    } else out.push(t.status === 'rejected' || t.status === 'denied' ? { agent: id, status: 'NOT TESTED', detail: t.status === 'denied' ? `Denied by the permission gateway; not executed. ${t.error || ''}`.trim() : 'Rejected by the user; not executed.' } : { agent: id, status: 'FAIL', detail: t.error || 'Tool error.' });
  }
  const conflicts = detectConflicts(task.results); if (conflicts.length) out.push({ agent: 'core', status: 'CONFLICT', detail: `${conflicts.length} unresolved disagreement(s) between agents: ${conflicts.map(c => c.subject).join('; ').slice(0, 160)}` });
  const sec = (task.audit || []).filter(a => a.actor === 'security'); out.push({ agent: 'security', status: sec.length ? 'PASS' : 'NOT TESTED', detail: sec.length ? `Guardian preflight + output gate ran (${sec.length} audit record(s)).` : 'No guardian audit recorded.' });
  if (!task.results.length && !(task.toolCalls || []).length) out.push({ agent: 'core', status: 'NOT TESTED', detail: 'No agent output to verify.' });
  return out;
}
const TOOL_CATEGORIES = ['coding', 'bug', 'research', 'decision'];
const REQUESTER = { coding: 'coding', bug: 'debugging', research: 'research', decision: 'research', data: 'data_excel' };
export const toolContext = r => wrapUntrusted(`tool ${r.tool} ${r.path || r.query || r.range || ''}`, JSON.stringify(r.tool === 'sheets.read_range' ? { range: r.range, rows: r.rows, values: r.values } : r.tool?.startsWith?.('sheets.write') || r.tool?.startsWith?.('memory.') ? r : r.content !== undefined ? { path: r.path, truncated: r.truncated, content: r.content } : r.entries ? { entries: r.entries.map(e => e.path), truncated: r.truncated } : { matches: r.matches, truncated: r.truncated }).slice(0, 14000));
/** Small, safe evidence record for verification (no cell contents). */
export const toolEvidence = r => !r ? null : r.tool === 'sheets.write_range' ? { readBackVerified: r.readBackVerified, updatedCells: r.updatedCells, overwroteExistingData: r.overwroteExistingData } : r.tool?.startsWith('memory.') ? { persisted: r.ok === true } : r.tool === 'sheets.read_range' ? { rows: r.rows } : null;

function buildReport(task, unavailable = []) {
  const ok = task.results.filter(r => r.status === 'ok'); const limitations = [];
  if (ok.some(r => r.agent === 'research')) limitations.push('Research is model-based only: no live web retrieval was performed, so nothing here is a verified, current fact.');
  if (ok.some(r => r.agent === 'coding')) limitations.push('Code changes are proposals; no tests or build were run by the Coding agent.');
  if (task.results.some(r => r.agent === 'data_excel' && r.value?.reason === 'workbook_reading_disabled')) limitations.push('Workbook (.xlsx) parsing is disabled pending a verified SheetJS upgrade; use CSV or Google Sheets.');
  for (const u of unavailable) limitations.push(`${u} unavailable.`);
  const pending = (task.approvals || []).filter(a => a.status === 'pending').length;
  return {
    completed: ok.map(r => r.agent), failed: task.results.filter(r => !['ok', 'skipped_dependency'].includes(r.status)).map(r => ({ agent: r.agent, reason: r.error || r.status })),
    blocked: [...task.results.filter(r => r.status === 'skipped_dependency').map(r => ({ agent: r.agent, reason: r.error })), ...(task.toolCalls || []).filter(t => t.status === 'denied').map(t => ({ tool: t.toolId, reason: t.error })), ...ok.filter(r => ['blocked', 'no_data', 'needs_project'].includes(r.value?.status)).map(r => ({ agent: r.agent, reason: r.value.validation?.issues?.[0]?.detail || (r.value.blocked || []).map(b => `${b.toolId || 'request'}: ${b.reason}`).join('; ') || r.value.reason || r.value.status }))],
    generated: ok.filter(r => r.value?.export).map(r => ({ agent: r.agent, type: 'csv_export' })), approvalsPending: pending,
    verification: { pass: task.verification.filter(v => v.status === 'PASS').length, fail: task.verification.filter(v => v.status === 'FAIL').length, notVerified: task.verification.filter(v => /NOT/.test(v.status)).length, conflicts: task.verification.filter(v => v.status === 'CONFLICT').length }, limitations
  };
}

export class Core {
  constructor({ invoke, engine = new TaskEngine(), disabledAgents = [], registry = null }) { this.invoke = invoke; this.engine = engine; this.disabled = disabledAgents; this.registry = registry; }
  async handle(request, { untrusted = [], budgetTokens = 12000, idempotencyKey, answerSimple, onTask, workspace = null, requestApprovals, runTool, shouldStop, local = {} } = {}) {
    const hasSheet = Boolean(local.sheet); const c = classify(request, { hasSheet, hasWrite: Boolean(local.sheet?.values), project: local.project, hasContext: untrusted.length > 0 });
    if (c.category === 'simple') {
      // Phase 3.9: the Guardian preflight is mandatory on the direct-answer path too. The provider only ever sees the REDACTED request.
      const pf = preflight({ request, plan: ['core'], untrusted, knownAgents: Object.keys(AGENTS) });
      const safeRequest = redactSecrets(request);
      const audit = [...pf.audit, { at: Date.now(), actor: 'security', check: 'provider_bound_request', decision: safeRequest !== String(request) ? 'redacted_before_provider' : 'clean', detail: 'Direct-answer path; request preflighted before provider call.' }];
      if (!pf.allowed) return { direct: true, agentsUsed: ['core', 'security'], explanation: `The Security Guardian refused this request: ${pf.reason}`, answer: null, audit, warnings: pf.warnings };
      let answer = null;
      if (answerSimple) { answer = redactSecrets(String(await answerSimple(safeRequest) ?? '')); audit.push({ at: Date.now(), actor: 'security', check: 'direct_output_gate', decision: 'redacted_if_needed', detail: 'Direct answer passed through output redaction.' }); }
      return { direct: true, agentsUsed: ['core', 'security'], explanation: 'Simple request: Guardian preflight ran, then CORE answered directly; no specialists invoked.', answer, audit, warnings: pf.warnings };
    }
    const plan = buildPlan(c);
    const { task, duplicate } = this.engine.create({ request, category: c.category, risk: c.risk, agents: c.agents, plan, budgetTokens, idempotencyKey });
    if (duplicate) return { duplicate: true, task };
    task.audit = []; task.understanding = { needs: c.needs, missing: c.missing, readOnly: c.readOnly };
    onTask?.(task);
    // ---- Security Guardian preflight: mandatory, deterministic, before any agent or tool ----
    const pf = preflight({ request, plan: c.agents, untrusted, knownAgents: Object.keys(AGENTS) }); task.audit.push(...pf.audit); if (pf.warnings.length) task.warnings = [...new Set(pf.warnings)];
    this.engine.transition(task, 'planned', c.agents.join('>'));
    if (!pf.allowed) { this.engine.transition(task, 'blocked', pf.reason); task.finalOutput = { message: `The Security Guardian refused this plan: ${pf.reason}` }; task.verification = verifyResults(task); return { task, agentsUsed: ['core', 'security'], explanation: this.explain(task, []) }; }
    const unavailable = c.agents.filter(a => !agentAvailable(a, this.disabled));
    if (unavailable.some(a => a !== 'verification')) { this.engine.transition(task, 'blocked', unavailable.join(',')); task.finalOutput = { message: `Required agent(s) unavailable: ${unavailable.map(a => `${a} (${AGENTS[a]?.reason || 'disabled'})`).join('; ')}` }; return { task, agentsUsed: ['core'], explanation: this.explain(task, unavailable) }; }
    if (c.missing.length && c.category === 'knowledge' && !local.project) { this.engine.transition(task, 'requires_user_input', 'project'); task.finalOutput = { message: 'Which project should this memory belong to? Memory is project-scoped and never shared across projects.' }; task.verification = verifyResults(task); return { task, agentsUsed: ['core', 'security'], explanation: this.explain(task, []) }; }

    // ---- tool planning (gateway-governed). Agents never touch files/APIs; they only *request* tool calls here. ----
    const toolResults = [], toolData = []; const pending = [];
    const wants = [];
    if (workspace && this.registry && TOOL_CATEGORIES.includes(c.category)) { task.workspace = workspace.id; wants.push({ requester: REQUESTER[c.category], ctx: { workspaceId: workspace.id }, calls: [{ toolId: 'workspace.list', args: { workspace: workspace.id, path: '' } }, ...(workspace.files || []).map(f => ({ toolId: 'workspace.read_file', args: { workspace: workspace.id, path: f } })), ...(workspace.search ? [{ toolId: 'workspace.search', args: { workspace: workspace.id, query: workspace.search } }] : [])] }); }
    if (local.sheet && !local.sheet.values && this.registry && c.category === 'data') wants.push({ requester: 'data_excel', ctx: {}, calls: [{ toolId: 'sheets.read_range', args: { spreadsheetId: local.sheet.spreadsheetId, range: local.sheet.range } }] });
    task.toolCalls = [];
    for (const w of wants) for (const call of w.calls) {
      if (!AGENTS[w.requester].tools?.includes(call.toolId)) { task.toolCalls.push({ toolId: call.toolId, status: 'denied', error: `Agent ${w.requester} may not use ${call.toolId}.` }); continue; }
      const gate = authorize(this.registry, call, w.ctx);
      if (gate.allowed) { try { const r = await runTool(call.toolId, gate.args, task.controller.signal); toolResults.push(r); toolData.push(redactDeep(r)); task.toolCalls.push({ toolId: call.toolId, status: 'ok' }); } catch (e) { task.toolCalls.push({ toolId: call.toolId, status: 'error', error: String(e.message).slice(0, 160) }); } }
      else if (gate.reason === 'approval_required') pending.push({ ...call, agent: w.requester });
      else task.toolCalls.push({ toolId: call.toolId, status: 'denied', error: `Gateway: ${gate.reason}${gate.detail ? ` (${gate.detail})` : ''}` });
    }
    const contexts = toolResults.map(toolContext);
    if (pending.length) return this.#awaitApproval(task, pending, { untrusted, toolContexts: contexts, toolData }, unavailable, requestApprovals, `Waiting for your approval of ${pending.length} action(s).`);
    return this.#run(task, c, request, untrusted, contexts, unavailable, shouldStop, local, toolData, requestApprovals);
  }
  #awaitApproval(task, pending, resume, unavailable, requestApprovals, tail) {
    const issued = requestApprovals(task, pending);
    task.approvals = [...(task.approvals || []), ...issued.map(i => i.record)]; task.approvalRequests = issued.map(i => i.view);
    task.resume = { untrusted: resume.untrusted.map(u => ({ label: u.label, text: u.text })), toolResults: resume.toolContexts, toolData: resume.toolData || [] };
    this.engine.transition(task, 'awaiting_approval', `${pending.length} approval(s) requested`);
    return { task, awaitingApproval: true, agentsUsed: ['core', 'security'], explanation: `${this.explain(task, unavailable)} ${tail}` };
  }
  /** Resume a task whose approvals have all been decided. Agents that already produced an OK result are NOT re-run. */
  async resume(task, { untrusted = [], toolContexts = [], toolData = [], shouldStop, local = {} } = {}) {
    if (!['awaiting_approval', 'running'].includes(task.state)) throw Object.assign(new Error('Task is not resumable.'), { code: 'illegal_state' });
    return this.#run(task, { category: task.category, agents: task.agents, risk: task.risk }, task.request, untrusted, toolContexts, [], shouldStop, local, toolData, null);
  }
  async #runAgent(task, id, { request, shared, untrusted, toolContexts, toolData, local, budget }) {
    const agent = AGENTS[id]; const push = r => { task.results.push(r); return r; };
    if (isLocal(id)) {
      try {
        const authorizeTool = call => (this.registry ? authorize(this.registry, call, {}) : { allowed: false, reason: 'unknown_tool', detail: 'No tool registry is connected.' });
        const res = await runBounded(async () => LOCAL_AGENTS[id].run({ request, context: untrusted, toolResults: toolData, project: local.project, memory: local.memory, structured: local.structured, snapshot: local.snapshot ?? (local.snapshotProvider ? await local.snapshotProvider() : undefined), sheetWrite: local.sheet?.values ? local.sheet : null, registry: this.registry, authorizeTool }), { signal: task.controller.signal, timeoutMs: agent.timeoutMs });
        const v = res.value; const miss = (agent.required || []).filter(k => !(k in v));
        return miss.length ? push({ agent: id, status: 'invalid_output', error: `missing:${miss.join(',')}` }) : push({ agent: id, status: 'ok', value: v });
      } catch (e) { return push({ agent: id, status: e.code || 'error', error: String(e.message).slice(0, 200) }); }
    }
    const ctx = [`Task: ${redactSecrets(request)}`, ...(local.memoryEntries?.length ? [memoryContext(local.memoryEntries)] : []), ...shared.map(s => `Prior ${s.agent} (summary): ${compact(s.value)}`), ...untrusted.map(u => wrapUntrusted(u.label, u.text)), ...toolContexts].join('\n\n');
    const call = async (prompt, max) => { const res = await runBounded(signal => this.invoke({ agent: id, system: agent.system, prompt, maxTokens: max, signal }), { signal: task.controller.signal, timeoutMs: agent.timeoutMs, retries: agent.retries, retryable: e => e.code === 'provider_error' }); this.engine.charge(task, res.usage?.total_tokens ?? Math.ceil((prompt.length + String(res.content).length) / 4)); return res; };
    try {
      if (budget <= 0) throw Object.assign(new Error('Token budget exhausted.'), { code: 'budget_exhausted' });
      let res = await call(ctx, budget); if (task.controller.signal.aborted) return null;
      let parsed = parseStructured(agent, res.content);
      if (!parsed.ok && Math.min(agent.budgetTokens, this.engine.remaining(task)) > 0) { // one bounded corrective round: ask the SAME specialist to fix its own invalid output
        res = await call(`${ctx}\n\nYour previous reply was rejected (${parsed.error}). Reply again with ONLY the required JSON object.`, Math.min(agent.budgetTokens, this.engine.remaining(task))); if (task.controller.signal.aborted) return null; parsed = parseStructured(agent, res.content);
        task.corrections = [...(task.corrections || []), { agent: id, reason: parsed.ok ? 'recovered' : 'still_invalid' }];
      }
      return parsed.ok ? push({ agent: id, status: 'ok', value: parsed.value }) : push({ agent: id, status: 'invalid_output', error: parsed.error });
    } catch (e) { return push({ agent: id, status: e.code || 'error', error: String(e.message).slice(0, 200) }); }
  }
  async #run(task, c, request, untrusted, toolContexts, unavailable, shouldStop, local, toolData, requestApprovals) {
    if (task.state !== 'running') this.engine.transition(task, 'running');
    task.audit = task.audit || [];
    const stopped = async () => { if (task.controller.signal.aborted) return true; if (shouldStop && await shouldStop()) { this.engine.cancel(task); return true; } return false; };
    if (local.memory && local.project && !local.memoryEntries) { try { local.memoryEntries = await local.memory.retrieve(local.project, request, 5); } catch { local.memoryEntries = []; } }
    const plan = task.plan?.length ? task.plan : buildPlan(c); const runnable = new Set(plan.map(s => s.agent).filter(a => AGENTS[a]?.status === 'implemented' && (AGENTS[a].system || isLocal(a))));
    const done = new Set(task.results.filter(r => r.status === 'ok').map(r => r.agent)); const todo = new Set([...runnable].filter(a => !done.has(a)));
    const depsOf = a => (plan.find(s => s.agent === a)?.dependsOn || []).filter(d => runnable.has(d));
    const proposals = []; let waveNo = 0;
    while (todo.size) {
      if (await stopped()) break;
      const ready = [...todo].filter(a => depsOf(a).every(d => !todo.has(d)));
      if (!ready.length) break;
      const skipped = ready.filter(a => depsOf(a).some(d => !done.has(d)));
      for (const a of skipped) { task.results.push({ agent: a, status: 'skipped_dependency', error: `Skipped: required agent(s) ${depsOf(a).filter(d => !done.has(d)).join(', ')} produced no valid result.` }); todo.delete(a); }
      const wave = ready.filter(a => !skipped.includes(a)); if (!wave.length) continue; waveNo++;
      const shared = task.results.filter(r => r.status === 'ok').map(r => ({ agent: r.agent, value: r.value })); const llm = wave.filter(a => !isLocal(a)).length || 1;
      const out = await Promise.all(wave.map(a => this.#runAgent(task, a, { request, shared, untrusted, toolContexts, toolData, local, budget: Math.min(AGENTS[a].budgetTokens, Math.floor(this.engine.remaining(task) / llm)) })));
      task.waves = [...(task.waves || []), { n: waveNo, agents: wave, parallel: wave.length > 1 }];
      for (const a of wave) { todo.delete(a); const r = task.results.filter(x => x.agent === a).pop(); if (r?.status === 'ok') { done.add(a); const p = r.value.proposal || r.value.writeProposal; if (p) proposals.push({ ...p, agent: a }); } if (r && ['cancelled', 'budget_exhausted'].includes(r.status)) todo.clear(); }
      void out;
    }
    if (task.state === 'cancelled' || task.controller.signal.aborted) { if (task.state !== 'cancelled') this.engine.cancel(task); return { task, agentsUsed: task.results.map(r => r.agent), explanation: 'Task cancelled by user.' }; }
    // ---- conflict reconciliation: one bounded round asking the disagreeing specialists to re-check against each other's positions ----
    let conflicts = detectConflicts(task.results.filter(r => !r.status.startsWith('x')));
    const llmConflicts = conflicts.filter(x => !x.selfReported && x.positions.every(p => !isLocal(p.agent)));
    if (llmConflicts.length && !task.reconciled && this.engine.remaining(task) > 0) {
      task.reconciled = true; const involved = [...new Set(llmConflicts.flatMap(x => x.positions.map(p => p.agent)))];
      const note = llmConflicts.map(x => `Subject "${x.subject}": ${x.positions.map(p => `${p.agent} says ${JSON.stringify(p.value)}`).join(' vs ')}`).join('\n');
      for (const a of involved) { task.results = task.results.filter(r => r.agent !== a); await this.#runAgent(task, a, { request: `${request}\n\nVERIFICATION REQUEST — specialists disagree. Re-check your claims, correct them or cite evidence:\n${note}`, shared: [], untrusted, toolContexts, toolData, local, budget: Math.min(AGENTS[a].budgetTokens, this.engine.remaining(task)) }); }
      conflicts = detectConflicts(task.results);
    }
    // ---- proposals (memory writes, sheet writes) require per-call approval through the gateway; nothing is persisted/written here ----
    if (proposals.length && requestApprovals && this.registry) {
      const pend = [];
      for (const p of proposals) { const gate = authorize(this.registry, { toolId: p.toolId, args: p.args }, {}); if (gate.allowed) continue; if (gate.reason === 'approval_required') pend.push({ toolId: p.toolId, args: p.args, agent: p.agent }); else { task.toolCalls = [...(task.toolCalls || []), { toolId: p.toolId, status: 'denied', error: `Gateway: ${gate.reason}${gate.detail ? ` (${gate.detail})` : ''}` }]; } }
      if (pend.length) return this.#awaitApproval(task, pend, { untrusted, toolContexts, toolData }, unavailable, requestApprovals, `Nothing has been saved or written yet: waiting for your approval of ${pend.length} change(s).`);
    }
    const g = gateOutputs(task.results); task.audit.push(...g.audit); if (g.warnings.length) task.warnings = [...new Set([...(task.warnings || []), ...g.warnings])];
    this.engine.transition(task, 'verifying');
    task.verification = verifyResults(task);
    const failed = task.verification.some(v => v.status === 'FAIL');
    const okRes = task.results.filter(r => r.status === 'ok'); const primary = okRes.filter(r => isLocal(r.agent)); // the executor agent(s) that do the task's real work
    const allBlocked = primary.length > 0 && primary.every(r => ['blocked', 'no_data', 'needs_project', 'refused'].includes(r.value?.status)) && !(task.toolCalls || []).some(t => t.status === 'ok');
    const unresolved = conflicts.length > 0;
    task.report = buildReport(task, unavailable);
    if (failed) this.engine.transition(task, 'failed');
    else if (unresolved) { this.engine.transition(task, 'requires_user_input', 'unresolved agent conflict'); }
    else this.engine.transition(task, allBlocked ? 'blocked' : 'completed', allBlocked ? 'nothing executable' : '');
    task.finalOutput = redactDeep(unresolved && !failed ? { status: 'unresolved_conflict', message: 'The specialists disagree and the disagreement could not be resolved by one re-check. No conclusion is presented as fact.', conflicts, results: okRes.map(r => ({ agent: r.agent, value: r.value })), verification: task.verification, report: task.report } : { results: okRes.map(r => ({ agent: r.agent, value: r.value })), verification: task.verification, report: task.report, ...(allBlocked ? { message: `Nothing was executed: ${task.report.blocked.map(b => `${b.agent || b.tool}: ${b.reason}`).join('; ')}` } : {}) });
    task.resume = null;
    return { task, agentsUsed: ['core', 'security', ...task.results.map(r => r.agent), 'verification'], explanation: this.explain(task, unavailable) };
  }
  cancel(task) { return this.engine.cancel(task); }
  explain(task, unavailable) { return `Category "${task.category}" (risk ${task.risk}) → agents: ${task.agents.join(' → ')}.${unavailable.length ? ` Unavailable: ${unavailable.join(', ')}.` : ''} Budget used ${task.budget.used}/${task.budget.total} tokens.`; }
}
