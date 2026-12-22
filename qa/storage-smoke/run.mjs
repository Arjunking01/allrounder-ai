// Usage: node qa/storage-smoke/run.mjs   (needs esbuild + react + react-dom + playwright resolvable via NODE_PATH, e.g. /opt/npm-tools/node_modules)
// SUPPLEMENTARY smoke: real Chromium + REAL api/missions.js handler + MOCKED storage. NOT the required full-stack QA (that needs the Vite production build).
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url)); const NP = process.env.NODE_PATH || '/opt/npm-tools/node_modules'; const require = createRequire(NP + '/x.js');
const { chromium } = require('playwright'); const out = join(here, 'out'); mkdirSync(join(out, 'screens'), { recursive: true });
const esbuild = join(NP, '.bin/esbuild'); execFileSync(esbuild, [join(here, 'entry.jsx'), '--bundle', '--outfile=' + join(out, 'dist/app.js'), '--loader:.js=jsx', '--define:process.env.NODE_ENV="production"', '--log-level=error'], { env: { ...process.env, NODE_PATH: NP } });
const PORT = 4173; const srv = spawn(process.execPath, [join(here, 'server.mjs'), join(out, 'dist'), String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] }); await new Promise(r => srv.stdout.on('data', d => String(d).includes('ready') && r()));
const base = `http://127.0.0.1:${PORT}`; const results = []; const rec = (vp, name, pass, detail = '') => { results.push({ viewport: vp, check: name, result: pass ? 'PASS' : 'FAIL', detail }); if (!pass) console.log('FAIL', vp, name, detail); };
const browser = await chromium.launch(); const VPS = [['1280x900', 1280, 900], ['800x1280', 800, 1280], ['390x844', 390, 844]].filter(v => !process.env.VP || v[0] === process.env.VP);
for (const [vp, w, h] of VPS) { let ctx; let page; try {
  ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, hasTouch: w < 900 }); page = await ctx.newPage(); page.setDefaultTimeout(6000); const consoleErrs = []; const net = [];
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) consoleErrs.push(m.text()); }); page.on('pageerror', e => consoleErrs.push(String(e))); page.on('response', async r => { if (r.url().includes('/api/')) net.push(await r.text().catch(() => '')); });
  const ctl = b => page.evaluate(async b => (await fetch('/__ctl', { method: 'POST', body: JSON.stringify(b) })).ok, b);
  await page.goto(base + '/'); await ctl({ reset: true }); await ctl({ seed: true });
  const open = page.getByRole('button', { name: /Storage/ }); await open.click(); await page.getByRole('heading', { name: 'Interrupted imports' }).waitFor();
  rec(vp, 'interrupted import listed with real state', await page.getByText('Interrupted — outcome unknown').isVisible());
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1); rec(vp, 'no horizontal overflow (list)', !(await overflow()));
  await page.screenshot({ path: join(out, 'screens', `${vp}-1-list.png`) });
  const small = await page.evaluate(() => [...document.querySelectorAll('.recovery button, .recovery label.touch')].filter(e => { const r = e.getBoundingClientRect(); return r.height < 43.5; }).map(e => `${e.tagName}:${(e.textContent || '').trim().slice(0, 20)}:${Math.round(e.getBoundingClientRect().height)}`)); rec(vp, 'touch targets >= 44px (recovery controls)', small.length === 0, small.join(', '));
  await page.getByRole('button', { name: /Review recovery options/ }).click(); await page.getByRole('region', { name: /Recovery preview/ }).waitFor();
  rec(vp, 'preview region receives focus', await page.evaluate(() => document.activeElement?.getAttribute('aria-labelledby') === 'rec-pv')); rec(vp, 'preview states NOT atomic', await page.getByText(/NOT atomic/).first().isVisible());
  rec(vp, 'no overflow (preview)', !(await overflow())); await page.screenshot({ path: join(out, 'screens', `${vp}-2-preview.png`) });
  // duplicate click: two rapid clicks on Reconcile must produce ONE outcome and no error
  const rbtn = page.getByRole('button', { name: /Reconcile journal/ }); await rbtn.dblclick(); await page.getByText(/Saved: the stored journal shows this status/).waitFor();
  rec(vp, 'reconcile reports persisted (re-read) and survives double click', (await page.getByRole('alert').count()) === 0); await page.screenshot({ path: join(out, 'screens', `${vp}-3-recovered.png`) });
  // reload shows stored truth
  await page.reload(); await open.click(); rec(vp, 'reload shows reconciled journal from storage', await page.getByText('Interrupted — journal reconciled').waitFor().then(() => true, () => false));
  // rollback via keyboard + dialog
  await page.getByRole('button', { name: /Review recovery options/ }).waitFor(); await page.getByRole('button', { name: /Review recovery options/ }).focus(); await page.keyboard.press('Enter'); await page.getByRole('region', { name: /Recovery preview/ }).waitFor();
  const rollBtn = page.getByRole('button', { name: /Roll back import/ }); await rollBtn.focus(); await page.keyboard.press('Enter'); const dlg = page.getByRole('alertdialog', { name: 'Roll back this import?' }); await dlg.waitFor();
  rec(vp, 'dialog has accessible name and focus on safe default (cancel)', (await page.evaluate(() => document.activeElement?.textContent)) === 'Keep the data as it is');
  const box = await dlg.boundingBox(); rec(vp, 'dialog fits viewport', box.x >= 0 && box.x + box.width <= w + 1 && box.y >= 0 && box.y + box.height <= h + 1, JSON.stringify(box)); await page.screenshot({ path: join(out, 'screens', `${vp}-4-dialog.png`) });
  await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); rec(vp, 'focus trapped in dialog', await page.evaluate(() => !!document.activeElement.closest('.dlg')));
  await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'hidden' }); rec(vp, 'Escape closes dialog and returns focus', await page.evaluate(() => /Roll back import/.test(document.activeElement?.textContent || '')));
  // quota failure during rollback: honest error, nothing claimed
  await ctl({ block: { code: 'storage_quota_exhausted', ops: ['compareAndSet'], key: '^importjournal:' } }); await rollBtn.click(); await dlg.waitFor(); await page.getByRole('button', { name: 'Roll back', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: /free-plan limit/ }).first().waitFor(); rec(vp, 'quota error shown once, honestly, no success claimed', (await page.getByRole('alert').filter({ hasText: /free-plan limit/ }).count()) === 1 && (await page.getByText(/Saved: the stored journal/).count()) === 0);
  await ctl({ clear: true }); await new Promise(r => setTimeout(r, 400)); await page.getByRole('button', { name: 'Refresh' }).click();
  // retry after recovery of storage (guard may need its probe; allow a couple of tries)
  let done = false; for (let i = 0; i < 6 && !done; i++) { await page.getByRole('button', { name: /Review recovery options/ }).click({ timeout: 3000 }).catch(() => {}); if (await page.getByRole('button', { name: /Roll back import/ }).isVisible().catch(() => false)) { await page.getByRole('button', { name: /Roll back import/ }).click(); await page.getByRole('button', { name: 'Roll back', exact: true }).click(); done = await page.getByText(/Rollback result: rolled back/).waitFor({ timeout: 3000 }).then(() => true, () => false); } if (!done) await new Promise(r => setTimeout(r, 700)); }
  rec(vp, 'rollback succeeds after storage recovers and says Saved', done && await page.getByText(/Saved: the stored journal shows this status/).isVisible().catch(() => false)); await page.screenshot({ path: join(out, 'screens', `${vp}-5-rolledback.png`) });
  rec(vp, 'no overflow (final)', !(await overflow()));
  const all = (await page.content()) + net.join('\n'); rec(vp, 'no record values / secrets in DOM or API responses', !/VALUE-MUST-NEVER-LEAK|sk-[A-Za-z0-9]{10}|api[_-]?key/i.test(all));
  const real = consoleErrs.filter(m => !/ERR_TUNNEL_CONNECTION_FAILED/.test(m) /* sandbox blocks Google Fonts */ && !/status of 503/.test(m) /* the deliberately injected quota response */); rec(vp, 'no unexpected console errors/warnings (excluded: blocked Google Fonts fetch; injected 503)', real.length === 0, real.slice(0, 3).join(' | ')); } catch (e) { rec(vp, 'script aborted', false, String(e.message).split('\n')[0] + ' || PAGE: ' + (await page.locator('.recovery').innerText().catch(() => 'n/a')).replace(/\s+/g, ' ').slice(0, 400)); } await ctx?.close();
}
await browser.close(); srv.kill(); const version = '(playwright chromium)'; const summary = { suite: 'storage-panel-smoke', label: 'SUPPLEMENTARY — NOT full-stack production-build QA', browser: version, total: results.length, pass: results.filter(r => r.result === 'PASS').length, fail: results.filter(r => r.result === 'FAIL').length, results };
writeFileSync(join(out, 'results.json'), JSON.stringify(summary, null, 2)); console.log(JSON.stringify({ total: summary.total, pass: summary.pass, fail: summary.fail }));
