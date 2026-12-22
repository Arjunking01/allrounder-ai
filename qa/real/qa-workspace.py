# Real-browser QA of the Mission Control workspace (Chromium via Playwright for Python) against qa/real/server.mjs (real bundle + real api handlers, mock provider, fake credentials, loopback only).
# Usage: node qa/real/server.mjs &  then  python3 qa/real/qa-workspace.py   (exit 0 all pass, 1 any fail, 2 blocked). Physical Android tablet: NOT TESTED.
import sys, io, zipfile, hashlib, json, os
try:
    from playwright.sync_api import sync_playwright
except Exception as e:
    print('BLOCKED: playwright for python unavailable', e); sys.exit(2)
BASE = os.environ.get('QA_BASE_URL', 'http://127.0.0.1:4178')
def mkzip(extra=None):
    b = io.BytesIO()
    with zipfile.ZipFile(b, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('package.json', json.dumps({'name': 'demo', 'scripts': {'test': 'node --test'}, 'dependencies': {'react': '18'}}))
        z.writestr('package-lock.json', '{}'); z.writestr('README.md', '# demo'); z.writestr('src/a.js', 'export const a = 1;\n'); z.writestr('src/b.js', 'export const b = 2;\n'); z.writestr('.env', 'SECRET=1'); z.writestr('node_modules/x/i.js', 'x')
        for k, v in (extra or {}).items(): z.writestr(k, v)
    return b.getvalue()
ZIP = mkzip(); ZSHA = hashlib.sha256(ZIP).hexdigest()
res = []
def rec(label, name, ok, d=''):
    res.append(ok); print(('PASS' if ok else 'FAIL'), f'[{label}]', name, d)
def run(label, vp, touch):
    with sync_playwright() as p:
        br = p.chromium.launch(executable_path=os.environ.get('QA_CHROMIUM_PATH') or None, args=['--no-sandbox']); ctx = br.new_context(viewport=vp, has_touch=touch, base_url=BASE, accept_downloads=True); page = ctx.new_page(); errs = []
        page.on('pageerror', lambda e: errs.append(str(e))); page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        T = lambda n, ok, d='': rec(label, n, ok, d); click = (lambda loc: loc.tap()) if touch else (lambda loc: loc.click())
        try:
            page.goto('/'); page.fill('input[type="password"]', 'qa-password-123'); page.keyboard.press('Enter'); page.wait_for_selector('text=CORE Agents', state='attached', timeout=10000)
            if page.locator('.topbar .mobile-only').first.is_visible(): click(page.locator('.topbar .mobile-only').first)
            click(page.locator('text=Mission Control').first); page.wait_for_selector('text=Server missions', timeout=8000); T('Mission Control opens, server missions shell renders', True)
            click(page.get_by_role('button', name='New server mission')); T('create form replaces window.prompt', page.get_by_role('form', name='New mission').is_visible())
            page.get_by_label('Mission title').fill('QA workspace mission'); page.get_by_label('Objective (optional)').fill('Tidy src'); click(page.get_by_role('button', name='Create mission')); page.wait_for_selector('.mission-card:has-text("QA workspace mission")', timeout=8000); T('mission created and listed', True)
            mid = page.request.get('/api/missions').json()['missions'][0]['id']
            good = page.request.post('/__seed', data=json.dumps({'changes': [{'file': 'src/a.js', 'summary': 'set a', 'content': 'export const a = 427;\n'}, {'file': 'src/new.js', 'summary': 'new', 'content': 'export const n = 1;\n'}, {'file': 'src/b.js', 'summary': 'outside scope', 'content': 'x'}, {'file': 'src/a.js', 'summary': 'dup', 'content': 'dup'}]})).json()['id']
            diffonly = page.request.post('/__seed', data=json.dumps({'changes': [{'file': 'src/a.js', 'summary': 'diff', 'diff': '+x'}]})).json()['id']
            for t in (good, diffonly): page.request.post('/api/missions', data=json.dumps({'action': 'link_task', 'id': mid, 'taskId': t}), headers={'content-type': 'application/json'})
            page.reload(); page.wait_for_selector('text=CORE Agents', state='attached', timeout=10000)
            if page.locator('.topbar .mobile-only').first.is_visible(): click(page.locator('.topbar .mobile-only').first)
            click(page.locator('text=Mission Control').first); page.wait_for_selector('.mission-card:has-text("QA workspace mission")', timeout=8000)
            card = page.locator('.mission-card', has_text='QA workspace mission').first; click(card.get_by_role('button', name='Open workspace')); page.wait_for_selector('.ws-panel', timeout=5000); T('workspace opens', True)
            try: page.wait_for_function("() => (document.querySelector('.ws-panel')?.innerText || '').includes('not globally durable')", timeout=6000); banner_ok = True  # 4.2o: the banner arrives after an async storage-status fetch; wait for it (same assertion, no longer racy)
            except Exception: banner_ok = False
            T('storage honesty banner shown', banner_ok)
            ws = page.locator('.ws-panel'); fi = ws.locator('input[type=file]')
            fi.set_input_files({'name': 'notes.txt', 'mimeType': 'text/plain', 'buffer': b'hello'}); page.wait_for_selector('[role=alert]:has-text(".zip")', timeout=3000); T('non-ZIP rejected with clear error', True)
            fi.set_input_files({'name': 'big.zip', 'mimeType': 'application/zip', 'buffer': b'0' * (3 * 1024 * 1024 + 10)}); page.wait_for_selector('[role=alert]:has-text("not built")', timeout=5000); T('oversized ZIP rejected before upload', True)
            T('upload button disabled with no valid file', ws.get_by_role('button', name='Inspect and store').is_disabled())
            fi.set_input_files({'name': 'demo.zip', 'mimeType': 'application/zip', 'buffer': ZIP}); page.wait_for_selector(f'code:has-text("{ZSHA[:16]}")', timeout=8000); T('client SHA-256 shown and correct', True)
            click(ws.get_by_role('button', name='Inspect and store')); page.wait_for_selector('text=checksum verified after write', timeout=8000); T('inspect + store succeeds (not executed)', True)
            T('stored input listed with checksum prefix', ZSHA[:12] in ws.inner_text())
            click(ws.get_by_role('button', name='Create working copy')); page.wait_for_selector('text=Working copy created', timeout=8000); T('working copy created', True)
            page.wait_for_selector('summary:has-text("Excluded or rejected")'); ws.locator('summary:has-text("Excluded or rejected")').click(); txt = ws.inner_text(); T('exclusions shown with safe reasons (.env, node_modules)', 'credential-type filename' in txt and 'dependency/build output' in txt)
            ws.locator('summary:has-text("Files (")').click(); click(ws.get_by_role('button', name='Open src/a.js')); page.wait_for_selector('textarea.ws-editor', timeout=5000); ed = ws.locator('textarea.ws-editor')
            T('editor read-only without an approved plan', ed.get_attribute('readonly') is not None and ws.get_by_role('button', name='Save change').is_disabled())
            ws.get_by_label('Plan summary').fill('Reject me'); ws.get_by_label('Allowed scope', exact=False).fill('src/b.js'); click(ws.get_by_role('button', name='Submit plan for approval')); page.wait_for_selector('[aria-label="Plan awaiting approval"]', timeout=5000); click(ws.get_by_role('button', name='Reject')); page.wait_for_selector('text=No approved plan', timeout=5000); T('plan rejection keeps editing locked', True)
            ws.get_by_label('Plan summary').fill('Tidy a.js'); ws.get_by_label('Allowed scope', exact=False).fill('src/a.js'); click(ws.get_by_role('button', name='Submit plan for approval')); page.wait_for_selector('[aria-label="Plan awaiting approval"]', timeout=5000); T('plan awaiting approval displays proposer and scope', 'proposed by you' in ws.inner_text() and 'src/a.js' in ws.inner_text())
            click(ws.get_by_role('button', name='Approve this plan')); page.wait_for_selector('text=Approved plan:', timeout=5000); ed = ws.locator('textarea.ws-editor'); page.wait_for_timeout(300); T('approved plan unlocks in-scope editor', ed.evaluate('e => e.readOnly') is False, repr(ed.get_attribute('readonly')))
            ed.fill('export const a = 42;\n'); click(ws.get_by_role('button', name='Save change')); page.wait_for_selector('text=Saved src/a.js', timeout=5000); T('scoped edit saved', True)

            # ---- F1 pipeline panel ----
            pp = ws.locator('fieldset:has(legend:has-text("Project pipeline"))'); click(pp.get_by_role('button', name='Show pipeline status')); page.wait_for_selector('[aria-label="Pipeline steps"] li', timeout=5000); pt = pp.inner_text()
            T('pipeline lists derived steps with honest statuses', 'BLOCKED' in pt and 'NOT_PERFORMED' in pt and 'Deterministic tests' in pt and 'Production deployment' in pt)
            T('pipeline recommends the next step', 'Next:' in pt)
            click(pp.get_by_role('button', name='Analyse project (static)')); page.wait_for_selector('[aria-label="Project analysis"]', timeout=5000); at = pp.inner_text(); T('analysis shows stack/tests/env names and unknowns, nothing executed', 'package manager: npm' in at and 'Not known:' in at and 'execution BLOCKED' in at)
            T('analysis flags sensitive excluded file (.env)', 'credential-like file' in at)
            T('pipeline panel no horizontal overflow', page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))
            # ---- 4b: CORE-generated contents (3.9L.1) ----
            core = ws.locator('fieldset:has(legend:has-text("4b"))'); T('4b panel visible with approved plan', core.is_visible())
            sel = core.get_by_label('CORE task', exact=False); T('4b lists linked CORE tasks in an accessible select', sel.count() == 1 and sel.locator('option').count() == 2)
            sel.select_option(diffonly); click(core.get_by_role('button', name='Preview CORE contents')); page.wait_for_selector('text=diff_only_not_applied', timeout=5000); T('diff-only task: nothing applicable, reason shown', core.get_by_role('button', name='Apply selected reviewed files').is_disabled())
            sel.select_option(good); click(core.get_by_role('button', name='Preview CORE contents')); page.wait_for_selector('text=sha256', timeout=5000); ct = core.inner_text()
            T('preview shows only the in-scope file as modify with checksum prefix', 'modify' in ct and 'src/a.js' in ct and 'sha256' in ct and 'Not applicable (3)' in ct, ct[:400].replace(chr(10),' | '))
            T('out-of-scope + duplicate rejections shown', 'out_of_scope' in ct and 'duplicate_path' in ct)
            T('provenance caveat shown (not correctness)', 'not that they are correct' in ct)
            for b in core.locator('input[type=checkbox]').all(): T('checkbox has accessible name', len(b.evaluate('e => (e.labels && e.labels[0] ? e.labels[0].innerText : "")').strip()) > 3)
            cb = core.locator('label:has-text("src/a.js") input'); cb.uncheck(); T('deselecting every file disables Apply', core.get_by_role('button', name='Apply selected reviewed files').is_disabled()); cb.check(); T('reselecting enables Apply', core.get_by_role('button', name='Apply selected reviewed files').is_enabled())
            click(core.get_by_role('button', name='Apply selected reviewed files')); page.wait_for_selector('text=Applied 1 file', timeout=6000)
            T('apply succeeds for the reviewed selection and says it is NOT verification', 'NOT verification' in page.locator('.ws-msg').first.inner_text())
            page.wait_for_timeout(300); click(core.get_by_role('button', name='Preview CORE contents')); page.wait_for_selector('text=unchanged', timeout=5000); T('re-preview after apply shows unchanged (duplicate-safe)', 'unchanged' in core.inner_text())
            T('4b no horizontal overflow', page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))
            ws.locator('summary:has-text("Files (")').click() if not ws.locator('.ws-files').is_visible() else None; click(ws.get_by_role('button', name='Open src/b.js')); page.wait_for_timeout(500); T('out-of-scope file is read-only', ws.locator('textarea.ws-editor').get_attribute('readonly') is not None)
            T('evidence says NOT independently reviewed + tests BLOCKED', 'NOT independently reviewed' in ws.inner_text() and 'BLOCKED' in ws.inner_text())
            ws.get_by_label('Your name (label only)').fill('QA human'); click(ws.get_by_role('button', name='Record my own review')); page.wait_for_selector('text=Human review by QA human', timeout=5000); T('human review labelled not independent', 'your account, not independent' in ws.inner_text() and 'Human review (your own account) PASSED' in ws.inner_text())
            click(ws.get_by_role('button', name='Package and verify release ZIP')); page.wait_for_selector('text=Release verified', timeout=10000); T('release packaged and verified (not deployed)', 'Not deployed' in ws.inner_text())
            rows = ws.locator('.ws-row:has-text("Manifest:"), .ws-row:has-text("Release ZIP:")'); T('release and manifest labelled correctly', rows.count() == 2 and 'Manifest: ' in ws.inner_text() and 'Release ZIP: ' in ws.inner_text())
            for kind, magic in (('Release ZIP:', 'zip'), ('Manifest:', 'json')):
                row = ws.locator(f'.ws-row:has-text("{kind}")').first
                with page.expect_download() as dl:
                    click(row.get_by_role('button', name='Download'))
                d = dl.value; path = d.path(); data = open(path, 'rb').read(); shown = row.locator('code').inner_text().replace('…', '')
                T(f'{kind} download: filename {d.suggested_filename}', d.suggested_filename.endswith('.zip' if magic == 'zip' else '.manifest.json'))
                T(f'{kind} bytes match displayed checksum', hashlib.sha256(data).hexdigest().startswith(shown))
                if magic == 'zip':
                    z = zipfile.ZipFile(io.BytesIO(data)); names = z.namelist(); T('ZIP is valid, excludes .env/node_modules, includes lockfile', z.testzip() is None and not any('.env' in n or 'node_modules' in n for n in names) and any(n.endswith('package-lock.json') for n in names)); T('ZIP contains the edited content', b'42' in z.read([n for n in names if n.endswith('src/a.js')][0]))
                else:
                    m = json.loads(data); T('manifest JSON: evidence + BLOCKED tests + hash matches', m['evidence']['statuses']['project_tests'] == 'BLOCKED' and m['evidence']['kind'] == 'human_review_passed_tests_blocked' and m['releaseStatus'] == 'verified')
            click(ws.get_by_role('button', name='Ask CORE for a plan')); page.wait_for_timeout(4000); msg = ws.locator('.ws-msg').first.inner_text() if ws.locator('.ws-msg').count() else ''; T('Ask CORE gives an honest outcome (plan created or explained state/error)', any(k in msg for k in ('Plan created from CORE task', 'No plan was created', 'plan_', 'CORE')), msg[:140])
            ov = page.evaluate('document.documentElement.scrollWidth - window.innerWidth'); T('no horizontal overflow', ov <= 1, f'overflow={ov}')
            small = page.evaluate('''() => [...document.querySelectorAll('.ws-panel button, .ws-panel select, .ws-panel input:not([type=file]), .ws-panel textarea')].filter(e => e.offsetParent).map(e => { const r = e.getBoundingClientRect(); return {t: (e.innerText || e.getAttribute('aria-label') || e.name || e.tagName).slice(0, 30), w: Math.round(r.width), h: Math.round(r.height)}; }).filter(x => x.h < 40 || x.w < 40)''')
            T('touch/click targets >= 40px in workspace', not small, json.dumps(small[:4]))
            unl = page.evaluate('''() => [...document.querySelectorAll('.ws-panel input, .ws-panel select, .ws-panel textarea')].filter(e => e.offsetParent && !(e.labels && e.labels.length) && !e.getAttribute('aria-label')).map(e => e.outerHTML.slice(0, 80))''')
            T('every form control has an accessible name', not unl, json.dumps(unl[:3]))
            T('status/alert live regions present', page.locator('.ws-panel [role=status], .ws-panel [role=alert]').count() >= 1)
            click(ws.get_by_role('button', name='Delete stored files for this mission…')); dlg = page.get_by_role('alertdialog', name='Confirm cleanup'); T('cleanup requires in-page confirmation dialog', dlg.is_visible()); click(dlg.get_by_role('button', name='Keep files')); T('cancel keeps files', ws.locator('.ws-row:has-text("Manifest:")').count() == 1)
            click(ws.get_by_role('button', name='Delete stored files for this mission…')); click(page.get_by_role('alertdialog', name='Confirm cleanup').get_by_role('button', name='Yes, delete')); page.wait_for_selector('text=were deleted', timeout=6000); T('confirmed cleanup deletes stored files', ws.locator('.ws-row:has-text("Manifest:")').count() == 0)
            page.keyboard.press('Tab'); T('keyboard focus lands on a visible element', page.evaluate('document.activeElement && document.activeElement !== document.body'))
            bad = [e for e in errs if not any(k in e for k in ('favicon', 'ERR_NAME_NOT_RESOLVED', 'status of 404', 'status of 503', 'status of 409', 'status of 422', 'status of 403', 'status of 400', 'status of 413', 'status of 401'))]; T('no unexpected console/page errors', not bad, ' | '.join(bad[:2]))
        except Exception as ex:
            rec(label, 'aborted', False, str(ex).split('\n')[0][:300]); page.screenshot(path=f'/tmp/qa-{label}.png')
        finally: br.close()
for label, vp, touch in (('1280x900', {'width': 1280, 'height': 900}, False), ('800x1280 tablet', {'width': 800, 'height': 1280}, True), ('390x844 phone', {'width': 390, 'height': 844}, True)): run(label, vp, touch)
print(f'\n{sum(res)}/{len(res)} checks passed'); sys.exit(0 if all(res) else 1)
