import http from 'node:http'; import { createRequire } from 'node:module';
const require = createRequire('/opt/npm-tools/node_modules/'); const { chromium } = require('playwright');
const log = []; let dropLeft = 0;
const srv = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  if (req.url === '/') { res.setHeader('content-type', 'text/html'); return res.end('<html><body>x</body></html>'); }
  if (req.url === '/warm') { res.end('ok'); return; }
  log.push({ n: log.length + 1, url: req.url, method: req.method, body: Buffer.concat(chunks).toString(), conn: req.socket.remotePort });
  if (dropLeft > 0) { dropLeft--; req.socket.destroy(); return; }   // same fault injector as qa/real/server.mjs (res.socket.destroy)
  res.setHeader('content-type', 'application/json'); res.end('{"ok":true}');
});
await new Promise(r => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port;
const br = await chromium.launch({ args: ['--no-sandbox'] });
const out = { chromium: br.version() };
for (const mode of ['reused-keepalive-connection', 'fresh-connection']) {
  const page = await (await br.newContext()).newPage(); await page.goto(`http://127.0.0.1:${port}/`);
  if (mode === 'reused-keepalive-connection') await page.evaluate(() => fetch('/warm').then(r => r.text()));
  log.length = 0; dropLeft = 1; const reqEvents = [];
  page.on('request', r => r.url().includes('/api/') && reqEvents.push('request')); page.on('requestfailed', r => reqEvents.push('requestfailed:' + r.failure()?.errorText));
  const r = await page.evaluate(async () => { try { const x = await fetch('/api/rollback', { method: 'POST', body: JSON.stringify({ op: 'storage_import_rollback', id: 'j1' }) }); return { ok: x.ok, body: await x.text() }; } catch (e) { return { error: String(e) }; } });
  out[mode] = { serverSawRequests: log.length, serverLog: log.map(l => ({ n: l.n, method: l.method, conn: l.conn })), pageObservedFetchResult: r, playwrightEvents: reqEvents };
}
console.log(JSON.stringify(out, null, 1)); await br.close(); srv.close();
