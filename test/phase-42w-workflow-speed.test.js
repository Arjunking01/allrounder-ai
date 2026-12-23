import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateTemplate } from '../api/_lib/policy.js';
import { extractResearchText, fetchResearchText } from '../api/_lib/web-research.js';
import { analyzeClientReply, runtimeAction, SYSTEM_ACTIONS } from '../api/_lib/run-runtime.js';
import { MemoryAdapter } from '../api/_lib/task-store.js';

test('Level-2 outreach templates allow only the two exact verified HTTPS portfolio hosts', () => {
  for (const host of ['tb-jewellery-official.vercel.app', 'srisvlnwallpapermanufacturer.vercel.app']) {
    assert.match(validateTemplate(`Hi {{business_name}}, see our work at https://${host}/`).text, new RegExp(host));
  }
  for (const url of [
    'https://example.com/',
    'https://tb-jewellery-official.vercel.app.evil.test/',
    'http://tb-jewellery-official.vercel.app/',
    'https://user@tb-jewellery-official.vercel.app/',
    'javascript:alert(1)',
    'ftp://example.com/file'
  ]) {
    assert.throws(() => validateTemplate(`Hi {{business_name}}, see our work at ${url}`), { code: 'invalid_template' }, url);
  }
});

test('bounded web research blocks SSRF targets, revalidates redirects, and cleans/caps fetched text', async () => {
  let requests = 0;
  const noRequest = async () => { requests++; throw new Error('must not request a blocked target'); };
  await assert.rejects(fetchResearchText('http://127.0.0.1/admin', { request: noRequest }), /non-public address/);
  await assert.rejects(fetchResearchText('http://10.0.0.1/', { request: noRequest }), /non-public address/);
  for (const address of ['::1', '::ffff:127.0.0.1', '2001:db8::1', '2001:2::1']) {
    await assert.rejects(fetchResearchText('https://ipv6.example/', {
      lookup: async () => [{ address, family: 6 }],
      request: noRequest
    }), /non-public address/);
  }
  await assert.rejects(fetchResearchText('https://user:pass@example.com/', { request: noRequest }), /credential-free/);
  await assert.rejects(fetchResearchText('file:///etc/passwd', { request: noRequest }), /http\(s\)/);
  assert.equal(requests, 0);

  const lookup = async () => [{ address: '8.8.8.8', family: 4 }];
  await assert.rejects(fetchResearchText('https://public.example/', {
    lookup,
    request: async () => {
      requests++;
      return { statusCode: 302, headers: { location: 'http://127.0.0.1/private' }, body: '' };
    }
  }), /non-public address/);
  assert.equal(requests, 1, 'redirect to a private address is blocked before its request');
});

test('web research follows only public redirects and returns cleaned text capped at 16 KB', async () => {
  const lookup = async () => [{ address: '8.8.8.8', family: 4 }];
  const result = await fetchResearchText('https://public.example/', {
    lookup,
    request: async (url, addresses, timeoutMs) => {
      assert.equal(addresses[0].address, '8.8.8.8');
      assert.ok(timeoutMs > 0 && timeoutMs <= 10_000);
      return {
        statusCode: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: '<html><head><title>Title</title><script>hidden secret</script></head><body><main>Hello &amp; welcome</main><p>sk-abcdefghijklmnopqrstuvwxyz123456</p></body></html>' + 'x'.repeat(20_000)
      };
    }
  });
  assert.equal(result.status, 200);
  assert.ok(Buffer.byteLength(result.text, 'utf8') <= 16_384);
  assert.match(result.text, /Hello & welcome/);
  assert.doesNotMatch(result.text, /hidden secret/);
  assert.doesNotMatch(result.text, /sk-abcdefghijklmnopqrstuvwxyz123456/);
  assert.match(result.text, /\[REDACTED\]/);
  assert.equal(result.url, 'https://public.example');
  assert.equal(extractResearchText('<p>ok</p>', 'text/html'), 'ok');
});

test('client reply extraction is bounded, deterministic, secret-safe, and draft-only through the runtime action', async () => {
  const context = [
    'Outbound: Hi, can I help with a website?',
    'Shop: Sri Sai Jewellery',
    'City: Vijayawada',
    'Phone: +91 98765 43210',
    'Client: Interested. Please share a demo and price.'
  ].join('\n');
  const result = analyzeClientReply(context);
  assert.deepEqual(result.extracted, {
    shopName: 'Sri Sai Jewellery', cityOrArea: 'Vijayawada', category: 'jewellery',
    phone: '+919876543210', intent: 'pricing'
  });
  assert.match(result.followUpReply, /Sri Sai Jewellery/);
  assert.match(result.demoBuilderPrompt, /single-file, mobile-first/);
  assert.equal(result.sent, false);
  assert.throws(() => analyzeClientReply(`${context}\nBearer abcdefghijklmnopqrstuvwxyz`), { code: 'secret_refused' });
  assert.throws(() => analyzeClientReply('x'.repeat(6001)), { code: 'invalid_reply_context' });

  const response = await runtimeAction({ sid: 'workflow_speed', ms: null, adapter: new MemoryAdapter() }, {
    action: 'leads_analyze_reply', text: context
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.analysis.sent, false);
  assert.ok(SYSTEM_ACTIONS.includes('leads_analyze_reply'));
  assert.ok(SYSTEM_ACTIONS.includes('web_research'));
});

test('lead workflow UI exposes safe Level-2 WhatsApp handoff, client reply drafts, and bounded research without adding API functions', () => {
  const panel = fs.readFileSync(path.resolve('src/LeadsPanel.jsx'), 'utf8');
  const apiFiles = fs.readdirSync(path.resolve('api')).filter(file => file.endsWith('.js'));
  assert.ok(apiFiles.length <= 12);
  assert.match(panel, /Copy & Open WhatsApp/);
  assert.match(panel, /Use problem-first preset/);
  assert.match(panel, /leads_analyze_reply/);
  assert.match(panel, /web_research/);
  assert.match(panel, /does not send a message or deploy a site/);
  const shell = fs.readFileSync(path.resolve('companion/termux-bridge/start-all-services.sh'), 'utf8');
  assert.match(shell, /termux-clipboard-set "\$tunnel_url"/);
  assert.match(shell, /termux-notification --title/);
});
