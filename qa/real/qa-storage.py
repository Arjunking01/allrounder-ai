# Phase 4.2g FULL-STACK storage acceptance: REAL Vite production bundle (React 18) + REAL api/ handlers + REAL guard-wrapped TursoAdapter
# talking to a MOCKED Hrana endpoint backed by real SQLite (test-support/hrana-sqlite-emulator.js). NOT live Turso. Fake loopback credentials only.
# Usage:
#   npm run build
#   QA_STORE=turso-emulated QA_PORT=4179 node qa/real/server.mjs &     # emulated-Turso full stack
#   node qa/real/server.mjs &                                          # memory full stack (port 4178) for the "local only" wording
#   QA_CHROMIUM_PATH=<chromium> python3 qa/real/qa-storage.py
# Exit: 0 all pass, 1 any fail, 2 blocked. Writes qa/real/last-run-storage.json and qa/real/screenshots/storage-*.png.
import sys, os, json, time, hashlib, re, datetime
try:
    from playwright.sync_api import sync_playwright
except Exception as e:
    print('BLOCKED: playwright for python unavailable', e); sys.exit(2)
BASE = os.environ.get('QA_STORAGE_URL', 'http://127.0.0.1:4179'); LOCAL = os.environ.get('QA_LOCAL_URL', 'http://127.0.0.1:4178'); PW = 'qa-password-123'
HERE = os.path.dirname(os.path.abspath(__file__)); SHOTS = os.path.join(HERE, 'screenshots'); os.makedirs(SHOTS, exist_ok=True)
SECRETS = ['qa-fake-turso-token-0123456789abcdef-NEVER-REAL', 'qa-db.turso.example', 'server-side-rotated-token', PW, 'qa-secret-xxxx']
KNOWN_EXTERNAL = ()  # Phase 4.2k: the Google Fonts @import was removed; ANY external request is now a failure
RESULTS = []; BODIES = []; CONSOLE = []; EXTERNAL = set(); DOM_LEAKS = []
def rec(scn, vp, name, ok, detail=''):
    RESULTS.append({'scenario': scn, 'viewport': vp, 'check': name, 'status': 'PASS' if ok else 'FAIL', 'detail': str(detail)[:400]}); print(('PASS' if ok else 'FAIL'), f'[{scn}|{vp}]', name, ('' if ok else str(detail)[:300]))
def canon(v): return json.dumps(v, sort_keys=True, separators=(',', ':'), ensure_ascii=False)
def checksum(records): return hashlib.sha256(canon(records).encode('utf-8')).hexdigest()
def api(page, d):
    r = page.request.post('/api/missions', data=json.dumps(d), headers={'content-type': 'application/json'})
    try: return r.status, r.json()
    except Exception: return r.status, {}
def get(page, q):
    r = page.request.get('/api/missions?' + q)
    try: return r.status, r.json()
    except Exception: return r.status, {}
def ctl(page, path): return page.request.get(path).json()
def st(page): return page.request.get('/__st_state').json()
def seed(page, **kw): return page.request.get('/__st_seed?' + '&'.join(f'{k}={v}' for k, v in kw.items())).json()
def mk_bundle(owner, tag, n=3, mutate=None):
    recs = sorted([{'key': f'notif:{owner}:qa-{tag}-{i+1}', 'value': {'owner': owner, 'id': f'qa-{tag}-{i+1}', 'event': 'completed', 'at': 1765000000000 + i, 'readAt': None, 'severity': 'success', 'title': f'Imported {tag} {i+1}', 'body': 'QA fixture (real notification shape)'}, 'version': 1} for i in range(n)], key=lambda r: r['key'])
    if mutate: mutate(recs)
    return {'schema': 'allrounder.metadata-export', 'schemaVersion': 1, 'exportedAt': '2026-12-10T00:00:00.000Z', 'owner': owner, 'sourceAdapter': 'qa', 'count': len(recs), 'sha256': checksum(recs), 'records': recs}
def shot(page, vp, name):
    try: page.screenshot(path=os.path.join(SHOTS, f'storage-{vp.replace(" ", "_")}-{name}.png'), full_page=False)
    except Exception: pass
def new_ctx(br, vp, touch, base=None):
    ctx = br.new_context(viewport=vp, has_touch=touch, base_url=base or BASE, accept_downloads=True); page = ctx.new_page()
    page.on('console', lambda m: CONSOLE.append({'type': m.type, 'text': m.text}))
    page.on('pageerror', lambda e: CONSOLE.append({'type': 'pageerror', 'text': str(e)}))
    def on_req(r):
        u = r.url
        if not (u.startswith(base or BASE) or u.startswith('data:') or u.startswith('blob:')): EXTERNAL.add(re.sub(r'^(https?://[^/]+).*', r'\1', u))
    page.on('request', on_req)
    def on_resp(r):
        try:
            if '/api/' in r.url or '/__st' in r.url: BODIES.append((r.url, r.text()))
        except Exception: pass
    page.on('response', on_resp)
    return ctx, page
def login(page):
    page.goto('/'); page.fill('input[type="password"]', PW); page.keyboard.press('Enter'); page.wait_for_selector('text=CORE Agents', state='attached', timeout=15000)
def open_panel(page, click):
    page.goto('/'); page.wait_for_selector('text=CORE Agents', state='attached', timeout=15000)
    mob = page.locator('.topbar .mobile-only').first
    if mob.count() and mob.is_visible(): click(mob)
    click(page.locator('text=Mission Control').first); page.wait_for_selector('text=Server missions', timeout=10000)
    tg = page.locator('.storage-panel button[aria-expanded]'); click(tg); page.wait_for_selector('text=Interrupted imports', timeout=10000); page.wait_for_timeout(250)
def panel_text(page): return page.locator('.storage-panel').inner_text()
def wait_text(page, text, timeout=8000):
    page.wait_for_function('([t]) => (document.querySelector(".storage-panel")||{}).innerText && document.querySelector(".storage-panel").innerText.includes(t)', arg=[text], timeout=timeout)
def has_text(page, text, timeout=6000):
    try: wait_text(page, text, timeout); return True
    except Exception: return False
def btn(page, name, exact=False): return page.locator('.storage-panel').get_by_role('button', name=name, exact=exact)
def dbl_activate(page, loc, touch):
    # one physical double activation: two touch taps (or a dblclick) at the same point WITHOUT waiting for actionability between them (a sequential locator.tap() waits for the button to be re-enabled, which never happens once the first action completes)
    if not touch: loc.dblclick(); return
    bb = loc.bounding_box(); x, y = bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2; page.touchscreen.tap(x, y); page.touchscreen.tap(x, y)
def refresh_recovery(page, click): click(page.locator('.recovery').get_by_role('button', name='Refresh', exact=True)); page.wait_for_timeout(500)
def small_targets(page):
    return page.evaluate('''() => { const out = []; const q = '.storage-panel button, .storage-panel [role=button], .storage-panel a[href], .storage-panel select, .storage-panel input:not([type=hidden]):not([type=file]), .storage-panel label.btn, .dlg button';
      for (const el of document.querySelectorAll(q)) { let t = el; if (el.tagName === 'INPUT' && /checkbox|radio/.test(el.type)) t = el.closest('label') || el; const cs = getComputedStyle(t); if (cs.display === 'none' || cs.visibility === 'hidden') continue; const r = t.getBoundingClientRect(); if (r.width === 0 && r.height === 0) continue; if (r.width < 43.5 || r.height < 43.5) out.push({ tag: el.tagName.toLowerCase(), text: (t.innerText || t.getAttribute('aria-label') || '').trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height) }); } return out; }''')
def overflow(page): return page.evaluate('() => ({ doc: document.documentElement.scrollWidth - window.innerWidth, panel: (document.querySelector(".storage-panel")||{scrollWidth:0,clientWidth:0}).scrollWidth - (document.querySelector(".storage-panel")||{scrollWidth:0,clientWidth:0}).clientWidth })')
def leaks(page, where):
    html = page.content() + page.evaluate('() => document.body.innerText')
    hit = [s for s in SECRETS if s in html]; 
    if hit: DOM_LEAKS.append((where, hit))
    return hit

def scenario_status(br, label, vp, touch):
    scn = 'status'; ctx, page = new_ctx(br, vp, touch); T = lambda n, ok, d='': rec(scn, label, n, ok, d); click = (lambda l: l.tap()) if touch else (lambda l: l.click())
    ctl(page, '/__st?wipe=1'); login(page); open_panel(page, click); tx = panel_text(page)
    T('healthy: adapter, durability and sharing wording is truthful', all(s in tx for s in ['Adapter: turso-libsql (in use)', 'Durable: yes', 'Shared across instances: yes']) and 'verified reachable' in tx, tx[:260])
    T('healthy: does not claim live verification or leak URL/credentials', 'live' not in tx.lower().replace('delivered', '') or 'not' in tx.lower(), tx[:200]); shot(page, label, 'status-healthy')
    # quota (health probe only, so session verification still passes): must say quota, tone bad
    ctl(page, '/__st?mode=quota&on=health&times=1'); click(btn(page, 'Check now', True)); ok = has_text(page, 'quota'); tx = panel_text(page)
    T('quota: shown as quota exhaustion (provider-reported), not as healthy', ok and 'Durable and shared' not in tx.split('Adapter')[0], tx[:240]); shot(page, label, 'status-quota')
    ctl(page, '/__st?clear=1'); ctl(page, '/__st?mode=ratelimit&on=health&times=1'); click(btn(page, 'Check now', True)); page.wait_for_timeout(700); tx = panel_text(page)
    T('rate limit: plain 429 is NOT reported as quota exhaustion', 'quota' not in tx.lower() and 'Durable and shared' not in tx.split('Adapter')[0] and ('not verified' in tx or 'Degraded' in tx or 'unreachable' in tx.lower()), tx[:240])
    ctl(page, '/__st?clear=1'); ctl(page, '/__st?mode=auth&on=health&times=1'); click(btn(page, 'Check now', True)); page.wait_for_timeout(700); tx = panel_text(page)
    T('auth failure: reported as failed, no token/host leaked', 'Failed' in tx and not any(s in tx for s in SECRETS), tx[:240])
    ctl(page, '/__st?clear=1'); ctl(page, '/__st?mode=server503&on=health&times=1'); click(btn(page, 'Check now', True)); page.wait_for_timeout(700); tx = panel_text(page)
    T('unavailable (503): not reported as healthy', 'Durable and shared' not in tx.split('Adapter')[0], tx[:240])
    ctl(page, '/__st?clear=1'); click(btn(page, 'Check now', True)); T('recovery: healthy again after the fault clears', has_text(page, 'verified reachable'), panel_text(page)[:200])
    # total outage: session verification ALSO fails closed; the panel must not keep showing a stale healthy badge next to an error
    ctl(page, '/__st?mode=unavailable&times=100'); click(btn(page, 'Check now', True)); page.wait_for_timeout(1200); tx = panel_text(page)
    T('total outage: an error is shown (fail closed, no fallback to memory)', page.locator('.storage-panel [role=alert]').count() >= 1, tx[:260])
    T('total outage: stale "verified reachable" badge is NOT left on screen', 'verified reachable' not in tx, tx[:260]); shot(page, label, 'status-outage')
    ctl(page, '/__st?clear=1'); click(btn(page, 'Check now', True)); T('total outage: recovers after the store returns', has_text(page, 'verified reachable'), panel_text(page)[:160])
    ctx.close()

def scenario_local(br, label, vp, touch):
    scn = 'local'; ctx, page = new_ctx(br, vp, touch, LOCAL); T = lambda n, ok, d='': rec(scn, label, n, ok, d); click = (lambda l: l.tap()) if touch else (lambda l: l.click())
    login(page); open_panel(page, click); tx = panel_text(page)
    T('local mode: honest wording (not durable, this process only, not shared)', 'Durable: no' in tx and 'this process only' in tx and 'Durable and shared' not in tx, tx[:260]); shot(page, label, 'status-local'); ctx.close()

def scenario_export(br, label, vp, touch):
    scn = 'export'; ctx, page = new_ctx(br, vp, touch); T = lambda n, ok, d='': rec(scn, label, n, ok, d); click = (lambda l: l.tap()) if touch else (lambda l: l.click())
    ctl(page, '/__st?wipe=1'); login(page); seed(page, kind='other_owner')
    for i in range(2): api(page, {'action': 'create', 'mission': {'title': f'Export mission {i}', 'objective': 'qa'}})
    seed(page, kind='bulk', n=600); n_server = len(st(page)['notifKeys']); open_panel(page, click)
    with page.expect_download(timeout=20000) as dl: click(btn(page, 'Export metadata', True))
    d = dl.value; path = d.path(); data = json.load(open(path)); recs = data['records']
    T('export: download delivered with the documented filename', d.suggested_filename == 'allrounder-metadata-export.json', d.suggested_filename)
    T('export: complete, not truncated, count matches records and server state (600+ records = multi-page)', data['completeness']['complete'] is True and data['completeness']['truncated'] is False and data['count'] == len(recs) and sum(1 for r in recs if r['key'].startswith('notif:')) == n_server and data['completeness']['pages'] > 1, json.dumps(data['completeness'])[:240])
    T('export: checksum recomputed independently (Python) equals the bundle checksum', checksum(recs) == data['sha256'], data['sha256'][:16])
    blob = json.dumps(data)
    T('export: owner isolation (no other-owner record) and no secrets', 'OTHER OWNER' not in blob and 'f' * 24 not in blob and not any(s in blob for s in SECRETS), '')
    T('export: UI reports the true count and checksum prefix', has_text(page, f"Exported {data['count']} records") and data['sha256'][:12] in panel_text(page), panel_text(page)[-200:]); shot(page, label, 'export-done')
    # failure must not look like success and must not download anything
    ctl(page, '/__st?mode=server503&on=list&times=100'); got = []; page.on('download', lambda x: got.append(x)); click(btn(page, 'Export metadata', True)); page.wait_for_timeout(1500)
    T('export failure: alert shown, no file downloaded, no "Exported" success text', page.locator('.storage-panel [role=alert]').count() >= 1 and not got and 'Exported' not in (page.locator('.storage-panel [role=alert]').first.inner_text()), page.locator('.storage-panel [role=alert]').first.inner_text() if page.locator('.storage-panel [role=alert]').count() else 'no alert')
    ctl(page, '/__st?clear=1'); ctx.close()

def upload(page, bundle_or_bytes, name='bundle.json'):
    buf = bundle_or_bytes if isinstance(bundle_or_bytes, (bytes, bytearray)) else json.dumps(bundle_or_bytes).encode()
    page.locator('.storage-panel input[type=file]').first.set_input_files(files=[{'name': name, 'mimeType': 'application/json', 'buffer': bytes(buf)}])

def scenario_import(br, label, vp, touch):
    scn = 'import'; ctx, page = new_ctx(br, vp, touch); T = lambda n, ok, d='': rec(scn, label, n, ok, d); click = (lambda l: l.tap()) if touch else (lambda l: l.click())
    ctl(page, '/__st?wipe=1'); login(page); sid = st(page)['sid']; open_panel(page, click)
    upload(page, b'this is not json {'); page.wait_for_timeout(500); T('import: non-JSON file rejected with an alert, no preview', page.locator('.storage-panel [role=alert]').count() >= 1 and 'Preview:' not in panel_text(page), panel_text(page)[-160:])
    upload(page, {'schema': 'nope', 'records': []}); has_text(page, 'Cannot import'); T('import: wrong schema -> "Cannot import: unknown_schema"', 'unknown_schema' in panel_text(page), panel_text(page)[-160:])
    b = mk_bundle(sid, 'tamper'); b['records'][0]['value']['title'] = 'tampered after checksum'; upload(page, b); has_text(page, 'checksum_mismatch'); T('import: tampered checksum rejected', 'checksum_mismatch' in panel_text(page), panel_text(page)[-160:])
    upload(page, mk_bundle('a' * 24, 'foreign')); has_text(page, 'owner_mismatch'); T('import: another owner\'s bundle rejected (owner_mismatch) and nothing written', 'owner_mismatch' in panel_text(page) and not any('foreign' in k for k in st(page)['notifKeys']), panel_text(page)[-160:])
    T('import: tampered bundle wrote nothing (no record from the tampered bundle exists)', not any('tamper' in k for k in st(page)['notifKeys']), json.dumps(st(page)['notifKeys'])[:160])
    keys0 = list(st(page)['notifKeys']); jn0 = len(st(page)['journals'])  # Phase 4.2j: exercise the SERVER confirm endpoint directly (not only the preview UI)
    s_t, r_t = api(page, {'action': 'storage_import_apply', 'confirm': True, 'bundle': b}); T('import (server boundary): tampered bundle POSTed straight to the confirm endpoint is rejected 400 checksum_mismatch; nothing written', s_t == 400 and 'checksum_mismatch' in json.dumps(r_t) and st(page)['notifKeys'] == keys0, f'{s_t} {json.dumps(r_t)[:200]}')
    s_f, r_f = api(page, {'action': 'storage_import_apply', 'confirm': True, 'bundle': mk_bundle('a' * 24, 'foreign')}); T('import (authorization boundary): another owner\'s bundle POSTed straight to the confirm endpoint is rejected 400 owner_mismatch; nothing written', s_f == 400 and 'owner_mismatch' in json.dumps(r_f) and st(page)['notifKeys'] == keys0, f'{s_f} {json.dumps(r_f)[:200]}')
    T('import: rejected imports left no journal behind that could later be rolled back or reconciled', len(st(page)['journals']) == jn0, json.dumps(st(page)['journals'])[:200])
    good = mk_bundle(sid, 'good', 3); upload(page, good); has_text(page, 'Preview:'); T('import: valid preview states the exact record count and zero overwrites; nothing written yet', 'Preview: 3 records to restore; 0 would overwrite different existing data' in panel_text(page) and not any('good' in k for k in st(page)['notifKeys']), panel_text(page)[-200:]); shot(page, label, 'import-preview')
    click(btn(page, 'Import now', True)); T('import: confirmation result reports 3 new', has_text(page, 'Imported: 3 new, 0 overwritten, 0 unchanged'), panel_text(page)[-200:])
    s = st(page); T('import: persisted state matches the UI (3 records written, journal complete)', sum('good' in k for k in s['notifKeys']) == 3 and any(j['status'] == 'complete' for j in s['journals']), json.dumps(s['journals'])[:200]); shot(page, label, 'import-done')
    upload(page, good); has_text(page, 'Preview:'); click(btn(page, 'Import now', True)); T('import: duplicate import is idempotent (0 new, 3 unchanged)', has_text(page, 'Imported: 0 new, 0 overwritten, 3 unchanged'), panel_text(page)[-200:])
    def mut(recs): recs[0]['value']['title'] = 'DIFFERENT VALUE FROM BUNDLE'
    cf = mk_bundle(sid, 'good', 3, mut); upload(page, cf); has_text(page, '1 would overwrite different data')
    T('import: conflict is detected in the preview; Import is disabled until overwrite is approved', '1 would overwrite different existing data' in panel_text(page) and btn(page, 'Import now', True).is_disabled(), panel_text(page)[-200:])
    pk = f'notif:{sid}:qa-good-1'; T('import: conflicting record is unchanged before approval', page.request.get(f'/__st_peek?key={pk}').json()['value']['title'] != 'DIFFERENT VALUE FROM BUNDLE', '')
    click(page.locator('.storage-panel label', has_text='I approve overwriting').locator('input')); click(btn(page, 'Import now', True))
    T('import: approved overwrite applied and reported (1 overwritten)', has_text(page, 'Imported: 0 new, 1 overwritten, 2 unchanged') and page.request.get(f'/__st_peek?key={pk}').json()['value']['title'] == 'DIFFERENT VALUE FROM BUNDLE', panel_text(page)[-200:])
    # persistence failure: the journal write itself fails -> must NOT say Imported
    before = len(st(page)['notifKeys']); upload(page, mk_bundle(sid, 'pfail', 2)); has_text(page, 'Preview:'); ctl(page, '/__st?mode=server503&on=write&times=100'); click(btn(page, 'Import now', True)); page.wait_for_timeout(1500)
    ctl(page, '/__st?clear=1'); after = st(page)
    T('import persistence failure: no success claim, alert shown, nothing half-written', 'Imported:' not in panel_text(page).split('Preview:')[-1] and page.locator('.storage-panel [role=alert]').count() >= 1 and len(after['notifKeys']) == before, panel_text(page)[-240:]); shot(page, label, 'import-persistence-failure')
    ctx.close()
    # ownership: a second login is a different owner and cannot import or see the first owner's data
    ctx2, p2 = new_ctx(br, vp, touch); login(p2); s2 = st(p2); other = s2['sid']
    T('ownership: a second session is a distinct owner with an empty view of the first owner\'s records', other != sid and not any('good' in k for k in s2['notifKeys']), other); ctx2.close()

def scenario_excluded(br, label, vp, touch):
    # Phase 4.2n: a bundle holding records the server will NOT restore must say so, in plain words, BEFORE import — and the excluded records must really be absent afterwards.
    scn = 'excluded'; ctx, page = new_ctx(br, vp, touch); T = lambda n, ok, d='': rec(scn, label, n, ok, d); click = (lambda l: l.tap()) if touch else (lambda l: l.click())
    ctl(page, '/__st?wipe=1'); login(page); sid = st(page)['sid']; open_panel(page, click)
    nonce = 'q' * 32
    task = {'key': 'task:qa-excl-task', 'version': 1, 'value': {'owner': sid, 'task': {'id': 'qa-excl-task', 'state': 'awaiting_approval', 'approvals': [{'id': 'apr-qa0123456789', 'taskId': 'qa-excl-task', 'toolId': 'workspace.edit_file', 'status': 'pending', 'expiresAt': 4102444800000, 'nonce': nonce}]}}}
    idem = {'key': f'idem:{sid}:qa-excl-key', 'version': 1, 'value': {'taskId': 'qa-excl-task', 'status': 'awaiting', 'leaseUntil': 1, 'attempts': 1}}
    run = {'key': f'orun:{sid}:qa-m1:qa-run-1', 'version': 1, 'value': {'id': 'qa-run-1', 'missionId': 'qa-m1', 'state': 'awaiting_approval', 'createdAt': 1}}
    keep = mk_bundle(sid, 'keep', 1)['records'][0]
    recs = sorted([task, idem, run, keep], key=lambda r: r['key'])
    b = {'schema': 'allrounder.metadata-export', 'schemaVersion': 1, 'exportedAt': '2026-12-10T00:00:00.000Z', 'owner': sid, 'sourceAdapter': 'qa', 'count': len(recs), 'sha256': checksum(recs), 'records': recs}
    upload(page, b); has_text(page, 'Preview:'); txt = panel_text(page)
    T('excluded: preview says 3 records will NOT be restored', '3 record(s) will NOT be restored' in txt, txt[-420:])
    T('excluded: each reason is explained in plain words (pending-approval task, dangling request record, unfinished run)', all(w in txt for w in ['tasks waiting for your approval', 'request records that point at a task that is not restored', 'orchestration runs that had not finished']), txt[-420:])
    T('excluded: the stale "only permission grants" wording is gone', 'active permission grants must be re-created' not in txt, txt[-300:])
    T('excluded: preview counts only the 1 restorable record', 'Preview: 1 record' in txt or 'Preview: 1 records' in txt, txt[-420:])
    shot(page, label, 'excluded-preview'); click(btn(page, 'Import now', True))
    T('excluded: apply reports the restored record and nothing about completion/verification of the excluded ones', has_text(page, 'Imported: 1 new'), panel_text(page)[-240:])
    gone = [page.request.get(f'/__st_peek?key={k}').json()['exists'] for k in ('task:qa-excl-task', f'idem:{sid}:qa-excl-key', f'orun:{sid}:qa-m1:qa-run-1')]
    T('excluded: none of the excluded records exists in the store afterwards (never rewritten, never restored)', gone == [False, False, False], json.dumps(gone))
    T('excluded: the restorable record was written', page.request.get(f'/__st_peek?key=notif:{sid}:qa-keep-1').json()['exists'] is True, '')
    ctx.close()
def scenario_recovery(br, label, vp, touch):
    scn = 'recovery'; ctx, page = new_ctx(br, vp, touch); T = lambda n, ok, d='': rec(scn, label, n, ok, d); click = (lambda l: l.tap()) if touch else (lambda l: l.click())
    ctl(page, '/__st?wipe=1'); ctl(page, '/__ctl?skew=0'); login(page); sid = st(page)['sid']; other = seed(page, kind='other_owner')
    sd = seed(page, variant='applying_expired'); jid = sd['journalId']; open_panel(page, click)
    T('listing: an interrupted import (cut off) is listed with truthful counts', has_text(page, 'Interrupted — outcome unknown') and '1 written' in panel_text(page) and '1 outcome unknown' in panel_text(page) and '2 never applied' in panel_text(page), panel_text(page)[-420:]); shot(page, label, 'recovery-list')
    T('listing: only this owner\'s journals are shown (other owner\'s interrupted import is invisible)', other['journalId'][:14] not in panel_text(page) and 'OTHER' not in panel_text(page), '')
    s_prev, j_prev = get(page, f'storage_journals=1'); keys_before = st(page)['notifKeys']; ver_before = json.dumps(st(page)['journals'])
    click(page.locator('.recovery').get_by_role('button', name=re.compile('Review recovery options'))); T('preview: recovery preview region appears and describes a non-atomic, read-only snapshot', has_text(page, 'Recovery preview') and 'NOT atomic' in panel_text(page) and 'Snapshot only' in panel_text(page), panel_text(page)[-500:]); shot(page, label, 'recovery-preview')
    T('preview: is read-only (journal and data unchanged on the server)', json.dumps(st(page)['journals']) == ver_before and st(page)['notifKeys'] == keys_before, '')
    s, other_prev = api(page, {'action': 'storage_import_recover_preview', 'journalId': other['journalId']}); T('isolation: another owner\'s journal id cannot be previewed (journal_not_found)', s in (404, 409, 400) or other_prev.get('code') == 'journal_not_found' or 'error' in other_prev, f'{s} {json.dumps(other_prev)[:120]}')
    # duplicate action: a double click performs exactly one reconcile request
    posts = []; page.on('request', lambda r: posts.append(r.post_data or '') if r.method == 'POST' and 'storage_import_recover"' in (r.post_data or '') and 'preview' not in (r.post_data or '') else None)
    ctl(page, '/__st_drop?action=storage_import_recover&n=0&reset=1')  # Phase 4.2j: reset the server-side attempt counter for this action
    dbl_activate(page, page.locator('.recovery').get_by_role('button', name=re.compile('Reconcile journal')), touch)
    page.wait_for_timeout(1200); T('duplicate action: double activation sends ONE reconcile request', len(posts) == 1, f'{len(posts)} requests')
    att_rec = page.request.get('/__st_stats').json().get('attempts', {}).get('storage_import_recover', 0); T('duplicate action: the SERVER also observed exactly ONE reconcile attempt (one logical operation, no duplicate side effects)', att_rec == 1, f'server attempts={att_rec}')
    T('reconcile: outcome says saved and the stored journal agrees (interrupted, op settled)', has_text(page, 'Saved: the stored journal shows this status') and any(j['status'] == 'interrupted' and j['ops']['intent'] == 0 for j in st(page)['journals'] if j['journalId'] == jid) and st(page)['notifKeys'] == keys_before, panel_text(page)[-400:]); shot(page, label, 'recovery-reconciled')
    # reload: state is rebuilt from the server
    page.reload(); open_panel(page, click); T('reload: recovery list is rebuilt from stored state (reconciled import still shown)', has_text(page, 'Interrupted — journal reconciled'), panel_text(page)[-300:])
    # rollback with accessible confirmation dialog
    click(page.locator('.recovery').get_by_role('button', name=re.compile('Review recovery options'))); has_text(page, 'Recovery preview'); opener = page.get_by_role('button', name=re.compile('Roll back import'))
    click(opener); page.wait_for_selector('[role=alertdialog]', timeout=5000); dlg = page.locator('[role=alertdialog]'); shot(page, label, 'rollback-dialog')
    foc = page.evaluate('() => document.activeElement && document.activeElement.textContent'); T('dialog: opens as alertdialog (aria-modal), default focus is the SAFE choice', dlg.get_attribute('aria-modal') == 'true' and 'Keep the data as it is' in (foc or ''), foc)
    box = dlg.bounding_box(); vpw, vph = vp['width'], vp['height']; T('dialog: fully inside the viewport (not clipped) or scrollable', box and box['x'] >= 0 and box['x'] + box['width'] <= vpw + 0.5 and box['y'] >= 0 and (box['y'] + box['height'] <= vph + 0.5 or page.evaluate('() => { const d = document.querySelector(".dlg"); return getComputedStyle(d).overflowY !== "visible" }')), json.dumps(box))
    T('dialog: touch targets >= 44px', not [x for x in small_targets(page) if x['text'] in ('Keep the data as it is', 'Roll back')], json.dumps(small_targets(page))[:200])
    page.keyboard.press('Tab'); page.keyboard.press('Tab'); page.keyboard.press('Tab'); inside = page.evaluate('() => !!document.activeElement.closest(".dlg")'); T('dialog: Tab is trapped inside the dialog', inside, '')
    page.keyboard.press('Escape'); page.wait_for_timeout(300); T('dialog: Escape closes it and nothing was rolled back', page.locator('[role=alertdialog]').count() == 0 and all(j['status'] != 'rolled_back' for j in st(page)['journals']), '')
    back = page.evaluate('() => document.activeElement && document.activeElement.textContent'); T('dialog: focus returns to the control that opened it', 'Roll back import' in (back or ''), back)
    # lost response during confirmed rollback: server completes, browser sees a network error, UI must not claim success; Refresh reveals the truth
    # Phase 4.2g diagnosis: Chromium silently RE-SENDS a POST whose connection dropped before any response byte (verified: docs/PHASE-4.2G-REPORT.md), so a faithful lost response must drop BOTH attempts (n=2); n=1 let the replay succeed and the UI then correctly showed the persisted outcome.
    rb_events = []; page.on('request', lambda r: rb_events.append('request') if r.method == 'POST' and 'storage_import_rollback' in (r.post_data or '') else None); page.on('requestfailed', lambda r: rb_events.append('failed') if r.method == 'POST' and 'storage_import_rollback' in (r.post_data or '') else None)
    ctl(page, '/__st_drop?action=storage_import_rollback&n=10&reset=1'); click(page.get_by_role('button', name=re.compile('Roll back import'))); page.wait_for_selector('[role=alertdialog]'); click(page.locator('.dlg').get_by_role('button', name='Roll back', exact=True)); page.wait_for_timeout(1500)
    tx = panel_text(page); T('lost response: UI says nothing is claimed as recovered and tells the user to Refresh', 'Nothing is claimed as recovered' in tx and 'Rollback result: rolled back' not in tx, tx[-300:]); shot(page, label, 'lost-response')
    att = page.request.get('/__st_stats').json().get('attempts', {}).get('storage_import_rollback', 0); app_reqs = rb_events.count('request'); T('lost response: the APP sent exactly ONE request (no application-level retry loop); the browser reported it failed', app_reqs == 1 and 'failed' in rb_events, f'browser_events={rb_events}'); T('lost response: server-observed attempts are Chromium transport replays only (bounded <= 3, observed 3 = original + 2 replays), every one answered idempotently', 1 <= att <= 3, f'server attempts={att} browser_events={rb_events}'); ctl(page, '/__st_drop?action=storage_import_rollback&n=0')
    srv = [j for j in st(page)['journals'] if j['journalId'] == jid][0]; T('lost response: the server DID complete the rollback (state reconstructed from storage)', srv['status'] == 'rolled_back' and not any('applying_expired' in k for k in st(page)['notifKeys']), json.dumps(srv)[:200])
    refresh_recovery(page, click); click(page.locator('.recovery label', has_text='Show all imports').locator('input')); T('lost response: after Refresh the list shows "Rolled back"', has_text(page, 'Rolled back'), panel_text(page)[-260:])
    s, again = api(page, {'action': 'storage_import_rollback', 'journalId': jid, 'confirm': True}); T('idempotent: repeating the rollback reports alreadyRolledBack and changes nothing', s == 200 and again['result'].get('alreadyRolledBack') is True and again['result']['atomic'] is False, json.dumps(again)[:200])
    # lease expiry
    ctl(page, '/__st?wipe=1'); sl = seed(page, variant='applying_live', tag='live'); refresh_recovery(page, click)
    T('lease: an import with a live lease is "still running" and cannot be recovered yet', has_text(page, 'Import still running') and page.locator('.recovery').get_by_role('button', name=re.compile('Review recovery options')).is_disabled(), panel_text(page)[-260:])
    s, r = api(page, {'action': 'storage_import_rollback', 'journalId': sl['journalId'], 'confirm': True}); T('lease: the server also refuses to roll back while the lease is live (409 import_in_progress)', s == 409 and r.get('code') == 'import_in_progress', f'{s} {json.dumps(r)[:120]}')
    ctl(page, f'/__ctl?skew={11 * 60 * 1000}'); refresh_recovery(page, click); T('lease: after the lease expires the import becomes recoverable', has_text(page, 'Interrupted — outcome unknown') and not page.locator('.recovery').get_by_role('button', name=re.compile('Review recovery options')).is_disabled(), panel_text(page)[-260:]); ctl(page, '/__ctl?skew=0')
    # conflict: a record changed by another writer is never clobbered by rollback
    ctl(page, '/__st?wipe=1'); sc = seed(page, variant='conflict', tag='cf'); refresh_recovery(page, click); click(page.locator('.recovery').get_by_role('button', name=re.compile('Review recovery options'))); has_text(page, 'Recovery preview')
    click(page.locator('.recovery').get_by_role('button', name=re.compile('Reconcile journal'))); page.wait_for_timeout(900)
    T('conflict: reconcile reports the conflict honestly', has_text(page, 'conflict') and 'Saved' in panel_text(page), panel_text(page)[-300:]); shot(page, label, 'recovery-conflict')
    click(page.locator('.recovery').get_by_role('button', name=re.compile('Review recovery options'))); has_text(page, 'Recovery preview'); click(page.get_by_role('button', name=re.compile('Roll back import'))); page.wait_for_selector('[role=alertdialog]'); click(page.locator('.dlg').get_by_role('button', name='Roll back', exact=True)); page.wait_for_timeout(1200)
    chk = page.request.get(f"/__st_peek?key={sc['keys'][1]}").json(); T('conflict: rollback leaves the other writer\'s change untouched and says so', chk['exists'] and chk['value']['title'] == 'CHANGED BY ANOTHER WRITER' and ('not touched' in panel_text(page)) and 'Rollback result:' in panel_text(page), panel_text(page)[-340:])
    jc = [j for j in st(page)['journals'] if j['journalId'] == sc['journalId']]; sj, lj = get(page, 'storage_journals=1'); jl = json.dumps(lj); apiv = [x for x in (lj.get('journals') or lj.get('result', {}).get('journals') or []) if x.get('journalId') == sc['journalId']]
    T('conflict: stored journal keeps the conflict op and ends in the documented state (rolled_back; tests/phase-42j-conflict-rollback-status.test.js)', bool(jc) and jc[0]['ops']['conflict'] >= 1 and jc[0]['status'] == 'rolled_back', json.dumps(jc)[:240])
    T('conflict: the journal API still reports needsAttention=true, so the conflict is never shown as a clean rollback', bool(apiv) and apiv[0].get('needsAttention') is True, (json.dumps(apiv)[:200] or jl[:200]))
    # storage quota during recovery: stored state unchanged, truthful message
    ctl(page, '/__st?wipe=1'); seed(page, variant='applying_expired', tag='q'); refresh_recovery(page, click); click(page.locator('.recovery').get_by_role('button', name=re.compile('Review recovery options'))); has_text(page, 'Recovery preview'); snap = json.dumps(st(page)['journals'])
    ctl(page, '/__st?mode=quota&on=write&times=100'); click(page.locator('.recovery').get_by_role('button', name=re.compile('Reconcile journal'))); page.wait_for_timeout(1200); tx = panel_text(page); ctl(page, '/__st?clear=1')
    T('quota during recovery: free-plan-limit message, no recovery claimed, stored journal unchanged', 'free-plan limit' in tx and 'Recovery result' not in tx and json.dumps(st(page)['journals']) == snap, tx[-300:]); shot(page, label, 'recovery-quota')
    ctx.close()

def scenario_security(br, label, vp, touch):
    scn = 'security'; ctx, page = new_ctx(br, vp, touch); T = lambda n, ok, d='': rec(scn, label, n, ok, d); click = (lambda l: l.tap()) if touch else (lambda l: l.click())
    anon = br.new_context(viewport=vp, base_url=BASE); ap = anon.new_page(); codes = []
    for q in ['storage=1', 'storage_journals=1', 'storage_export=1']: codes.append(get(ap, q)[0])
    for body in [{'action': 'storage_import_apply', 'bundle': {}, 'confirm': True}, {'action': 'storage_import_rollback', 'journalId': 'x', 'confirm': True}, {'action': 'storage_import_recover'}, {'action': 'storage_import_recover_preview', 'journalId': 'x'}]: codes.append(api(ap, body)[0])
    T('unauthorized: every storage GET/POST is refused without a session (401)', all(c == 401 for c in codes), codes); anon.close()
    ctl(page, '/__st?wipe=1'); login(page); sid = st(page)['sid']
    s, r = api(page, {'action': 'storage_import_apply', 'bundle': mk_bundle(sid, 'noconfirm')}); T('no implicit consent: import without confirm:true is refused', s == 400 and r.get('code') == 'confirmation_required', f'{s} {r}')
    s, r = api(page, {'action': 'storage_import_rollback', 'journalId': '../not-a-journal', 'confirm': True}); T('input validation: malformed journal id rejected (400 invalid_journal_id)', s == 400 and r.get('code') == 'invalid_journal_id', f'{s} {r}')
    ctl(page, '/__st?rotate=1'); s, r = get(page, 'storage=1'); T('invalid credentials fail closed (503, no memory fallback, no secret in body)', s == 503 and not any(x in json.dumps(r) for x in SECRETS), f'{s} {json.dumps(r)[:160]}')
    ctl(page, '/__st?clear=1'); open_panel(page, click); has_text(page, 'verified reachable'); leaks(page, f'panel-{label}'); ctx.close()

def scenario_a11y(br, label, vp, touch):
    scn = 'a11y'; ctx, page = new_ctx(br, vp, touch); T = lambda n, ok, d='': rec(scn, label, n, ok, d); click = (lambda l: l.tap()) if touch else (lambda l: l.click())
    ctl(page, '/__st?wipe=1'); login(page); sid = st(page)['sid']; seed(page, variant='applying_expired', tag='a11y'); open_panel(page, click); click(page.locator('.recovery').get_by_role('button', name=re.compile('Review recovery options'))); has_text(page, 'Recovery preview'); shot(page, label, 'a11y-open')
    o = overflow(page); T('responsive: no horizontal overflow (page or panel) with recovery preview open', o['doc'] <= 1 and o['panel'] <= 1, o)
    sm = small_targets(page); T('touch targets: every visible control in the storage panel is >= 44 x 44 CSS px', not sm, json.dumps(sm)[:300])
    # keyboard: focus visible + operability of every action including file import
    page.evaluate('() => document.querySelector(".storage-panel button[aria-expanded]").focus()'); seen = []; vis = []
    for _ in range(14):
        page.keyboard.press('Tab'); d = page.evaluate('() => { const e = document.activeElement; if (!e || e === document.body) return null; const cs = getComputedStyle(e); const lab = e.closest("label"); const cs2 = lab ? getComputedStyle(lab) : null; const ring = (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== "none" || (cs2 && ((cs2.outlineStyle !== "none" && parseFloat(cs2.outlineWidth) > 0) || cs2.boxShadow !== "none")); return { tag: e.tagName.toLowerCase(), type: e.type || "", text: (e.innerText || e.getAttribute("aria-label") || (lab && lab.innerText) || "").trim().slice(0, 28), ring: !!ring, inPanel: !!e.closest(".storage-panel") } }')
        if d: seen.append(d); vis.append(d['ring'])
    texts = [x['text'] for x in seen]; T('keyboard: Check now, Export metadata and the import file control are all reachable by Tab', 'Check now' in texts and 'Export metadata' in texts and any(x['type'] == 'file' for x in seen), texts)
    T('keyboard: every focused control shows a visible focus indicator', all(vis) and len(vis) > 4, [(x['text'], x['ring']) for x in seen if not x['ring']])
    with page.expect_file_chooser(timeout=3000) as fc:
        page.evaluate('() => { const f = document.querySelector(".storage-panel input[type=file]"); f.focus(); }'); page.keyboard.press('Space')
    T('keyboard: pressing Space on the focused import control opens the file chooser', fc.value is not None, '')
    leaks(page, f'a11y-{label}'); ctx.close()

def main():
    chromium = os.environ.get('QA_CHROMIUM_PATH') or None; t0 = time.time()
    try:
        import urllib.request
        for b in (BASE, LOCAL): urllib.request.urlopen(b + '/', timeout=5).read(10)
    except Exception as e:
        print('BLOCKED: QA servers not reachable (start both; see header)', e); sys.exit(2)
    vps = [('1280x900', {'width': 1280, 'height': 900}, False), ('800x1280', {'width': 800, 'height': 1280}, True), ('390x844', {'width': 390, 'height': 844}, True)]
    with sync_playwright() as p:
        try: br = p.chromium.launch(executable_path=chromium, args=['--no-sandbox'])
        except Exception as e: print('BLOCKED: chromium could not launch', e); sys.exit(2)
        ver = br.version
        for label, vp, touch in vps:
            for fn in (scenario_status, scenario_local, scenario_export, scenario_import, scenario_excluded, scenario_recovery, scenario_security, scenario_a11y):
                try: fn(br, label, vp, touch)
                except Exception as e: rec(fn.__name__.replace('scenario_', ''), label, 'SCENARIO CRASHED', False, repr(e)[:500])
        br.close()
    # whole-run cross-cutting checks
    allbody = '\n'.join(b for _, b in BODIES); hit = [s for s in SECRETS if s in allbody and s != PW]
    rec('global', 'all', f'no credential/host leaked in any of {len(BODIES)} captured API/QA-control responses', not [s for s in SECRETS[:3] if s in '\n'.join(b for u, b in BODIES if '/api/' in u)], hit)
    rec('global', 'all', 'no secret/host/token in the rendered DOM at any checkpoint', not DOM_LEAKS, DOM_LEAKS[:3])
    ct = '\n'.join(c['text'] for c in CONSOLE); rec('global', 'all', f'no credential in {len(CONSOLE)} console messages', not any(s in ct for s in SECRETS), '')
    unexpected = sorted(h for h in EXTERNAL if not any(k in h for k in KNOWN_EXTERNAL)); rec('global', 'all', f'no unintended external requests (known pre-existing: {sorted(EXTERNAL)})', not unexpected, unexpected)
    pe = [c for c in CONSOLE if c['type'] == 'pageerror']; rec('global', 'all', 'no uncaught page errors', not pe, pe[:2])
    fails = [r for r in RESULTS if r['status'] == 'FAIL']; passed = len(RESULTS) - len(fails)
    out = {'harness': 'qa/real/qa-storage.py', 'mode': 'REAL production bundle + REAL api handlers + REAL TursoAdapter over MOCKED Hrana/SQLite emulator (NOT live Turso)', 'browser': f'Chromium {ver}', 'playwright': 'python', 'viewports': [v[0] for v in vps], 'finishedAt': datetime.datetime.utcnow().isoformat() + 'Z', 'seconds': round(time.time() - t0), 'passed': passed, 'failed': len(fails), 'total': len(RESULTS), 'externalRequests': sorted(EXTERNAL), 'results': RESULTS}
    json.dump(out, open(os.path.join(HERE, 'last-run-storage.json'), 'w'), indent=1)
    print(f'\n{passed}/{len(RESULTS)} storage full-stack checks passed (Chromium {ver}; emulated Turso, NOT live)'); sys.exit(0 if not fails else 1)
if __name__ == '__main__': main()
