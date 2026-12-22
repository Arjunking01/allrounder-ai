// Phase 4.2k: the shipped UI must not contact third parties (the Google Fonts @import was removed; production CSP blocked it anyway).
import test from 'node:test'; import assert from 'node:assert/strict'; import { readFileSync, readdirSync } from 'node:fs';
const root = new URL('../', import.meta.url);
test('[STATIC] style.css and index.html contain no @import and no external http(s) URLs', () => {
  const css = readFileSync(new URL('src/style.css', root), 'utf8'), html = readFileSync(new URL('index.html', root), 'utf8');
  assert.ok(!/@import/i.test(css)); assert.ok(!/url\(\s*['"]?https?:/i.test(css)); assert.ok(!/(src|href)=["']https?:\/\//i.test(html));
});
test('[STATIC] no source file under src/ references fonts.googleapis.com or fonts.gstatic.com', () => {
  const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(new URL(e.name + '/', d)) : [new URL(e.name, d)]);
  for (const f of walk(new URL('src/', root))) assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(readFileSync(f, 'utf8')), f.pathname);
});
test('[STATIC] production CSP in vercel.json still forbids external styles/fonts (defence in depth)', () => {
  const csp = JSON.parse(readFileSync(new URL('vercel.json', root), 'utf8')).headers[0].headers.find(h => h.key === 'Content-Security-Policy').value;
  assert.match(csp, /style-src 'self' 'unsafe-inline'/); assert.match(csp, /font-src 'self' data:/); assert.match(csp, /connect-src 'self'/);
});
