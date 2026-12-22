// Real-bundle browser QA (Chromium via Playwright) against qa/real/server.mjs. Prints PASS/FAIL per check. Physical Android tablet: NOT TESTED.
import { loadPlaywright, resolveChromium, resolveBaseUrl, touchTargetProbe, QaBlocked, MIN_TOUCH_TARGET_PX } from './config.mjs';
let chromium, exe, BASE; try { chromium = await loadPlaywright(); exe = resolveChromium(chromium); BASE = resolveBaseUrl(); const pre = await fetch(BASE + '/').catch(() => null); if (!pre || !pre.ok) throw new QaBlocked(`BLOCKED: QA server at ${BASE} is not serving the production bundle (status ${pre ? pre.status : 'unreachable'}). Run: npm ci && npm run build && node qa/real/server.mjs`); } catch (e) { console.error(e instanceof QaBlocked ? e.message : String(e)); console.error('BLOCKED: real-bundle browser QA did not run (0 checks executed).'); process.exit(2); }
const out = []; const rec = (n, ok, d = '') => { out.push({ n, ok }); console.log(ok ? 'PASS' : 'FAIL', n, d); };
for (const [label, vp] of [['1024x768', { width: 1024, height: 768 }], ['800x1280', { width: 800, height: 1280 }], ['360x740', { width: 360, height: 740 }]]) {
  const browser = await chromium.launch({ executablePath: exe, args: process.env.QA_NO_SANDBOX === '0' ? [] : ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: vp, hasTouch: true, baseURL: BASE }); const page = await ctx.newPage(); const errs = []; const L = (n, ok, d) => rec(`[${label}] ${n}`, ok, d);
    page.on('pageerror', e => errs.push(String(e))); page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); const failedReq = []; const EXT = /fonts\.(googleapis|gstatic)\.com/; page.on('requestfailed', r => { if (!EXT.test(r.url())) failedReq.push('failed ' + r.url()); }); page.on('response', r => { if (r.status() >= 400 && !EXT.test(r.url()) && !(r.status() === 503 && /\/api\/core-task/.test(r.url()))) failedReq.push(r.status() + ' ' + r.url()); });
    await ctx.request.get('/__down?on=0'); await page.goto('/'); await page.fill('input[type="password"]', 'qa-password-123'); await page.keyboard.press('Enter');
    await page.waitForSelector('text=CORE Agents', { timeout: 10000, state: 'attached' }); L('real bundle loads, login works', true);
    await page.waitForTimeout(1500);
    if (await page.locator('.topbar .mobile-only').first().isVisible().catch(() => false)) await page.locator('.topbar .mobile-only').first().tap(); await page.waitForTimeout(600);
    await page.locator('text=CORE Agents').first().tap(); await page.waitForSelector('textarea'); L('CORE workspace renders', true);
    L('no horizontal overflow', (await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1);
    const tt = async tag => { const r = await page.evaluate(touchTargetProbe, MIN_TOUCH_TARGET_PX); L(`touch targets >= ${MIN_TOUCH_TARGET_PX}px ${tag} (${r.measured} controls measured)`, r.measured > 0 && r.small.length === 0, r.small.length ? `small: ${r.small.join(' | ')}` : ''); };
    await tt('(CORE workspace)');
    await page.fill('.agent-form textarea >> nth=0', 'implement a function that adds two numbers'); await page.locator('.agent-form button[type=submit], .agent-form button.primary').first().tap(); await page.waitForSelector('[data-testid=task-state]', { timeout: 10000 });
    L('task submission + history render', (await page.locator('[data-testid=task-state]').first().innerText()).length > 0);
    await tt('(after task submission / result + approval cards)');
    // session verification outage: must show a temporary error, keep the prompt, and stay signed in
    await ctx.request.get('/__down?on=1'); await page.fill('.agent-form textarea >> nth=0', 'plan outage prompt kept'); await page.locator('.agent-form button[type=submit], .agent-form button.primary').first().tap(); await page.waitForTimeout(1200);
    const txt = await page.locator('body').innerText(); L('outage: temporary verification error shown (not "wrong password"/"expired")', /could not be verified/i.test(txt) && !/incorrect password/i.test(txt));
    L('outage: prompt text preserved', (await page.inputValue('.agent-form textarea >> nth=0')).includes('plan outage prompt kept'));
    L('outage: still signed in (no login screen)', !(await page.locator('input[type=password]').count()));
    await ctx.request.get('/__down?on=0'); await page.locator('.agent-form button[type=submit], .agent-form button.primary').first().tap(); await page.waitForTimeout(1200); L('recovery: submission works again', !/could not be verified/i.test(await page.locator('.core-ws').innerText().catch(() => '')));
    const bad = errs.filter(e => !/favicon|ERR_NAME_NOT_RESOLVED/i.test(e) && !/status of (404|503)/.test(e)); L('no console/page errors', bad.length === 0, bad.slice(0, 2).join(' | ')); L('no 404/failed assets', failedReq.length === 0, failedReq.slice(0, 2).join(' | '));
  } catch (e) { rec(`[${label}] aborted`, false, String(e.message).split('\n').slice(0, 9).join(' // ')); } finally { await browser.close(); }
}
console.log(`\n${out.filter(x => x.ok).length}/${out.length} checks passed`); process.exit(out.every(x => x.ok) ? 0 : 1);
