// Component-level real-browser QA of RunPanel/ConfirmDialog/linkWarning using an in-page FAKE api (see harness/main.jsx).
// Usage: npx vite build -c qa/real/harness/vite.config.mjs && node qa/real/qa-runpanel.mjs   (env QA_CHROMIUM_PATH optional)
import { chromium } from 'playwright'; import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const DIST = process.env.QA_HARNESS_DIST || '/tmp/harness-dist';
const srv = http.createServer((q, s) => { const f = path.join(DIST, q.url.split('?')[0] === '/' ? 'index.html' : q.url.split('?')[0]); if (!fs.existsSync(f)) { s.statusCode = 404; return s.end(); } s.setHeader('content-type', f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html'); s.end(fs.readFileSync(f)); });
await new Promise(r => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
const exe = process.env.QA_CHROMIUM_PATH || undefined; const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let pass = 0, fail = 0; const V = (n, ok, d = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n} ${d}`); };
for (const vp of [{ w: 1280, h: 900 }, { w: 800, h: 1280 }, { w: 390, h: 844 }]) {
  const T = `[${vp.w}x${vp.h}]`; const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, hasTouch: true }); const page = await ctx.newPage(); const errs = []; page.on('pageerror', e => errs.push(String(e))); page.on('console', m => { if (m.type() === 'error' && !/ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED/.test(m.text())) errs.push(m.text()); /* Google Fonts @import cannot load in the offline sandbox; environmental, not an app error */ });
  let nativeDialogs = 0; page.on('dialog', d => { nativeDialogs++; d.dismiss(); });
  await page.goto(`${base}/?warn=persist`); await page.getByText('Edit a.js').first().waitFor();
  V(`${T} panel renders persisted run`, await page.getByText('Planned').count() + await page.getByText('Edit a.js').count() > 0);
  V(`${T} no horizontal page overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  // linkWarning visible, never silent
  await page.getByRole('button', { name: /run one step|step/i }).first().click(); await page.getByText('Mission link warning').waitFor();
  V(`${T} linkWarning displayed with alert role`, (await page.getByRole('alert').filter({ hasText: 'Mission link warning' }).count()) === 1);
  await page.getByRole('button', { name: 'Repair link' }).click(); await page.waitForTimeout(150);
  V(`${T} failed repair keeps warning visible`, (await page.getByText('Could not link 1 run').count()) === 1);
  V(`${T} reconcile action sent to server`, (await page.evaluate(() => window.__calls)).includes('run_reconcile'));
  // cancel dialog
  const cancelBtn = page.getByRole('button', { name: /^cancel/i }).first(); await cancelBtn.focus(); await cancelBtn.click();
  const dlg = page.getByRole('alertdialog'); await dlg.waitFor();
  V(`${T} cancel opens accessible alertdialog (not window.confirm)`, (await dlg.getAttribute('aria-modal')) === 'true' && nativeDialogs === 0);
  V(`${T} focus moves into dialog (safe default = keep)`, await page.evaluate(() => document.activeElement?.textContent === 'Keep run'));
  await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
  V(`${T} Tab is trapped inside dialog`, await page.evaluate(() => !!document.activeElement.closest('[role=alertdialog]')));
  const sizes = await dlg.getByRole('button').evaluateAll(bs => bs.map(b => { const r = b.getBoundingClientRect(); return [r.width, r.height]; }));
  V(`${T} dialog touch targets >= 44px`, sizes.every(([w, h]) => w >= 44 && h >= 44), JSON.stringify(sizes));
  await page.keyboard.press('Escape'); await page.waitForTimeout(50);
  V(`${T} Escape closes without cancelling`, (await page.getByRole('alertdialog').count()) === 0 && !(await page.evaluate(() => window.__calls)).includes('run_cancel'));
  V(`${T} focus returns to opener`, await page.evaluate(() => /cancel/i.test(document.activeElement?.textContent || '')));
  await page.getByRole('button', { name: /^cancel/i }).first().click(); await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel run' }).click(); await page.waitForTimeout(150);
  V(`${T} confirming sends run_cancel exactly once`, (await page.evaluate(() => window.__calls)).filter(x => x === 'run_cancel').length === 1);
  V(`${T} no native dialogs, no console errors`, nativeDialogs === 0 && errs.length === 0, errs.join(' | ').slice(0, 200));
  // successful repair path
  const p2 = await ctx.newPage(); await p2.goto(`${base}/?warn=once`); await p2.getByText('Edit a.js').first().waitFor(); await p2.getByRole('button', { name: /run one step|step/i }).first().click(); await p2.getByText('Mission link warning').waitFor(); await p2.getByRole('button', { name: 'Repair link' }).click(); await p2.getByText(/Mission link verified/).waitFor();
  V(`${T} successful repair clears the warning`, (await p2.getByText('Mission link warning').count()) === 0);
  await ctx.close();
}
console.log(`\n${pass}/${pass + fail} checks passed (component-level, FAKE api, real Chromium)`); await browser.close(); srv.close(); process.exit(fail ? 1 : 0);
