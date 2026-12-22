// Local (deterministic, non-LLM) specialist agents: knowledge, maintenance, data_excel, device_operator.
// Each exports run(input) -> { value } validated against the agent's `required` fields in the registry. They never touch the network,
// filesystem or shell themselves: external effects are returned as PROPOSALS (toolId + args) that CORE routes through the permission gateway.
import { executeTool } from '../tool-engine.js';
import { containsSecret } from './guardian.js';
import { validateMemoryInput } from '../knowledge.js';

// ---------- shared CSV helpers (no workbook parsing: .xlsx/.xls reading stays disabled) ----------
export const DATA_LIMITS = Object.freeze({ chars: 200000, rows: 5000, cols: 100, writeCells: 500, cellChars: 500 });
export function parseCsv(text, delimiter = ',') {
  const rows = []; let row = [], cell = '', q = false; const s = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true; else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(c => c !== '') || row.length > 1) rows.push(row); row = []; if (rows.length > DATA_LIMITS.rows + 1) break; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
export const neutraliseFormula = v => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
export function toCsv(rows) { return rows.map(r => r.map(c => { const s = String(neutraliseFormula(c) ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n'); }
const isNum = v => v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v)) && !/^\s*$/.test(String(v));
function analyse(rows) {
  const [header = [], ...body] = rows; const issues = [];
  if (!rows.length) return { table: { columns: [], rowCount: 0 }, issues: [{ code: 'empty', detail: 'No rows found.' }], stats: {} };
  if (header.length > DATA_LIMITS.cols) issues.push({ code: 'too_many_columns', detail: `${header.length} columns (max ${DATA_LIMITS.cols}).` });
  const dupHeader = header.filter((h, i) => header.indexOf(h) !== i); if (dupHeader.length) issues.push({ code: 'duplicate_header', detail: [...new Set(dupHeader)].join(', ') });
  if (header.some(h => String(h).trim() === '')) issues.push({ code: 'blank_header', detail: 'One or more header cells are empty.' });
  const ragged = body.map((r, i) => [i + 2, r.length]).filter(([, n]) => n !== header.length); if (ragged.length) issues.push({ code: 'ragged_rows', detail: `${ragged.length} row(s) with a different column count (first: line ${ragged[0][0]}).` });
  const seen = new Set(); let dups = 0; for (const r of body) { const k = JSON.stringify(r); if (seen.has(k)) dups++; seen.add(k); } if (dups) issues.push({ code: 'duplicate_rows', detail: `${dups} duplicate row(s).` });
  const stats = {}; const columns = header.map((name, c) => {
    const vals = body.map(r => r[c]); const filled = vals.filter(v => v !== undefined && v !== ''); const nums = filled.filter(isNum).map(Number);
    const type = !filled.length ? 'empty' : nums.length === filled.length ? 'number' : nums.length ? 'mixed' : 'text';
    if (type === 'mixed') issues.push({ code: 'mixed_types', detail: `Column "${name}" mixes numbers and text.` });
    if (type === 'number') stats[name] = { count: nums.length, sum: +nums.reduce((a, b) => a + b, 0).toFixed(6), min: Math.min(...nums), max: Math.max(...nums), mean: +(nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(6) };
    return { name, type, nulls: vals.length - filled.length };
  });
  return { table: { columns, rowCount: body.length }, issues, stats };
}
function findTable(input) {
  for (const t of input.toolResults || []) if (t?.tool === 'sheets.read_range' && Array.isArray(t.values)) return { source: `google_sheets:${t.range || ''}`, rows: t.values.map(r => r.map(c => String(c ?? ''))) };
  for (const c of input.context || []) {
    if (/\.(xlsx|xlsm|xls)$/i.test(c.label || '')) return { blocked: 'workbook_reading_disabled' };
    const delim = /\.tsv$/i.test(c.label || '') ? '\t' : ',';
    if (/\.(csv|tsv)$/i.test(c.label || '') || (c.text.includes('\n') && c.text.split('\n')[0].includes(delim))) { if (c.text.length > DATA_LIMITS.chars) return { blocked: 'input_too_large' }; return { source: `context:${c.label}`, rows: parseCsv(c.text, delim) }; }
  }
  return null;
}
export function validateWriteValues(values) {
  if (!Array.isArray(values) || !values.length || values.some(r => !Array.isArray(r))) return { error: 'values must be a non-empty 2-D array' };
  const w = values[0].length; if (!w || values.some(r => r.length !== w)) return { error: 'rows must have equal, non-zero width' };
  if (values.length * w > DATA_LIMITS.writeCells) return { error: `at most ${DATA_LIMITS.writeCells} cells per write` };
  for (const r of values) for (const c of r) { if (!(typeof c === 'string' || typeof c === 'number' || typeof c === 'boolean')) return { error: 'cells must be string, number or boolean' }; if (typeof c === 'number' && !Number.isFinite(c)) return { error: 'numbers must be finite' }; if (typeof c === 'string' && (c.length > DATA_LIMITS.cellChars || containsSecret(c))) return { error: 'cell too long or contains a secret-like value' }; }
  return { value: values.map(r => r.map(c => neutraliseFormula(c))) };
}

// ---------- Agent 10: Data & Excel ----------
export const dataExcel = {
  async run(input) {
    const t = findTable(input);
    const wantsWrite = input.sheetWrite;
    if (!t && /\b(xlsx|xls|xlsm|workbook|excel)\b/i.test(String(input.request || ''))) return { value: { status: 'blocked', reason: 'workbook_reading_disabled', validation: { ok: false, issues: [{ code: 'workbook_reading_disabled', detail: 'Workbook (.xlsx/.xls) parsing is disabled until a patched, officially verified SheetJS (>=0.20.2) is installed. Export the sheet to CSV or use Google Sheets.' }] } } };
    if (t?.blocked) return { value: { status: 'blocked', reason: t.blocked, validation: { ok: false, issues: [{ code: t.blocked, detail: t.blocked === 'workbook_reading_disabled' ? 'Workbook (.xlsx/.xls) parsing is disabled until a patched, officially verified SheetJS (>=0.20.2) is installed. Export the sheet to CSV or use Google Sheets.' : 'Input exceeds the size limit.' }] } } };
    const value = { status: 'ok', operations: [], validation: { ok: true, issues: [] } };
    if (t) {
      const a = analyse(t.rows); Object.assign(value, { source: t.source, table: a.table, stats: a.stats }); value.operations.push('inspect', 'validate');
      value.validation = { ok: !a.issues.some(i => ['empty', 'ragged_rows', 'duplicate_header', 'blank_header', 'too_many_columns'].includes(i.code)), issues: a.issues };
      const req = String(input.request || '').toLowerCase(); const cols = a.table.columns.map(c => c.name);
      const col = cols.find(c => c && req.includes(String(c).toLowerCase()));
      const m = req.match(/\b(sum|total|average|mean|min|max)\b/);
      if (m && col && a.stats[col]) { const k = { sum: 'sum', total: 'sum', average: 'mean', mean: 'mean', min: 'min', max: 'max' }[m[1]]; value.answer = { column: col, operation: k, result: a.stats[col][k], computedFrom: a.stats[col].count + ' numeric cells' }; value.operations.push('aggregate'); }
      const sortM = req.match(/sort(?:ed)? by ([\w ]+?)(?: desc| descending|$|\.|,)/); const sc = sortM && cols.find(c => String(c).toLowerCase() === sortM[1].trim());
      if (sc) { const i = cols.indexOf(sc); const body = t.rows.slice(1).sort((x, y) => (isNum(x[i]) && isNum(y[i]) ? Number(x[i]) - Number(y[i]) : String(x[i]).localeCompare(String(y[i])))); if (/desc/.test(req)) body.reverse(); value.preview = body.slice(0, 20); value.operations.push('sort_preview'); }
      if (/\b(export|csv|download)\b/.test(req)) { value.export = { format: 'csv', formulaInjectionNeutralised: true, content: toCsv(t.rows).slice(0, 20000) }; value.operations.push('export_csv'); }
    } else if (!wantsWrite) { value.status = 'no_data'; value.validation = { ok: false, issues: [{ code: 'no_table', detail: 'No CSV/TSV context or Google Sheets read result was provided. Nothing was analysed.' }] }; }
    if (wantsWrite) {
      const w = validateWriteValues(wantsWrite.values);
      value.writeValidation = w.error ? { ok: false, error: w.error } : { ok: true, cells: w.value.length * w.value[0].length };
      if (!w.error) value.writeProposal = { toolId: 'sheets.write_range', args: { spreadsheetId: wantsWrite.spreadsheetId, range: wantsWrite.range, values: w.value, overwrite: wantsWrite.overwrite === true } };
      else { value.validation.ok = false; value.validation.issues.push({ code: 'invalid_write', detail: w.error }); }
      value.operations.push('validate_write');
    }
    return { value };
  }
};

// ---------- Agent 8: Knowledge & Memory (retrieval + proposals; persistence only through an approved tool call) ----------
const REMEMBER = /\b(?:remember|save|note|store)(?: this| that)?\b[:,]?\s*(?:that\s+)?(.+)/i; const FORGET = /\b(?:forget|delete|remove)\b.*?\b(?:memory|note|about)\b\s*[:,]?\s*(.+)/i;
export const knowledge = {
  async run({ request, project, memory, structured }) {
    const value = { status: 'ok', project: project || null, action: 'recall', results: [], proposal: null, notes: [] };
    if (!project) { return { value: { ...value, status: 'needs_project', notes: ['Choose a project: memory is project-scoped and is never shared across projects.'] } }; }
    const req = String(request || '');
    if (structured?.forget) { value.action = 'forget'; value.proposal = { toolId: 'memory.forget', args: { project, topic: String(structured.topic || '') } }; return { value }; }
    const rm = !FORGET.test(req) && (structured?.value ? [null, structured.value] : req.match(REMEMBER));
    if (rm) {
      const topic = structured?.topic || String(rm[1]).split(/\s+/).slice(0, 6).join(' '); const v = validateMemoryInput({ project, topic, value: structured?.value ?? String(rm[1]).trim(), kind: structured?.kind || 'preference' });
      value.action = 'remember';
      if (v.error) { value.status = 'refused'; value.notes.push(`Not saved: ${v.error}.`); return { value }; }
      const existing = (await memory.retrieve(project, v.value.topic, 1)).find(e => e.topic.toLowerCase() === v.value.topic.toLowerCase());
      value.proposal = { toolId: 'memory.save', args: { ...v.value, ...(existing && existing.value !== v.value.value ? { replace: true } : {}) } };
      if (existing && existing.value !== v.value.value) value.notes.push(`Conflict: "${existing.topic}" is already saved as "${existing.value}". Approving will correct it (the old value stays in history).`);
      return { value };
    }
    const fm = req.match(FORGET); if (fm) { value.action = 'forget'; value.proposal = { toolId: 'memory.forget', args: { project, topic: fm[1].trim().slice(0, 80) } }; return { value }; }
    value.results = await memory.retrieve(project, req); if (!value.results.length) value.notes.push('No saved memory in this project matched.');
    return { value };
  }
};

// ---------- Agent 9: Maintenance (diagnose + recommend; never repairs destructively) ----------
export const maintenance = {
  async run({ snapshot }) {
    const s = snapshot || {}; const checks = [], issues = [], recs = [];
    const add = (name, status, detail, rec) => { checks.push({ name, status, detail }); if (status !== 'PASS') { issues.push({ name, status, detail }); if (rec) recs.push(rec); } };
    if (!snapshot) return { value: { status: 'no_snapshot', checks: [], issues: [{ name: 'snapshot', status: 'NOT TESTED', detail: 'No health snapshot supplied.' }], recommendations: [], destructiveActionsRequireApproval: true } };
    const provs = s.providers || [];
    add('providers.configured', provs.length ? 'PASS' : 'FAIL', `${provs.length} provider(s) configured.`, 'Set at least one provider (e.g. FREELLMAPI_BASE_URL + FREELLMAPI_API_KEY) in the Vercel Preview/Development environment.');
    for (const p of provs) add(`provider.${p.id}`, p.models?.length ? (p.verified ? 'PASS' : 'WARN') : 'FAIL', p.models?.length ? `${p.models.length} model(s); catalogue ${p.verified ? 'live-verified' : 'NOT live-verified (configured allowlist only)'}.` : 'No usable models (empty or unreachable catalogue).', p.models?.length ? null : `Check ${p.id} base URL, key and model list; run a real inference to confirm.`);
    const st = s.storage || {};
    add('storage.durable', st.durable ? 'PASS' : 'WARN', `adapter=${st.adapter || '?'} scope=${st.scope || '?'}.`, 'Task history, approvals, memory and revocation are not durable/global without a shared store. See docs/PHASE-3.8-STORAGE-ADR.md.');
    add('storage.global_guarantees', st.sharedAcrossInstances ? 'PASS' : 'WARN', st.sharedAcrossInstances ? 'Shared across instances.' : 'Process/host-local: no global revocation, idempotency or approval-nonce guarantee.');
    for (const n of s.config?.missingRequired || []) add(`config.${n}`, 'FAIL', `Required setting ${n} is missing.`, `Configure ${n} in the Vercel environment (never in source).`);
    add('sheets.config', s.sheets ? (s.sheets.configured ? 'PASS' : 'WARN') : 'NOT TESTED', s.sheets ? (s.sheets.configured ? 'Google Sheets configured (not a connectivity test).' : `Google Sheets not configured: ${(s.sheets.problems || []).join('; ') || 'no settings'}.`) : 'No Sheets status supplied.', s.sheets && !s.sheets.configured ? 'Follow docs/GOOGLE-SHEETS-SETUP.md.' : null);
    const tasks = s.recentTasks || []; const failed = tasks.filter(t => t.state === 'failed'), stuck = tasks.filter(t => ['running', 'verifying'].includes(t.state) && t.ageMs > 120000);
    add('tasks.failed', failed.length ? 'WARN' : 'PASS', `${failed.length}/${tasks.length} recent task(s) failed${failed.length ? `: ${[...new Set(failed.flatMap(t => t.failedAgents || []))].join(', ') || 'see task details'}` : ''}.`, failed.length ? 'Open the failed tasks; if providers are the cause, refresh the model catalogue and retry.' : null);
    add('tasks.stuck', stuck.length ? 'FAIL' : 'PASS', `${stuck.length} task(s) running longer than 120 s.`, stuck.length ? 'Presumed interrupted; start a new task (stale leases are recovered automatically).' : null);
    add('approvals.stale', s.staleApprovals ? 'WARN' : 'PASS', `${s.staleApprovals || 0} expired-but-pending approval(s).`, s.staleApprovals ? 'Expiry is applied lazily on read; reopen the task to clear it.' : null);
    const overall = checks.some(c => c.status === 'FAIL') ? 'degraded' : checks.some(c => c.status === 'WARN') ? 'warnings' : 'healthy';
    return { value: { status: 'ok', overall, checks, issues, recommendations: [...new Set(recs)], destructiveActionsRequireApproval: true, note: 'Diagnostics only. No repair was executed; any destructive maintenance needs explicit approval.' } };
  }
};

// ---------- Agent 11: Device & Tool Operator (registered tools only) ----------
const INTENTS = [[/\b(analy[sz]e|word count|count words|statistics of)\b/i, 'text.analyze'], [/\b(bullet|summar[iy]se into bullets|to bullets)\b/i, 'text.to_bullets'], [/\bjson\b/i, 'json.validate'], [/\bcsv\b/i, 'csv.inspect'], [/\b(android|tablet|open the app|device)\b/i, 'android.app_control'], [/\b(send|email|message|text them|whatsapp)\b/i, 'message.send']];
export const deviceOperator = {
  async run({ request, registry, context = [], authorizeTool }) {
    const tools = registry ? registry.list() : []; const discovered = tools.map(t => ({ id: t.id, level: t.level, available: !t.unavailableReason && t.enabled, ...(t.unavailableReason ? { reason: t.unavailableReason } : {}) }));
    const wanted = [...new Set(INTENTS.filter(([re]) => re.test(request)).map(([, id]) => id))];
    const executed = [], blocked = [], audit = []; const text = (context[0]?.text || '').slice(0, 20000);
    for (const id of wanted) {
      const gate = authorizeTool({ toolId: id, args: {} });
      audit.push({ toolId: id, decision: gate.allowed ? 'allowed' : gate.reason, at: Date.now() });
      if (!gate.allowed) { blocked.push({ toolId: id, reason: gate.reason, detail: gate.detail || (gate.reason === 'approval_required' ? 'Needs explicit approval immediately before execution.' : undefined) }); continue; }
      if (!['text.analyze', 'text.to_bullets', 'json.validate', 'csv.inspect'].includes(id)) { blocked.push({ toolId: id, reason: 'no_executor' }); continue; }
      if (!text.trim()) { blocked.push({ toolId: id, reason: 'no_input_text', detail: 'Attach the text as a context item.' }); continue; }
      const r = executeTool(id, text); executed.push({ toolId: id, status: r.status, data: r.data ?? null, error: r.error });
    }
    if (!wanted.length) blocked.push({ toolId: null, reason: 'no_matching_tool', detail: 'No registered tool matches this request.' });
    return { value: { status: executed.length ? 'ok' : 'blocked', discovered, executed, blocked, audit } };
  }
};
export const LOCAL_AGENTS = Object.freeze({ knowledge, maintenance, data_excel: dataExcel, device_operator: deviceOperator });
