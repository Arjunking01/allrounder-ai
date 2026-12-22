// Phase 3.7 extended real-bundle browser QA (Chromium via Playwright) against qa/real/server.mjs.
// Real Vite dist/ bundle + real api/ handlers; ONLY the upstream AI provider is mocked (see /__ctl in server.mjs). Loopback only.
// Prints PASS/FAIL/NOTE per check. Exit: 0 all pass, 1 any fail, 2 BLOCKED (nothing executed). Physical Android: NOT TESTED.
import { loadPlaywright, resolveChromium, resolveBaseUrl, touchTargetProbe, QaBlocked, MIN_TOUCH_TARGET_PX } from './config.mjs';
let chromium, exe, BASE;
try { chromium = await loadPlaywright(); exe = resolveChromium(chromium); BASE = resolveBaseUrl(); const pre = await fetch(BASE + '/').catch(() => null); if (!pre || !pre.ok) throw new QaBlocked(`BLOCKED: QA server at ${BASE} is not serving the production bundle. Run: npm ci && npm run build && node qa/real/server.mjs`); }
catch (e) { console.error(e instanceof QaBlocked ? e.message : String(e)); console.error('BLOCKED: extended browser QA did not run (0 checks executed).'); process.exit(2); }

const out = []; const rec = (n, ok, d = '') => { out.push({ n, ok }); console.log(ok ? 'PASS' : 'FAIL', n, d); };
const note = (n, d) => console.log('NOTE', n, d);
const ctl = async (qs = '') => (await (await fetch(`${BASE}/__ctl?${qs}`)).json()).log;
const down = on => fetch(`${BASE}/__down?on=${on === true ? 1 : Number(on) || 0}`);
const H = 'qa-fixture-host';
const PROV = { free: 'gateway.example', omni: 'omni.example' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const args = process.env.QA_NO_SANDBOX === '0' ? [] : ['--no-sandbox'];

async function api(page, path, method = 'GET', body) {
  return page.evaluate(async ([p, m, b]) => { const r = await fetch(p, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { status: r.status, json: j }; }, [path, method, body]);
}
const key = () => 'k-' + Math.random().toString(36).slice(2) + Date.now();
async function newSession(browser, vp) {
  const ctx = await browser.newContext({ viewport: vp, hasTouch: true, baseURL: BASE }); const page = await ctx.newPage(); const errs = []; page.on('pageerror', e => errs.push(String(e)));
  await page.goto('/'); await page.fill('input[type="password"]', 'qa-password-123'); await page.keyboard.press('Enter'); await page.waitForSelector('text=CORE Agents', { state: 'attached', timeout: 10000 }); await page.waitForTimeout(800);
  if (await page.locator('.topbar .mobile-only').first().isVisible().catch(() => false)) await page.locator('.topbar .mobile-only').first().click(); await page.waitForTimeout(400);
  await page.locator('text=CORE Agents').first().click(); await page.waitForSelector('.agent-form textarea'); await page.waitForTimeout(500);
  return { ctx, page, errs };
}
const ta = page => page.locator('.agent-form textarea').first();
const run = async (page, text) => { await ta(page).fill(text); await page.locator('.agent-form button[type=submit]').click(); };
const state = page => page.locator('[data-testid=task-state]').first();
const SEL = { Routing: '.core-routing > label select', Provider: '.manual-row label:nth-of-type(1) select', Model: '.manual-row label:nth-of-type(2) select' };
const sel = (page, k) => page.locator(SEL[k]).first();
const opts = (page, label) => sel(page, label).locator('option').evaluateAll(o => o.map(x => x.value).filter(Boolean));
async function startApprovalTask(page, text = 'implement a function that adds two numbers in src/a.js') {
  await page.getByLabel('Project workspace (optional)').selectOption('proj');
  await page.getByLabel(/Files to read/).fill('src/a.js');
  const resp = page.waitForResponse(r => /\/api\/core-task$/.test(r.url()) && r.request().method() === 'POST');
  await run(page, text); const j = await (await resp).json(); await page.waitForSelector('[data-testid=approval-card]'); return j.task;
}
async function pendingApproval(page, taskId) { const r = await api(page, `/api/core-task?id=${taskId}`); return { task: r.json.task, a: r.json.task.approvalRequests[0] }; }

async function main() {
  const browser = await chromium.launch({ executablePath: exe, args });
  console.log('BROWSER', browser.version(), exe);
  try {
    const D = { width: 1024, height: 768 };

    // ===== 1. Routing: automatic, discovery states, manual selectors =====
    await ctl('reset=1'); let S = await newSession(browser, D); let { page } = S; const L = (n, ok, d) => rec(`[routing] ${n}`, ok, d);
    L('automatic mode is the default and is labelled', /Smart auto routing/.test(await page.getByTestId('routing-label').innerText()));
    L('manual-only controls are hidden in auto mode', (await page.locator('.manual-row').count()) === 0);
    await page.route('**/api/models', async r => { await sleep(1500); await r.continue(); }); await page.reload(); await page.waitForSelector('text=CORE Agents', { state: 'attached' }); await page.waitForTimeout(500);
    if (await page.locator('.topbar .mobile-only').first().isVisible().catch(() => false)) await page.locator('.topbar .mobile-only').first().click(); await page.locator('text=CORE Agents').first().click();
    L('loading state is shown while the catalogue loads', /Loading model list/.test(await page.getByTestId('routing-label').innerText())); await page.waitForTimeout(2200); await page.unroute('**/api/models');
    L('loading state resolves', !/Loading model list/.test(await page.getByTestId('routing-label').innerText()));
    await sel(page, 'Routing').selectOption('manual');
    const srv = (await api(page, '/api/models')).json.providers; const srvIds = srv.map(p => p.id).sort();
    L('provider options equal the real /api/models provider list', JSON.stringify((await opts(page, 'Provider')).sort()) === JSON.stringify(srvIds), `${srvIds}`);
    L('manual mode without a selection is not runnable and says why', /Choose a (provider|model)/.test(await page.getByTestId('routing-label').innerText()));
    const before = (await api(page, '/api/core-task')).json.tasks.length; await ta(page).fill('manual without selection'); await page.locator('.agent-form button[type=submit]').click(); await page.waitForTimeout(500);
    L('submit with no manual selection is blocked client-side, prompt kept, no task created', /Choose a (provider|model)/.test(await page.locator('.agent-error').first().innerText()) && (await ta(page).inputValue()) === 'manual without selection' && (await api(page, '/api/core-task')).json.tasks.length === before);
    const pOmni = srv.find(p => p.id.includes('omni')) || srv[1]; const pFree = srv.find(p => p !== pOmni);
    await sel(page, 'Provider').selectOption(pOmni.id); const mOmni = await opts(page, 'Model');
    L('model options correspond to the selected provider', JSON.stringify(mOmni.sort()) === JSON.stringify([...pOmni.models].sort()), `${mOmni}`);
    await sel(page, 'Provider').selectOption(pFree.id); const mFree = await opts(page, 'Model');
    L('changing provider updates model choices and clears the old model', JSON.stringify(mFree.sort()) === JSON.stringify([...pFree.models].sort()) && (await sel(page, 'Model').inputValue()) === '' && mFree.every(m => !mOmni.includes(m)));
    L('manual selection reports exact routing with no substitution once complete', await (async () => { await sel(page, 'Model').selectOption(mFree[0]); return /no substitution/.test(await page.getByTestId('routing-label').innerText()); })());
    // explicit empty / invalid / unavailable catalogue states after a stale selection
    await sel(page, 'Provider').selectOption(pOmni.id); await sel(page, 'Model').selectOption(pOmni.models[1] || pOmni.models[0]); const stale = await sel(page, 'Model').inputValue();
    await ctl(`cat=${PROV.omni},live,${pOmni.models[0]}`); await page.getByRole('button', { name: 'Refresh models' }).click(); await page.waitForTimeout(1200);
    L('live catalogue that drops a model: the dropped model is no longer offered or selected', !(await opts(page, 'Model')).includes(stale) || stale === pOmni.models[0], `stale=${stale}`);
    await ctl(`cat=${PROV.omni},empty`); await ctl(`cat=${PROV.free},empty`); await page.getByRole('button', { name: 'Refresh models' }).click(); await page.waitForTimeout(1200);
    const emptyApi = (await api(page, '/api/models')).json.providers;
    L('explicit EMPTY live catalogue: server reports no models', emptyApi.every(p => p.models.length === 0), JSON.stringify(emptyApi.map(p => [p.id, p.models.length, p.catalogueStatus])));
    L('explicit EMPTY catalogue: UI offers no stale model and manual selection is not runnable', (await opts(page, 'Model')).length === 0 && !/^Selected:/.test(await page.getByTestId('routing-label').innerText()));
    await ctl(`cat=${PROV.omni},invalid`); await ctl(`cat=${PROV.free},invalid`); await page.getByRole('button', { name: 'Refresh models' }).click(); await page.waitForTimeout(1200);
    const invApi = (await api(page, '/api/models')).json.providers; const uiInv = (await opts(page, 'Provider')).sort();
    L('INVALID catalogue: UI provider list matches what the server reports', JSON.stringify(uiInv) === JSON.stringify(invApi.map(p => p.id).sort()), JSON.stringify(invApi.map(p => [p.id, p.verified, p.models.length, p.catalogueStatus])));
    L('INVALID catalogue: no model is presented as live-verified', invApi.every(p => p.verified === false));
    await ctl(`cat=${PROV.omni},down`); await ctl(`cat=${PROV.free},live,${pFree.models[0]}`); await page.getByRole('button', { name: 'Refresh models' }).click(); await page.waitForTimeout(1200);
    const mixApi = (await api(page, '/api/models')).json.providers; const fo = mixApi.find(p => p.id === pFree.id), oo = mixApi.find(p => p.id === pOmni.id);
    L('provider-unavailable (network down): UI never offers more models than the server reports', (await (async () => { await sel(page, 'Provider').selectOption(pOmni.id); return JSON.stringify((await opts(page, 'Model')).sort()) === JSON.stringify([...oo.models].sort()); })()), `omni verified=${oo.verified} models=${oo.models}`);
    L('model-unavailable: only the live model of the healthy provider is offered', JSON.stringify((await (async () => { await sel(page, 'Provider').selectOption(pFree.id); return opts(page, 'Model'); })())) === JSON.stringify([pFree.models[0]]) && fo.verified === true);
    // exactness at the real API validators (cannot be bypassed by the UI)
    await ctl('reset=1'); await ctl('clearlog=1'); const bad = [
      ['provider/model mismatch', { mode: 'manual', providerId: pOmni.id, model: pFree.models[0] }], ['unknown provider', { mode: 'manual', providerId: 'nope', model: 'x' }],
      ['unknown model', { mode: 'manual', providerId: pOmni.id, model: 'not-a-model' }], ['missing model', { mode: 'manual', providerId: pOmni.id }], ['missing provider', { mode: 'manual', model: 'x' }]];
    for (const [name, f] of bad) { const r = await api(page, '/api/core-task', 'POST', { request: 'validator probe ' + name, idempotencyKey: key(), ...f }); L(`API rejects manual ${name} (HTTP ${r.status})`, r.status >= 400 && r.status < 500); }
    const rc = await api(page, '/api/chat', 'POST', { messages: [{ role: 'user', content: 'hi' }], mode: 'manual', providerId: pOmni.id, model: pFree.models[0] }); L(`chat API rejects provider/model mismatch (HTTP ${rc.status})`, rc.status >= 400 && rc.status < 500);
    L('rejected manual requests reached NO upstream provider', (await ctl()).length === 0);
    // exact model reaches the real request path
    await page.reload(); await page.waitForSelector('text=CORE Agents', { state: 'attached' }); await page.waitForTimeout(500); if (await page.locator('.topbar .mobile-only').first().isVisible().catch(() => false)) await page.locator('.topbar .mobile-only').first().click(); await page.locator('text=CORE Agents').first().click(); await page.waitForTimeout(500);
    const live = (await api(page, '/api/models')).json.providers; const O = live.find(p => p.id === pOmni.id); const target = O.models[O.models.length - 1];
    await sel(page, 'Routing').selectOption('manual'); await sel(page, 'Provider').selectOption(O.id); await sel(page, 'Model').selectOption(target); await ctl('clearlog=1');
    await run(page, 'plan the manual routing exactness check'); await state(page).waitFor(); await page.waitForTimeout(500); const lg = await ctl();
    L('manual: every upstream call used the exact selected provider and model', lg.length > 0 && lg.every(c => c.host === PROV.omni && c.model === target), JSON.stringify(lg));
    L('manual: UI states manual routing with no substitution', /manual · .* · .*no substitution/.test(await page.getByTestId('task-routing').innerText()));
    await ctl(`fail=${target}`); await ctl('clearlog=1'); await run(page, 'plan again while selected model fails'); await page.waitForTimeout(2500); const lg2 = await ctl();
    const st = await state(page).innerText();
    L('manual + failing model: NO fallback to another model/provider', lg2.length > 0 && lg2.every(c => c.host === PROV.omni && c.model === target), JSON.stringify(lg2));
    L('manual + failing model: task is not reported Completed', !/Completed/i.test(st), st);
    await ctl('reset=1'); await S.ctx.close();

    // ===== 2. Approval lifecycle (real read-only workspace inspector in the isolated fixture) =====
    S = await newSession(browser, D); page = S.page; const A = (n, ok, d) => rec(`[approval] ${n}`, ok, d);
    let t = await startApprovalTask(page);
    A('pending approval card shows exact target, expiry countdown, single-use, Approve and Reject', /src\/a\.js/.test(await page.getByTestId('approval-card').innerText()) && /Expires in \d+s · single use/.test(await page.getByTestId('approval-status').innerText()) && (await page.getByRole('button', { name: 'Approve' }).isEnabled()) && (await page.getByRole('button', { name: 'Reject' }).count()) === 1);
    A('task state is "Needs approval" and no tool call has completed yet', /Needs approval/i.test(await state(page).innerText()) && !((await api(page, `/api/core-task?id=${t.id}`)).json.task.toolCalls || []).some(c => c.status === 'completed' || c.status === 'succeeded'));
    let { a } = await pendingApproval(page, t.id); const tok1 = a.token;
    const garbage = await api(page, '/api/core-action', 'POST', { action: 'approve', taskId: t.id, approvalId: a.id, token: 'garbage' });
    const tamper = await api(page, '/api/core-action', 'POST', { action: 'approve', taskId: t.id, approvalId: a.id, token: tok1.slice(0, -2) + (tok1.endsWith('aa') ? 'bb' : 'aa') });
    A(`invalid / tampered tokens are rejected (HTTP ${garbage.status}, ${tamper.status})`, garbage.status >= 400 && tamper.status >= 400);
    A('rejected tokens did not consume the approval (still pending)', (await pendingApproval(page, t.id)).a.status === 'pending');
    const S2 = await newSession(browser, D); const other = await api(S2.page, '/api/core-action', 'POST', { action: 'approve', taskId: t.id, approvalId: a.id, token: tok1 });
    A(`wrong-session approval attempt is rejected (HTTP ${other.status})`, other.status >= 400 && other.status < 500); await S2.ctx.close();
    A('wrong-session attempt did not consume the approval', (await pendingApproval(page, t.id)).a.status === 'pending');
    await page.getByRole('button', { name: 'Approve' }).click(); await page.waitForFunction(() => /Completed|Failed|Blocked/i.test(document.querySelector('[data-testid=task-state]')?.textContent || ''), null, { timeout: 10000 });
    A('approve in UI executes the read-only tool and completes', /Completed/i.test(await state(page).innerText()), await state(page).innerText());
    A('approved card can no longer be used', /can no longer be used/.test(await page.getByTestId('approval-status').innerText()) && (await page.getByRole('button', { name: 'Approve' }).count()) === 0);
    const dup = await api(page, '/api/core-action', 'POST', { action: 'approve', taskId: t.id, approvalId: a.id, token: tok1 });
    A(`duplicate approval attempt is rejected (HTTP ${dup.status}, ${dup.json?.code})`, dup.status >= 400);
    // reject
    t = await startApprovalTask(page, 'implement a function that adds two numbers (read the file again to reject)'); await page.getByRole('button', { name: 'Reject' }).click(); await page.waitForFunction(() => /can no longer be used/.test(document.querySelector('[data-testid=approval-status]')?.textContent || ''));
    ({ a } = await pendingApproval(page, t.id)); A('rejection recorded and approval unusable', a.status === 'rejected');
    // cancel
    t = await startApprovalTask(page, 'implement a function that adds two numbers (read the file again to cancel)'); ({ a } = await pendingApproval(page, t.id)); const tok3 = a.token; await page.getByRole('button', { name: 'Cancel task' }).click(); await page.waitForFunction(() => /Cancelled/i.test(document.querySelector('[data-testid=task-state]')?.textContent || ''));
    A('cancel: task shows Cancelled and approval can no longer be used', /Cancelled/i.test(await state(page).innerText()) && /can no longer be used/.test(await page.getByTestId('approval-status').innerText()));
    const afterCancel = await api(page, '/api/core-action', 'POST', { action: 'approve', taskId: t.id, approvalId: a.id, token: tok3 }); A(`approve after cancel is rejected (HTTP ${afterCancel.status}, ${afterCancel.json?.code})`, afterCancel.status >= 400);
    // server-side expiry
    t = await startApprovalTask(page, 'implement a function that adds two numbers (read the file then let it expire)'); await ctl('skew=130000');
    await page.getByRole('button', { name: 'Approve' }).click(); await page.waitForTimeout(1200);
    A('expired approval: UI says it expired and nothing ran', /expired|Expired/.test(await page.locator('.agent-error, [data-testid=approval-status]').allInnerTexts().then(x => x.join(' '))));
    ({ a } = await pendingApproval(page, t.id)); A('expired approval is marked expired by the server and the tool did not run', a.status === 'expired' && !((await api(page, `/api/core-task?id=${t.id}`)).json.task.toolCalls || []).some(c => c.status === 'completed' || c.status === 'succeeded'));
    await ctl('skew=0'); await S.ctx.close();

    // ===== 3. Task lifecycle, results, history, prompt preservation =====
    S = await newSession(browser, D); page = S.page; const T = (n, ok, d) => rec(`[task] ${n}`, ok, d);
    T('empty history before any task', /No tasks yet/.test(await page.locator('.core-ws').innerText()));
    await run(page, 'implement a function that adds two numbers (success path)'); await page.waitForFunction(() => /Completed/i.test(document.querySelector('[data-testid=task-state]')?.textContent || ''), null, { timeout: 10000 });
    T('successful task reaches Completed', true); T('structured result rendered (agent result with JSON)', /objective/.test(await page.locator('pre.tool-output').first().innerText()));
    T('verification output rendered', /verification/i.test(await page.locator('.schema').allInnerTexts().then(x => x.join(' '))));
    T('prompt box cleared only after the task was accepted', (await ta(page).inputValue()) === '');
    await run(page, 'plan a task whose research output is missing'); await page.waitForTimeout(2500);
    T('verification failure: task shows Failed (not Completed)', /Failed/i.test(await state(page).innerText()), await state(page).innerText());
    T('verification failure: verification output shows research FAIL and the agent error is listed', /research: FAIL/.test(await page.locator('.schema').allInnerTexts().then(x => x.join(' '))) && /invalid_output/.test(await page.locator('.agent-steps').innerText()));
    await ctl('bad=1'); await run(page, 'implement a function that adds two numbers (provider returns invalid output)'); await page.waitForTimeout(2500); const sf = await state(page).innerText();
    T('invalid provider output is NOT reported as Completed', !/Completed/i.test(sf), sf); T('failed task shows an explanatory message or agent error', (await page.locator('.core-ws .agent-plan').innerText()).length > 40); await ctl('bad=0');
    await ctl('delay=1500'); await ta(page).fill('plan a slow task'); await page.locator('.agent-form button[type=submit]').click();
    await page.waitForFunction(() => /CORE is working/.test(document.querySelector('.agent-form button[type=submit]')?.textContent || ''), null, { timeout: 3000 }).then(() => T('running/busy state shown while the task is in flight', true), () => T('running/busy state shown while the task is in flight', false));
    T('duplicate submission blocked while busy (submit disabled)', await page.locator('.agent-form button[type=submit]').isDisabled());
    T('"Stop waiting" is offered while busy', (await page.getByRole('button', { name: 'Stop waiting' }).count()) === 1);
    await page.getByRole('button', { name: 'Stop waiting' }).click(); await page.waitForTimeout(500);
    T('stopped wait keeps the typed prompt and says so', (await ta(page).inputValue()) === 'plan a slow task' && /Your text is kept/.test(await page.locator('.agent-error').first().innerText()));
    await sleep(2500); await ctl('delay=0'); const list = (await api(page, '/api/core-task')).json.tasks;
    note('task states after Stop waiting', JSON.stringify(list.map(x => [x.request.slice(0, 22), x.state])));
    T('no task is stuck in a running state after the abort settles', list.every(x => !['running', 'verifying', 'created', 'planned'].includes(x.state)), JSON.stringify(list.map(x => x.state)));
    const k = key(); const [d1, d2] = await Promise.all([1, 2].map(() => api(page, '/api/core-task', 'POST', { request: 'duplicate key submission', idempotencyKey: k, mode: 'auto' }))); const after = (await api(page, '/api/core-task')).json.tasks.filter(x => x.request === 'duplicate key submission');
    T('duplicate idempotency key creates exactly one task (same storage scope)', after.length === 1 && d1.json?.task?.id === d2.json?.task?.id, `${d1.status}/${d2.status} count=${after.length}`);
    const hist = page.locator('.agent-history button'); T('history lists multiple entries with state labels', (await hist.count()) >= 3 && /Completed/i.test((await hist.allInnerTexts()).join('|')));
    const labels = (await hist.allInnerTexts()).join('|'); note('history labels', labels);
    await hist.filter({ hasText: /\(succ/ }).first().click(); T('reopening a history entry shows that task\'s result', /success path/.test(await page.locator('.agent-plan h3').innerText()) && /Completed/i.test(await state(page).innerText()));
    const S3 = await newSession(browser, D); T('a new session starts with its own (empty) history', /No tasks yet/.test(await S3.page.locator('.core-ws').innerText())); await S3.ctx.close();
    note('NOT TESTED', 'empty-result and very-long-result rendering are not exercised by the mock provider');
    await ctl('reset=1'); await S.ctx.close();

    // ===== 4. Session-verification outage: protected approval + login rotation =====
    S = await newSession(browser, D); page = S.page; const X = (n, ok, d) => rec(`[outage] ${n}`, ok, d);
    t = await startApprovalTask(page, 'implement a function that adds two numbers (read the file during outage)'); ({ a } = await pendingApproval(page, t.id)); const tokO = a.token; const countBefore = (await api(page, '/api/core-task')).json.tasks.length;
    await down(true);
    const pr = await api(page, '/api/core-action', 'POST', { action: 'approve', taskId: t.id, approvalId: a.id, token: tokO }); X(`protected approval rejected fail-closed (HTTP ${pr.status}, ${pr.json?.code})`, pr.status === 503 && pr.json?.code === 'session_verification_unavailable');
    const pt = await api(page, '/api/core-task', 'POST', { request: 'task during outage', idempotencyKey: key() }); X(`protected task creation rejected (HTTP ${pt.status}, ${pt.json?.code})`, pt.status === 503 && pt.json?.code === 'session_verification_unavailable');
    await page.getByRole('button', { name: 'Approve' }).click(); await page.waitForTimeout(1000);
    X('UI shows a temporary error, not wrong-password/expired, and stays signed in', /could not be verified/i.test(await page.locator('body').innerText()) && !/incorrect password|Approval expired|session expired/i.test(await page.locator('body').innerText()) && (await page.locator('input[type=password]').count()) === 0);
    await down(false); await page.waitForTimeout(300);
    const countAfter = (await api(page, '/api/core-task')).json.tasks.length; X('no task was created during the outage', countAfter === countBefore, `${countBefore}->${countAfter}`);
    X('approval was NOT consumed by the outage (still pending)', (await pendingApproval(page, t.id)).a.status === 'pending');
    await page.reload(); await page.waitForSelector('text=CORE Agents', { state: 'attached' }); await page.waitForTimeout(500); X('recovery: session still valid after the store returns', (await api(page, '/api/auth-status')).status === 200);
    const ok = await api(page, '/api/core-action', 'POST', { action: 'approve', taskId: t.id, approvalId: a.id, token: tokO }); X(`recovery: the same approval can now be used (HTTP ${ok.status})`, ok.status === 200);
    await S.ctx.close();
    // login rotation + logout when revocation WRITES fail (separate session so the probe cannot disturb the sections above)
    const S4 = await newSession(browser, D); const p4 = S4.page; const ck0 = (await S4.ctx.cookies()).map(c => c.name + '=' + c.value).sort().join(';');
    await down(2);
    const lgx = await api(p4, '/api/auth-login', 'POST', { password: 'qa-password-123' }); const ck1 = (await S4.ctx.cookies()).map(c => c.name + '=' + c.value).sort().join(';');
    X(`login with revocation-write outage: fail closed (HTTP ${lgx.status}, ${lgx.json?.code})`, lgx.status === 503 && lgx.json?.code === 'session_verification_unavailable');
    X('login outage message is neither "incorrect password" nor "expired"', !/incorrect|expired/i.test(lgx.json?.error || ''));
    X('login outage issued NO new session cookie', ck0 === ck1);
    await down(false); X('after recovery the previous session was neither revoked nor replaced by the failed attempt', (await api(p4, '/api/auth-status')).json?.authenticated === true);
    const lg4 = await api(p4, '/api/auth-login', 'POST', { password: 'qa-password-123' }); X(`after recovery login rotation succeeds and reports the true result (${lg4.json?.rotation})`, lg4.status === 200 && lg4.json?.rotation === 'previous_session_revoked');
    await down(2); const lo = await api(p4, '/api/auth-logout', 'POST'); note('logout during revocation-write outage', `HTTP ${lo.status} ${JSON.stringify(lo.json)}`);
    X('logout reports the ACTUAL revocation result (not recorded) instead of claiming success', lo.json?.revocationRecorded === false && lo.json?.revocation === 'unavailable'); await down(false);
    await S4.ctx.close();

    // ===== 5. Responsive + 44px touch targets, overflow, clipping, overlap — three viewports, four UI states =====
    for (const [label, vp] of [['1024x768', D], ['800x1280', { width: 800, height: 1280 }], ['360x740', { width: 360, height: 740 }]]) {
      S = await newSession(browser, vp); page = S.page; const V = (n, ok, d) => rec(`[responsive ${label}] ${n}`, ok, d);
      const geom = async tag => {
        const r = await page.evaluate(touchTargetProbe, MIN_TOUCH_TARGET_PX); V(`touch targets >= ${MIN_TOUCH_TARGET_PX}px (${tag}; ${r.measured} controls)`, r.measured > 0 && r.small.length === 0, r.small.join(' | '));
        const g = await page.evaluate(() => { const SEL = 'button, select, [role=button], a[href], textarea, input:not([type=hidden]):not([type=file])'; const els = [...document.querySelectorAll(SEL)].filter(e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('[hidden]'); });
          const sidebarOffscreen = e => !!e.closest('.sidebar') && !document.querySelector('.sidebar.open');
          const R = els.map(e => [e, e.getBoundingClientRect()]); const clipped = R.filter(([e, r]) => !sidebarOffscreen(e) && (r.right > innerWidth + 1 || r.left < -1)).map(([e]) => e.tagName + '.' + String(e.className).split(' ')[0]);
          
          const overlap = []; for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) { const [a, ra] = R[i], [b, rb] = R[j]; if (a.contains(b) || b.contains(a) || sidebarOffscreen(a) || sidebarOffscreen(b)) continue; const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top); if (w > 2 && h > 2) overlap.push(a.tagName + '.' + String(a.className).split(' ')[0] + '~' + b.tagName + '.' + String(b.className).split(' ')[0]); }
          return { overflow: document.documentElement.scrollWidth - innerWidth, clipped, overlap: overlap.slice(0, 5) }; });
        V(`no horizontal overflow / clipped / overlapping controls (${tag})`, g.overflow <= 1 && g.clipped.length === 0 && g.overlap.length === 0, JSON.stringify(g));
      };
      await geom('CORE workspace, auto');
      await sel(page, 'Routing').selectOption('manual'); const prov = await opts(page, 'Provider'); await sel(page, 'Provider').selectOption(prov[0]); await geom('manual provider + model selectors'); await sel(page, 'Routing').selectOption('auto');
      t = await startApprovalTask(page, 'implement a function that adds two numbers (responsive approval card)'); await geom('pending approval card');
      await page.getByRole('button', { name: 'Reject' }).click(); await page.waitForTimeout(600); await run(page, 'plan responsive history entry'); await page.waitForTimeout(1500); await geom('history + result');
      note(`closed sidebar drawer ${label}`, JSON.stringify(await page.evaluate(() => { const sb = document.querySelector('.sidebar'); if (!sb) return 'none'; const r = sb.getBoundingClientRect(); return { offscreen: r.right <= 1 || r.left >= innerWidth - 1, inert: sb.inert || sb.getAttribute('aria-hidden') === 'true' || getComputedStyle(sb).visibility === 'hidden' }; })));
      const box = await page.locator('.agent-form textarea').first().boundingBox(); V('prompt textarea fits inside the viewport', box.x >= 0 && box.x + box.width <= vp.width + 1);
      await S.ctx.close();
    }
  } catch (e) { rec('extended QA aborted', false, String(e.stack || e).split('\n').slice(0, 6).join(' // ')); }
  finally { await ctl('reset=1').catch(() => {}); await down(false).catch(() => {}); await browser.close(); }
}
await main();
console.log(`\n${out.filter(x => x.ok).length}/${out.length} extended checks passed`); process.exit(out.every(x => x.ok) ? 0 : 1);
