#!/usr/bin/env python3
"""Phase 4.2j: keyboard-focus visibility of the agent-form controls against the REAL production bundle (dist/), 3 viewports.
Start `node qa/real/server.mjs` (port 4178, loopback, mock upstream) first. Exit 0 = all pass, 1 = failure, 2 = BLOCKED.
`--negative-control` strips the `:focus-visible` rules from the served CSS and EXPECTS the check to fail (proves the check can fail)."""
import os, re, sys, json
from playwright.sync_api import sync_playwright
BASE = os.environ.get('QA_LOCAL_URL', 'http://127.0.0.1:4178'); PW = 'qa-password-123'; NEG = '--negative-control' in sys.argv
VPS = [('1280x900', {'width': 1280, 'height': 900}), ('800x1280', {'width': 800, 'height': 1280}), ('390x844', {'width': 390, 'height': 844})]
JS = """() => { const e = document.activeElement; if (!e || e === document.body) return null; const cs = getComputedStyle(e);
  return { tag: e.tagName, type: e.type || '', matchesFocusVisible: e.matches(':focus-visible'), outlineStyle: cs.outlineStyle, outlineWidth: parseFloat(cs.outlineWidth) || 0, outlineColor: cs.outlineColor, boxShadow: cs.boxShadow, inAgentForm: !!e.closest('.agent-form') } }"""
results = []
def rec(vp, name, ok, detail=''): results.append({'viewport': vp, 'check': name, 'ok': bool(ok), 'detail': str(detail)[:300]}); print('PASS' if ok else 'FAIL', f'[{vp}]', name, '' if ok else str(detail)[:300])
def main():
    try:
        import urllib.request; urllib.request.urlopen(BASE + '/', timeout=5).read(10)
    except Exception as e: print('BLOCKED: QA server not reachable', e); return 2
    with sync_playwright() as p:
        br = p.chromium.launch(args=['--no-sandbox'])
        for label, vp in VPS:
            ctx = br.new_context(viewport=vp, base_url=BASE); page = ctx.new_page()
            if NEG:
                def strip(route):
                    resp = route.fetch(); body = resp.text(); body = re.sub(r'[^{}]*:focus-visible[^{}]*\{[^}]*\}', '', body); route.fulfill(response=resp, body=body)
                page.route('**/*.css', strip)
            page.goto('/'); page.fill('input[type="password"]', PW); page.keyboard.press('Enter'); page.wait_for_selector('text=CORE Agents', state='attached', timeout=15000)
            page.evaluate("() => { const b = [...document.querySelectorAll('button.mission-nav')].find(x => /Mission/i.test(x.textContent)); if (b) b.click(); }"); page.wait_for_selector('.agent-form', state='attached', timeout=15000)  # the agent form lives in the Mission Control view
            page.locator('.agent-form input').first.scroll_into_view_if_needed()
            # reach the first agent-form control by KEYBOARD so :focus-visible genuinely applies (a mouse click would not prove it)
            page.evaluate("() => { const f = document.querySelector('.agent-form'); const prev = document.createElement('button'); prev.id='__qa_anchor'; prev.textContent='x'; f.parentNode.insertBefore(prev, f); prev.focus(); }")
            seen = []
            for _ in range(8):
                page.keyboard.press('Tab'); d = page.evaluate(JS)
                if d and d['inAgentForm'] and d['tag'] in ('INPUT', 'TEXTAREA', 'SELECT') and d['type'] != 'file': seen.append(d)
                if len(seen) >= 2: break
            rec(label, 'keyboard Tab reaches at least the goal input and the data textarea of the agent form', len(seen) >= 2, [(s['tag']) for s in seen])
            for s in seen:
                ring = s['matchesFocusVisible'] and s['outlineStyle'] != 'none' and s['outlineWidth'] >= 2
                rec(label, f"{s['tag'].lower()} shows a >=2px outline when keyboard-focused (:focus-visible)", ring, json.dumps({k: s[k] for k in ('outlineStyle', 'outlineWidth', 'outlineColor', 'matchesFocusVisible')}))
            ctx.close()
        br.close()
    failed = [r for r in results if not r['ok']]
    if NEG:
        print(f"NEGATIVE CONTROL: {len(failed)} check(s) failed as expected" if failed else 'NEGATIVE CONTROL FAILED: the check cannot detect a missing focus ring'); return 0 if failed else 1
    print(f"{len(results) - len(failed)}/{len(results)} agent-form focus checks passed"); return 1 if failed else 0
if __name__ == '__main__': sys.exit(main())
