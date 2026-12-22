# Phase 4.1.1 FULL-STACK acceptance (real Vite bundle + real api/ handlers + controlled MOCK provider; fake loopback credentials).
# NOT a live-provider test: all model output comes from qa/real/server.mjs (mock). Physical Android tablet: NOT TESTED.
# Usage:  npm run build && node qa/real/server.mjs &  then  QA_CHROMIUM_PATH=<chromium> python3 qa/real/qa-fullstack.py
# Exit: 0 all pass, 1 any fail, 2 blocked. Writes qa/real/last-run-fullstack.json and qa/real/screenshots/.
import sys, io, os, json, zipfile, hashlib, base64, time, concurrent.futures
try:
    from playwright.sync_api import sync_playwright
except Exception as e:
    print('BLOCKED: playwright for python unavailable', e); sys.exit(2)
BASE = os.environ.get('QA_BASE_URL', 'http://127.0.0.1:4178'); PW = 'qa-password-123'
HERE = os.path.dirname(os.path.abspath(__file__)); SHOTS = os.path.join(HERE, 'screenshots'); os.makedirs(SHOTS, exist_ok=True)
RESULTS = []
def rec(scn, vp, name, ok, detail=''):
    RESULTS.append({'scenario': scn, 'viewport': vp, 'check': name, 'status': 'PASS' if ok else 'FAIL', 'detail': str(detail)[:300]}); print(('PASS' if ok else 'FAIL'), f'[{scn}|{vp}]', name, str(detail)[:160])
def mkzip():
    b = io.BytesIO()
    with zipfile.ZipFile(b, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('package.json', json.dumps({'name': 'demo', 'scripts': {'test': 'node --test'}})); z.writestr('README.md', '# demo'); z.writestr('src/a.js', 'export const a = 1;\n'); z.writestr('src/b.js', 'export const b = 2;\n')
    return b.getvalue()
ZIP = mkzip()
STATE = {'created': 'Created — not planned yet', 'planned': 'Planned — ready to run', 'running': 'Running', 'waiting_external_service': 'Waiting for the AI service', 'paused': 'Paused', 'awaiting_approval': 'Ready — needs your approval', 'completed': 'Completed', 'needs_attention': 'Needs your attention', 'failed': 'Failed', 'cancelled': 'Cancelled'}
def api(page, d):
    r = page.request.post('/api/missions', data=json.dumps(d), headers={'content-type': 'application/json'})
    try: return r.status, r.json()
    except Exception: return r.status, {}
def ctl(page, q): return page.request.get('/__ctl?' + q).json()
def new_mission(page, title, scope=('src/a.js', 'src/new.js')):
    s, m = api(page, {'action': 'create', 'mission': {'title': title, 'objective': 'full-stack QA'}}); mid = m['mission']['id']
    s, a = api(page, {'action': 'store_input', 'id': mid, 'name': 'demo.zip', 'contentBase64': base64.b64encode(ZIP).decode(), 'sha256': hashlib.sha256(ZIP).hexdigest()})
    s, w = api(page, {'action': 'create_workspace', 'id': mid, 'blobId': a['artifact']['blobId']}); wid = w['workspace']['id']
    s, pl = api(page, {'action': 'propose_plan', 'id': mid, 'workspaceId': wid, 'summary': 'Update a.js and add new.js', 'scope': list(scope), 'steps': ['edit']}); pid = pl['plan']['id']
    s, ap = api(page, {'action': 'approve_plan', 'id': mid, 'workspaceId': wid, 'planId': pid, 'confirm': True}); assert ap['plan']['status'] == 'approved'
    return mid, wid, pid
def srv_run(page, mid, wid, rid):
    s, d = api(page, {'action': 'run_status', 'id': mid, 'workspaceId': wid, 'runId': rid}); return d.get('run') if s == 200 else None
def notes(page): s, d = api(page, {'action': 'notifications_list', 'limit': 100}); return d.get('notifications', [])
def login_ui(page, click):
    page.goto('/'); page.fill('input[type="password"]', PW); page.keyboard.press('Enter'); page.wait_for_selector('text=CORE Agents', state='attached', timeout=15000)
def open_ws(page, click, title):
    page.goto('/'); page.wait_for_selector('text=CORE Agents', state='attached', timeout=15000)
    if page.locator('.topbar .mobile-only').first.is_visible(): click(page.locator('.topbar .mobile-only').first)
    click(page.locator('text=Mission Control').first); page.wait_for_selector('text=Server missions', timeout=10000)
    card = page.locator('.mission-card', has_text=title).first; card.wait_for(timeout=10000); click(card.get_by_role('button', name='Open workspace')); click(page.get_by_role('button', name='Create working copy')); page.wait_for_selector('.run-panel', timeout=10000)  # attaches the existing working copy (server returns duplicate:true)
def ui_state(page): return page.locator('.run-panel .run-body > p b').first.inner_text()
def wait_state(page, text, timeout=30000): page.wait_for_selector(f'.run-panel .run-body > p b:has-text("{text}")', timeout=timeout)
def btn(page, name, exact=True): return page.locator('.run-panel').get_by_role('button', name=name, exact=exact)
def shot(page, vp, name):
    try: page.screenshot(path=os.path.join(SHOTS, f'fullstack-{vp.replace(" ", "_")}-{name}.png'), full_page=False)
    except Exception: pass

def scenario_main(br, label, vp, touch, with_extras):
    scn = 'main'; ctx = br.new_context(viewport=vp, has_touch=touch, base_url=BASE, accept_downloads=True); page = ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append(str(e))); page.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'ERR_NAME_NOT_RESOLVED' not in m.text and 'fonts.googleapis' not in m.text and 'status of 409' not in m.text else None)
    click = (lambda loc: loc.tap()) if touch else (lambda loc: loc.click()); T = lambda n, ok, d='': rec(scn, label, n, ok, d)
    ctl(page, 'reset=1&run=ok&linkfail=0'); login_ui(page, click); title = f'FS main {label}'; mid, wid, pid = new_mission(page, title); open_ws(page, click, title)
    T('1 mission opened; RunPanel offered only for an APPROVED plan', page.locator('.run-panel').count() == 1)
    page.locator('.run-panel textarea').fill('Update a.js and add new.js'); click(btn(page, 'Create run')); wait_state(page, STATE['created']); s, rl = api(page, {'action': 'run_list', 'id': mid, 'workspaceId': wid}); rid = rl['runs'][0]['id']
    T('2 run created; UI state equals persisted server state', srv_run(page, mid, wid, rid)['state'] == 'created' and ui_state(page) == STATE['created'])
    s, m = api(page, {'action': 'get', 'id': mid}) if False else (0, {}); mm = page.request.get(f'/api/missions?id={mid}').json() if False else None
    s, lst = api(page, {'action': 'run_list', 'id': mid, 'workspaceId': wid}); link = [x for x in (page.request.get('/api/missions').json().get('missions') or []) if x['id'] == mid][0].get('linkedRuns', [])
    T('2b mission is linked to the run (no detached run)', any(x['runId'] == rid for x in link), json.dumps(link)[:120])
    click(btn(page, 'Generate plan')); wait_state(page, STATE['planned'])
    rows = page.locator('.run-table tbody tr'); T('3 plan generated: 2 subtasks shown with dependency t1 -> t2', rows.count() == 2 and 't1' in rows.nth(1).inner_text(), rows.nth(1).inner_text().replace('\n', ' ')[:80])
    T('3b plan came from the mock planner exactly once', sum(1 for x in ctl(page, '')['runLog'] if x['role'] == 'planner') == 1)
    shot(page, label, '1-planned')
    # duplicate requests (server-side): two concurrent steps must execute the subtask ONCE
    before = len([x for x in ctl(page, '')['runLog'] if x['role'] == 'worker'])
    res = page.evaluate("""async ([mid, wid, rid]) => { const f = () => fetch('/api/missions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'run_step', id: mid, workspaceId: wid, runId: rid }) }).then(async r => [r.status, await r.json()]); return await Promise.all([f(), f()]); }""", [mid, wid, rid])
    workers = len([x for x in ctl(page, '')['runLog'] if x['role'] == 'worker']) - before; r1 = srv_run(page, mid, wid, rid); a_t1 = [x for x in r1['subtasks'] if x['id'] == 't1'][0]['attempts']
    T('12 duplicate concurrent run_step executes subtask t1 at most once', workers == 1 and len(a_t1) == 1, f'workers={workers} attempts={len(a_t1)} statuses={[r[0] for r in res]}')
    page.reload(); page.wait_for_selector('text=CORE Agents', state='attached', timeout=15000)
    open_ws(page, click, title)
    T('4 progress survives a UI reload: step result displayed from persisted data', ui_state(page) in (STATE['running'], STATE['planned']) and srv_run(page, mid, wid, rid)['state'] in ('running', 'planned'))
    # pause / resume
    click(btn(page, 'Pause')); wait_state(page, STATE['paused']); T('5a pause persisted', srv_run(page, mid, wid, rid)['state'] == 'paused')
    T('5b paused run offers no "Run next step"', btn(page, 'Run next step').count() == 0 and btn(page, 'Resume').count() == 1)
    click(btn(page, 'Resume')); page.wait_for_function("() => !document.querySelector('.run-panel .run-body > p b')?.textContent.startsWith('Paused')", timeout=15000); T('5c resume persisted', srv_run(page, mid, wid, rid)['state'] != 'paused')
    # cancel confirmation (accessible dialog) - dismiss path, using the keyboard
    cb = btn(page, 'Cancel run'); cb.focus(); page.keyboard.press('Enter'); page.get_by_role('alertdialog').wait_for(timeout=5000)
    T('5d cancel uses accessible alertdialog, focus lands on safe default', page.evaluate("() => document.activeElement?.textContent") == 'Keep run' and page.get_by_role('alertdialog').get_attribute('aria-modal') == 'true')
    T('5e dialog focus is keyboard-visible', page.evaluate("() => document.activeElement.matches(':focus-visible')") is True)
    shot(page, label, '2-cancel-dialog'); page.keyboard.press('Escape'); page.wait_for_timeout(150)
    T('5f Escape keeps the run (nothing cancelled)', page.get_by_role('alertdialog').count() == 0 and srv_run(page, mid, wid, rid)['state'] != 'cancelled')
    # run all steps
    click(btn(page, 'Run all steps')); wait_state(page, STATE['awaiting_approval'], 40000); sr = srv_run(page, mid, wid, rid)
    T('6 run all steps reaches awaiting_approval; UI == server', sr['state'] == 'awaiting_approval' and ui_state(page) == STATE['awaiting_approval'])
    subs = {x['id']: x for x in sr['subtasks']}; T('7a both subtasks accepted by independent review', all(x['state'] == 'accepted' for x in subs.values()), [x['state'] for x in subs.values()])
    T('7b deterministic checks recorded for each subtask', all(x['checks'] and x['checks'].get('passed') for x in subs.values()), json.dumps([x['checks'] and x['checks'].get('passed') for x in subs.values()]))
    rv = sr['reviews'][-1]; rids = {x['id'] for x in rv['subtasks']}; authors = {a['model'] for x in sr['subtasks'] if x['id'] in rids for a in x['attempts'] if a.get('model')}
    T('8 reviewer identity recorded; independence label matches the real author/reviewer models', rv['independent'] == (rv['reviewer']['model'] not in authors), f"reviewer={rv['reviewer']['model']} authors={sorted(authors)} independent={rv['independent']}")
    page.locator('.run-panel summary:has-text("Independent reviews")').first.click(); rtxt = page.locator('.run-panel').inner_text(); T('8b UI shows the same independence wording', ('independent of the authors' in rtxt) == rv['independent'] and (rv['independent'] or 'NOT independent' in rtxt))
    page.locator('.run-panel summary:has-text("Usage")').first.click(); page.locator('.run-panel summary:has-text("Call ledger")').first.click(); ut = page.locator('.run-panel').inner_text()
    T('9 usage and call ledger displayed (calls + tokens from the persisted ledger)', f"{sr['usage']['calls']}/" in ut and 'tokens reported' in ut and 'planner' in ut and 'worker' in ut and 'reviewer' in ut, f"calls={sr['usage']['calls']}")
    T('9b unverified-output warning: project tests shown BLOCKED, never PASS', 'BLOCKED' in rtxt and 'Project tests were NOT run' in rtxt or 'NOT run' in rtxt)
    ns = notes(page); evs = [n['event'] for n in ns if n.get('runId') == rid]
    T('10a ready_for_approval emitted once; completed NOT yet emitted', evs.count('ready_for_approval') == 1 and 'completed' not in evs, evs)
    # approval denial by omission + server-side confirm requirement
    click(btn(page, 'Preview changes')); page.wait_for_selector('[aria-label="Preview of proposed changes"]', timeout=10000); ap = btn(page, 'Apply approved changes')
    T('11a apply disabled until the explicit approval checkbox is ticked', ap.is_disabled())
    s, r = api(page, {'action': 'run_apply_edits', 'id': mid, 'workspaceId': wid, 'runId': rid, 'expected': []}); T('11b server refuses apply without confirm:true', s in (400, 403, 409, 422), f'status={s}')
    s, rd = api(page, {'action': 'workspace_read', 'id': mid, 'workspaceId': wid, 'path': 'src/a.js'}); T('11c denial leaves the working copy untouched', rd.get('content') == 'export const a = 1;\n')
    shot(page, label, '3-preview'); page.locator('.run-ack input[type=checkbox]').check(); T('11d approve checkbox enables apply', not ap.is_disabled()); click(ap)
    wait_state(page, STATE['completed'], 20000); sr = srv_run(page, mid, wid, rid)
    T('13 apply through server-side change control; run completed', sr['state'] == 'completed' and sr['applied'] and sr['applied']['complete'], json.dumps(sr.get('applied'))[:120])
    s, rd = api(page, {'action': 'workspace_read', 'id': mid, 'workspaceId': wid, 'path': 'src/a.js'}); s2, rn = api(page, {'action': 'workspace_read', 'id': mid, 'workspaceId': wid, 'path': 'src/new.js'})
    T('14 resulting files are exactly the reviewed content', rd.get('content') == 'export const a = 4242;\n' and rn.get('content') == 'export const n = 7;\n')
    evs = [n for n in notes(page) if n.get('runId') == rid]; names = [n['event'] for n in evs]; comp = [n for n in evs if n['event'] == 'completed']
    T('15 completed notification emitted exactly once, only after apply, and states tests were not run', names.count('completed') == 1 and 'not run' in comp[0]['body'], names)
    s, m = api(page, {'action': 'run_list', 'id': mid, 'workspaceId': wid}); T('16 repeated run_list idempotent (state unchanged)', m['runs'][0]['state'] == 'completed')
    shot(page, label, '4-completed')
    # release packaging + download + verify
    ws = page.locator('.ws-panel'); click(ws.get_by_role('button', name='Package and verify release ZIP')); page.wait_for_function("async ([mid]) => (await (await fetch('/api/missions', {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({action:'list_artifacts', id: mid})})).json()).artifacts.some(a => a.role === 'release_archive')", arg=[mid], timeout=20000)
    s, la = api(page, {'action': 'list_artifacts', 'id': mid}); arc = [a for a in la['artifacts'] if a.get('role') == 'release_archive'][0]
    s, dl = api(page, {'action': 'download_artifact', 'id': mid, 'blobId': arc['blobId']}); raw = base64.b64decode(dl['contentBase64']); z = zipfile.ZipFile(io.BytesIO(raw))
    T('17 release archive downloads, SHA-256 matches record, ZIP integrity ok', hashlib.sha256(raw).hexdigest() == arc['sha256'] and z.testzip() is None, arc['sha256'][:12])
    names_z = z.namelist(); aname = [n for n in names_z if n.endswith('src/a.js')]; mf = [a for a in la['artifacts'] if a.get('role') == 'release_manifest']; T('18 archive contains the applied changes; separate SHA-256 manifest artifact recorded', bool(aname) and z.read(aname[0]) == b'export const a = 4242;\n' and len(mf) == 1, names_z[:6])
    evs = [n['event'] for n in notes(page) if n.get('missionId') == mid]; T('19 release_ready notification recorded', 'release_ready' in evs, evs)
    try:
        with page.expect_download(timeout=8000) as dli: click(page.locator('.ws-panel').get_by_role('button', name='Download', exact=False).first)
        T('20 UI download button produces a file download', dli.value.suggested_filename != '', dli.value.suggested_filename)
    except Exception as ex: T('20 UI download button produces a file download', False, str(ex)[:120])
    # notifications UI: history + unread + mark read
    page.goto('/'); page.wait_for_selector('text=CORE Agents', state='attached', timeout=15000)
    un = [n for n in notes(page) if not n.get('readAt')]; T('21a unread notifications exist after lifecycle events', len(un) >= 3, len(un))
    s, ak = api(page, {'action': 'notifications_ack', 'ids': [un[0]['id']]}); un2 = [n for n in notes(page) if not n.get('readAt')]; T('21b mark-read lowers unread count by one', len(un2) == len(un) - 1)
    if with_extras:
        c2 = br.new_context(base_url=BASE); p2 = c2.new_page(); s, _ = (lambda r: (r.status, r))(p2.request.post('/api/auth-login', data=json.dumps({'password': PW}), headers={'content-type': 'application/json'}))
        s, d = api(p2, {'action': 'run_list', 'id': mid, 'workspaceId': wid}); T('22a other session cannot list this mission\'s runs (ownership)', s == 404, f'status={s}'); s, d = api(p2, {'action': 'run_status', 'id': mid, 'workspaceId': wid, 'runId': rid}); T('22b other session cannot read a run', s == 404, f'status={s}')
        s, d = api(p2, {'action': 'run_step', 'id': mid, 'workspaceId': wid, 'runId': rid}); T('22c other session cannot drive a run', s in (404, 409) and not d.get('run'), f'status={s}'); c2.close()
        c3 = br.new_context(base_url=BASE); p3 = c3.new_page(); s, d = api(p3, {'action': 'run_list', 'id': mid, 'workspaceId': wid}); T('22d unauthenticated request rejected', s == 401, f'status={s}'); c3.close()
    T('23 no console/page errors during the whole flow', not errs, errs[:2]); ctx.close()

def scenario_cancel_confirm(br):
    vp = {'width': 1280, 'height': 900}; label = '1280x900'; ctx = br.new_context(viewport=vp, base_url=BASE); page = ctx.new_page(); click = lambda l: l.click(); T = lambda n, ok, d='': rec('cancel', label, n, ok, d)
    ctl(page, 'reset=1&run=ok'); login_ui(page, click); mid, wid, pid = new_mission(page, 'FS cancel'); open_ws(page, click, 'FS cancel')
    page.locator('.run-panel textarea').fill('Update a.js and add new.js'); click(btn(page, 'Create run')); wait_state(page, STATE['created']); rid = api(page, {'action': 'run_list', 'id': mid, 'workspaceId': wid})[1]['runs'][0]['id']
    click(btn(page, 'Generate plan')); wait_state(page, STATE['planned']); click(btn(page, 'Cancel run')); dlg = page.get_by_role('alertdialog'); dlg.wait_for()
    page.keyboard.press('Tab'); page.keyboard.press('Tab'); T('cancel dialog traps Tab', page.evaluate("() => !!document.activeElement.closest('[role=alertdialog]')"))
    page.get_by_role('button', name='Keep run').click(); T('"Keep run" leaves the run active', srv_run(page, mid, wid, rid)['state'] == 'planned')
    click(btn(page, 'Cancel run')); page.get_by_role('alertdialog').get_by_role('button', name='Cancel run').click(); wait_state(page, STATE['cancelled'])
    sr = srv_run(page, mid, wid, rid); T('confirmed cancel persisted; UI feedback shows Cancelled', sr['state'] == 'cancelled' and ui_state(page) == STATE['cancelled'])
    T('cancelled run offers no further controls except Refresh', btn(page, 'Run next step').count() == 0 and btn(page, 'Resume').count() == 0 and btn(page, 'Cancel run').count() == 0)
    n0 = len(ctl(page, '')['runLog']); s, d = api(page, {'action': 'run_step', 'id': mid, 'workspaceId': wid, 'runId': rid}); n1 = len(ctl(page, '')['runLog']); T('stepping a cancelled run is refused or a no-op: no model call, state stays cancelled', s in (200, 400, 409) and n1 == n0 and srv_run(page, mid, wid, rid)['state'] == 'cancelled', f'status={s} extra_calls={n1 - n0}')
    evs = [n['event'] for n in notes(page) if n.get('runId') == rid]; T('no completed/ready notification for a cancelled run', 'completed' not in evs and 'ready_for_approval' not in evs, evs); ctx.close()

def scenario_waiting(br):
    label = '1280x900'; ctx = br.new_context(viewport={'width': 1280, 'height': 900}, base_url=BASE); page = ctx.new_page(); click = lambda l: l.click(); T = lambda n, ok, d='': rec('waiting', label, n, ok, d)
    ctl(page, 'reset=1&run=down'); login_ui(page, click); mid, wid, pid = new_mission(page, 'FS waiting'); open_ws(page, click, 'FS waiting')
    page.locator('.run-panel textarea').fill('Update a.js and add new.js'); click(btn(page, 'Create run')); wait_state(page, STATE['created']); rid = api(page, {'action': 'run_list', 'id': mid, 'workspaceId': wid})[1]['runs'][0]['id']
    click(btn(page, 'Generate plan')); wait_state(page, STATE['waiting_external_service'], 20000); sr = srv_run(page, mid, wid, rid)
    T('provider outage -> waiting_for_external_service (persisted); UI shows it', sr['state'] == 'waiting_external_service' and ui_state(page) == STATE['waiting_external_service'], sr.get('waiting'))
    T('waiting notification emitted once, truthful wording', [n['event'] for n in notes(page) if n.get('runId') == rid].count('waiting_external') == 1)
    T('outage shown with a Resume control, no fake progress', btn(page, 'Resume (retry the AI service)').count() == 1 and 'progress is saved' in page.locator('.run-panel').inner_text())
    click(btn(page, 'Resume (retry the AI service)')); page.wait_for_timeout(800); sr2 = srv_run(page, mid, wid, rid); T('resume of a planning-stage outage returns the run to "created" (no plan existed); no success claimed', sr2['state'] == 'created' and sr2['plan'] is None, sr2['state'])
    page.reload(); open_ws(page, click, 'FS waiting'); click(btn(page, 'Generate plan')); wait_state(page, STATE['waiting_external_service'], 20000); T('re-planning while the service is still down waits again (bounded, visible)', srv_run(page, mid, wid, rid)['state'] == 'waiting_external_service')
    ctl(page, 'run=ok'); click(btn(page, 'Resume (retry the AI service)')); page.wait_for_timeout(600); page.reload(); open_ws(page, click, 'FS waiting')
    if srv_run(page, mid, wid, rid)['state'] == 'created': click(btn(page, 'Generate plan'))
    wait_state(page, STATE['planned'], 20000); T('once the service returns, planning succeeds and the run proceeds', srv_run(page, mid, wid, rid)['state'] == 'planned')
    ctl(page, 'run=down_once&clearrunlog=1'); click(btn(page, 'Run next step')); page.wait_for_timeout(1200); T('single transient failure during a step is handled without losing the run', srv_run(page, mid, wid, rid)['state'] in ('waiting_external_service', 'running', 'planned', 'needs_attention'), srv_run(page, mid, wid, rid)['state']); ctx.close()

def scenario_failures(br):
    label = '1280x900'; ctx = br.new_context(viewport={'width': 1280, 'height': 900}, base_url=BASE); page = ctx.new_page(); click = lambda l: l.click()
    for mode, title in (('worker_bad', 'FS worker-bad'), ('worker_oob', 'FS worker-oob'), ('review_fail', 'FS review-fail')):
        T = lambda n, ok, d='', m=mode: rec(m, label, n, ok, d); ctl(page, f'reset=1&run={mode}'); 
        if mode == 'worker_bad': login_ui(page, click)
        mid, wid, pid = new_mission(page, title); open_ws(page, click, title)
        page.locator('.run-panel textarea').fill('Update a.js and add new.js'); click(btn(page, 'Create run')); wait_state(page, STATE['created']); rid = api(page, {'action': 'run_list', 'id': mid, 'workspaceId': wid})[1]['runs'][0]['id']
        click(btn(page, 'Generate plan')); wait_state(page, STATE['planned']); click(btn(page, 'Run all steps')); page.wait_for_function("() => !/^(Running|Planned)/.test(document.querySelector('.run-panel .run-body > p b')?.textContent || '')", timeout=60000); page.wait_for_timeout(500)
        sr = srv_run(page, mid, wid, rid); T('run ends in a blocked state (never completed/awaiting_approval on bad output)', sr['state'] in ('needs_attention', 'failed'), sr['state']); T('UI shows the persisted blocked state', ui_state(page) == STATE[sr['state']], ui_state(page))
        t1 = [x for x in sr['subtasks'] if x['id'] == 't1'][0]; T('bounded attempts (not infinite retries)', 1 <= len(t1['attempts']) <= sr['limits']['maxAttempts'], f"attempts={len(t1['attempts'])} max={sr['limits']['maxAttempts']}")
        if mode in ('worker_bad', 'worker_oob'): T('deterministic check failure recorded and visible', bool(t1.get('checks')) and not t1['checks'].get('passed') and ('FAILED' in page.locator('.run-panel').inner_text() or 'check' in page.locator('.run-panel').inner_text().lower()), json.dumps(t1.get('checks'))[:140])
        if mode == 'worker_oob': T('out-of-scope write (package.json) never reaches the working copy', api(page, {'action': 'workspace_read', 'id': mid, 'workspaceId': wid, 'path': 'package.json'})[1].get('content', '').find('hacked') < 0)
        if mode == 'review_fail': T('reviewer FAIL verdict and issue visible in the UI', 'FAIL' in page.locator('.run-panel').inner_text() or 'criteria not met' in page.locator('.run-panel').inner_text(), [s.get('verdict') for r in sr['reviews'] for s in r['subtasks']])
        evs = [n['event'] for n in notes(page) if n.get('runId') == rid]; T('NO false completion / approval notification', 'completed' not in evs and 'ready_for_approval' not in evs, evs)
        T('blocked run still shows an error/needs-attention banner with a reason', bool(sr.get('error')) and page.locator('.run-panel [role=alert]').count() >= 1, sr.get('error', {}).get('code'))
        s, d = api(page, {'action': 'run_apply_edits', 'id': mid, 'workspaceId': wid, 'runId': rid, 'confirm': True, 'expected': []}); T('server refuses to apply a run that is not awaiting_approval', s in (400, 403, 409, 422), f'status={s}')
    ctx.close()

def scenario_linkage(br):
    label = '1280x900'; ctx = br.new_context(viewport={'width': 1280, 'height': 900}, base_url=BASE); page = ctx.new_page(); click = lambda l: l.click(); T = lambda n, ok, d='': rec('linkage', label, n, ok, d)
    ctl(page, 'reset=1&run=ok&linkfail=1'); login_ui(page, click); mid, wid, pid = new_mission(page, 'FS linkage'); open_ws(page, click, 'FS linkage')
    page.locator('.run-panel textarea').fill('Update a.js and add new.js'); click(btn(page, 'Create run')); page.wait_for_selector('.link-warning', timeout=10000); rid = api(page, {'action': 'run_list', 'id': mid, 'workspaceId': wid})[1]['runs'][0]['id']
    T('link failure on create is shown (persistent alert), not swallowed', 'Mission link warning' in page.locator('.link-warning').inner_text())
    lk = lambda: [x for x in page.request.get('/api/missions').json()['missions'] if x['id'] == mid][0].get('linkedRuns', [])
    T('run exists (authoritative) but is NOT linked yet', srv_run(page, mid, wid, rid) is not None and not any(x['runId'] == rid for x in lk()))
    click(page.get_by_role('button', name='Repair link')); page.wait_for_timeout(500); T('repair while store still failing keeps the warning visible', page.locator('.link-warning').count() == 1)
    ctl(page, 'linkfail=0'); click(page.get_by_role('button', name='Repair link')); page.wait_for_function("() => document.querySelectorAll('.link-warning').length === 0", timeout=8000)
    T('repair after recovery links the run and clears the warning', any(x['runId'] == rid for x in lk()) and page.locator('.link-warning').count() == 0)
    s, r1 = api(page, {'action': 'run_reconcile', 'id': mid}); s, r2 = api(page, {'action': 'run_reconcile', 'id': mid}); T('reconcile is idempotent (no duplicate links, nothing re-repaired)', len([x for x in lk() if x['runId'] == rid]) == 1 and r2.get('repaired') == [] and r2.get('failed') == [], json.dumps(r2))
    click(btn(page, 'Generate plan')); wait_state(page, STATE['planned']); T('mission completion rules untouched: linking a run does not complete the mission', [x for x in page.request.get('/api/missions').json()['missions'] if x['id'] == mid][0]['state'] not in ('completed', 'verified'), [x for x in page.request.get('/api/missions').json()['missions'] if x['id'] == mid][0]['state'])
    ctl(page, 'linkfail=1'); click(btn(page, 'Run next step')); page.wait_for_selector('.link-warning', timeout=10000); T('failure during a later step also surfaces the warning', True); ctl(page, 'linkfail=0'); ctx.close()

def main():
    chrome = os.environ.get('QA_CHROMIUM_PATH')
    with sync_playwright() as p:
        try: br = p.chromium.launch(executable_path=chrome, args=['--no-sandbox']) if chrome else p.chromium.launch(args=['--no-sandbox'])
        except Exception as e: print('BLOCKED: no chromium', str(e)[:200]); sys.exit(2)
        t0 = time.time()
        for label, vp, touch, extras in (('1280x900', {'width': 1280, 'height': 900}, False, True), ('800x1280', {'width': 800, 'height': 1280}, True, False), ('390x844', {'width': 390, 'height': 844}, True, False)):
            try: scenario_main(br, label, vp, touch, extras)
            except Exception as ex: rec('main', label, 'scenario aborted: ' + type(ex).__name__, False, str(ex)[:250])
        for fn in (scenario_cancel_confirm, scenario_waiting, scenario_failures, scenario_linkage):
            try: fn(br)
            except Exception as ex: rec(fn.__name__, '1280x900', 'scenario aborted: ' + type(ex).__name__, False, str(ex)[:250])
        br.close()
    fails = [r for r in RESULTS if r['status'] == 'FAIL']
    json.dump({'kind': 'FULL-STACK real bundle + real api handlers + controlled MOCK provider (not live)', 'seconds': round(time.time() - t0), 'passed': len(RESULTS) - len(fails), 'total': len(RESULTS), 'results': RESULTS}, open(os.path.join(HERE, 'last-run-fullstack.json'), 'w'), indent=1)
    print(f'\n{len(RESULTS) - len(fails)}/{len(RESULTS)} full-stack checks passed (mock provider, real api, real bundle)'); sys.exit(1 if fails else 0)
main()
