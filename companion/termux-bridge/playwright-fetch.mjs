#!/usr/bin/env node
import { assertPublicResearchUrl, extractResearchText, fetchResearchText } from '../../api/_lib/web-research.js';
import { redactDeep } from '../../src/lib/agents/guardian.js';

const MAX_BYTES = 16 * 1024;
const MAX_LINKS = 50;

function boundedText(value, limit = MAX_BYTES) {
  const cleaned = String(redactDeep(value ?? '')).replace(/\s+/g, ' ').trim();
  let out = '';
  let bytes = 0;
  for (const char of cleaned) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > limit) break;
    out += char;
    bytes += size;
  }
  return out;
}

async function fetchWithBrowser(startUrl) {
  let playwright;
  try { playwright = await import('playwright'); }
  catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND' || error?.code === 'MODULE_NOT_FOUND') return null;
    throw error;
  }

  const browser = await playwright.chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    let checked = 0;
    await page.route('**/*', async route => {
      const request = route.request();
      const resource = request.resourceType();
      if (['image', 'media', 'font'].includes(resource)) return route.abort('blockedbyclient');
      if (++checked > 80) return route.abort('blockedbyclient');
      try {
        await assertPublicResearchUrl(request.url());
        await route.continue();
      } catch {
        await route.abort('blockedbyclient');
      }
    });
    const response = await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 10_000 });
    if (!response || !response.ok()) throw new Error(`Research site returned HTTP ${response?.status() || 0}.`);
    const title = boundedText(await page.title(), 300);
    const body = await page.locator('body').innerText({ timeout: 3000 }).catch(() => '');
    const text = boundedText(extractResearchText(body, 'text/plain'));
    const rawLinks = await page.locator('a[href]').evaluateAll(nodes =>
      nodes.slice(0, 100).map(node => ({ text: node.innerText || node.getAttribute('aria-label') || '', url: node.href }))
    );
    const links = [];
    for (const link of rawLinks) {
      if (links.length >= MAX_LINKS) break;
      try {
        const { url } = await assertPublicResearchUrl(link.url);
        links.push({ text: boundedText(link.text, 160), url: String(redactDeep(url.origin + url.pathname + url.search)) });
      } catch { /* links to private or malformed targets are omitted */ }
    }
    return { ok: true, engine: 'playwright', url: String(redactDeep(new URL(startUrl).origin)), status: response.status(), title, text, links };
  } finally {
    await browser.close();
  }
}

async function main() {
  const rawUrl = process.argv[2] || '';
  const { url } = await assertPublicResearchUrl(rawUrl);
  const rendered = await fetchWithBrowser(url.toString());
  if (rendered) {
    process.stdout.write(`${JSON.stringify(redactDeep(rendered))}\n`);
    return;
  }
  const result = await fetchResearchText(url.toString());
  process.stdout.write(`${JSON.stringify(redactDeep({
    ok: true,
    engine: 'http_fallback',
    url: result.url,
    status: result.status,
    title: '',
    text: boundedText(result.text),
    links: []
  }))}\n`);
}

main().catch(error => {
  const message = String(redactDeep(error?.message || 'Research failed.')).replace(/[\r\n\t]+/g, ' ').slice(0, 180);
  process.stdout.write(`${JSON.stringify({ ok: false, error: message || 'Research failed.' })}\n`);
  process.exitCode = 1;
});
