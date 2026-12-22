// Phase 3.6 regression tests (unit / source-level). These do NOT run a browser: real-bundle QA is a separate, documented command (qa/real/README.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveBaseUrl, loadPlaywright, resolveChromium, MIN_TOUCH_TARGET_PX, QaBlocked, touchTargetProbe } from '../qa/real/config.mjs';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('QA base URL defaults to loopback and honours QA_PORT', () => {
  assert.equal(resolveBaseUrl({}), 'http://127.0.0.1:4178');
  assert.equal(resolveBaseUrl({ QA_PORT: '4300' }), 'http://127.0.0.1:4300');
  assert.equal(resolveBaseUrl({ QA_BASE_URL: 'http://localhost:5000' }), 'http://localhost:5000');
});
test('QA base URL refuses Production, remote hosts, https and bad ports', () => {
  for (const env of [{ QA_BASE_URL: 'https://allrounder-ai-phase1-1.vercel.app' }, { QA_BASE_URL: 'http://example.com' }, { QA_BASE_URL: 'https://localhost:4178' }, { QA_BASE_URL: 'not a url' }, { QA_PORT: '0' }, { QA_PORT: 'abc' }]) {
    assert.throws(() => resolveBaseUrl(env), QaBlocked, JSON.stringify(env));
  }
});
test('missing Playwright path yields an actionable BLOCKED error, not a pass', async () => {
  await assert.rejects(() => loadPlaywright({ QA_PLAYWRIGHT_PATH: '/nonexistent/playwright' }), e => e instanceof QaBlocked && /BLOCKED/.test(e.message) && /npm i --no-save playwright/.test(e.message));
});
test('missing explicit Chromium path yields BLOCKED naming the variable', () => {
  assert.throws(() => resolveChromium({ executablePath: () => '/nonexistent/chrome' }, { QA_CHROMIUM_PATH: '/nonexistent/chrome' }), e => e instanceof QaBlocked && /QA_CHROMIUM_PATH/.test(e.message) && /NOT run/.test(e.message));
  assert.throws(() => resolveChromium({ executablePath: () => '/nonexistent/chrome' }, {}), e => e instanceof QaBlocked && /playwright install chromium/.test(e.message));
});
test('QA scripts contain no machine-specific /opt paths and no 40px threshold', () => {
  for (const f of ['qa/real/qa.mjs', 'qa/real/server.mjs', 'qa/real/config.mjs']) assert.ok(!/\/opt\//.test(read(f).replace(/^\s*\/\/.*$/gm, '')), f);
  assert.equal(MIN_TOUCH_TARGET_PX, 44);
  const qa = read('qa/real/qa.mjs');
  assert.ok(!/< ?40\b/.test(qa) && !/>= ?40px/.test(qa));
  assert.ok(/MIN_TOUCH_TARGET_PX/.test(qa) && /r\.measured > 0/.test(qa), 'QA must enforce 44 and refuse a vacuous pass');
  assert.ok(/process\.exit\(2\)/.test(qa) && /process\.exit\(out\.every/.test(qa), 'BLOCKED -> exit 2, failures -> exit 1');
});
test('QA server is loopback-only and refuses to run in a Vercel environment', () => {
  const s = read('qa/real/server.mjs');
  assert.ok(/listen\(PORT, '127\.0\.0\.1'/.test(s));
  assert.ok(/VERCEL_PROJECT_ID/.test(s) && /process\.exit\(2\)/.test(s));
});
test('touchTargetProbe measures width and height and ignores hidden controls (fake DOM)', () => {
  const mk = (w, h, o = {}) => ({ getBoundingClientRect: () => ({ width: w, height: h }), tagName: 'BUTTON', className: o.cls || 'x', closest: () => (o.hidden ? {} : null), disabled: false, style: o.style || {} });
  const els = [mk(44, 44), mk(43, 60, { cls: 'narrow' }), mk(60, 30, { cls: 'short' }), mk(10, 10, { hidden: true, cls: 'hid' }), mk(0, 0, { cls: 'zero' })];
  const g = globalThis; const od = g.document, ogc = g.getComputedStyle;
  g.document = { querySelectorAll: () => els }; g.getComputedStyle = e => ({ visibility: 'visible', display: 'block' });
  try { const r = touchTargetProbe(44); assert.equal(r.measured, 3); assert.deepEqual(r.small.map(x => x.split(':')[0]), ['button.narrow', 'button.short']); }
  finally { g.document = od; g.getComputedStyle = ogc; }
});
test('CSS: Phase 3.6 44px rule covers previously missed controls under the touch/tablet media query', () => {
  const css = read('src/style.css');
  const i = css.indexOf('Phase 3.6: 44 CSS px'); assert.ok(i > 0);
  const block = css.slice(i);
  assert.ok(/@media \(pointer: coarse\), \(max-width: 1100px\)/.test(block));
  for (const sel of ['.attach', '.send', '.suggestions button', '.chat-item > button', '.provider-row button', '.provider-row select', 'input[type=checkbox]']) assert.ok(block.includes(sel), sel);
  assert.ok(/min-height: 44px/.test(block) && /min-width: 44px/.test(block));
});
test('SECURITY.md: current status first; historical material is prominently labelled superseded', () => {
  const s = read('SECURITY.md');
  const cur = s.indexOf('## CURRENT STATUS'), hist = s.indexOf('# HISTORICAL RECORD');
  assert.ok(cur > 0 && hist > cur);
  const head = s.slice(cur, hist);
  for (const m of [/fail-closed/i, /session_verification_unavailable/, /Workbook reading is disabled/, /process-local|same-host/i, /BLOCKED/]) assert.ok(m.test(head), String(m));
  assert.ok(/SUPERSEDED, NOT THE CURRENT IMPLEMENTATION/.test(s.slice(hist, hist + 200)));
  assert.ok(/\[SUPERSEDED: `\.xlsx` reading is now disabled\]/.test(s));
  assert.ok(/## Phase 3\.3[^\n]*historical record/.test(s) && /## Phase 3\.4 audit result \(historical record\)/.test(s));
});
test('workbook reading remains disabled and the vulnerable xlsx dependency is gone (4.2j; was declared 0.18.5)', () => {
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json')); // Phase 3.7: package.json and lockfile root metadata must agree
  assert.equal(lock.version, pkg.version); assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(lock.packages['node_modules/xlsx'], undefined);
  assert.equal(pkg.dependencies.xlsx, undefined);
  assert.match(read('SECURITY.md'), /Workbook reading is disabled/);
});
