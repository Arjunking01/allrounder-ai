// Phase 3.6: portable configuration for the real-bundle browser QA. Pure helpers (unit-tested) + dependency discovery.
// Environment variables (all optional):
//   QA_PLAYWRIGHT_PATH  directory of an installed `playwright` package (or its index file). Default: normal resolution of "playwright" from the project.
//   QA_CHROMIUM_PATH    explicit Chromium/Chrome executable. Default: Playwright's own browser cache (`npx playwright install chromium`).
//   QA_PORT             port of qa/real/server.mjs (default 4178).
//   QA_BASE_URL         base URL of the QA server. Must be plain-http loopback; anything else (e.g. Production) is refused.
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
export const MIN_TOUCH_TARGET_PX = 44;

export class QaBlocked extends Error { constructor(msg) { super(msg); this.name = 'QaBlocked'; } }

export function resolveBaseUrl(env = process.env) {
  const port = Number(env.QA_PORT || 4178);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new QaBlocked(`QA_PORT is not a valid port: ${env.QA_PORT}`);
  const raw = env.QA_BASE_URL || `http://127.0.0.1:${port}`;
  let u; try { u = new URL(raw); } catch { throw new QaBlocked(`QA_BASE_URL is not a valid URL`); }
  if (u.protocol !== 'http:' || !LOOPBACK.has(u.hostname)) throw new QaBlocked(`QA_BASE_URL must be http on loopback (localhost/127.0.0.1); refusing ${u.origin}. The QA suite must never target Production or any remote host.`);
  return u.origin;
}

function isFile(p) { try { return statSync(p).isFile(); } catch { return false; } }

export async function loadPlaywright(env = process.env, cwd = process.cwd()) {
  let spec;
  if (env.QA_PLAYWRIGHT_PATH) {
    const p = resolve(env.QA_PLAYWRIGHT_PATH);
    const cand = isFile(p) ? p : ['index.mjs', 'index.js'].map(f => join(p, f)).find(isFile);
    if (!cand) throw new QaBlocked(`BLOCKED: QA_PLAYWRIGHT_PATH=${p} does not contain a Playwright package (index.mjs/index.js). Install it with: npm i --no-save playwright`);
    spec = pathToFileURL(cand).href;
  } else {
    try { spec = pathToFileURL(createRequire(join(cwd, 'package.json')).resolve('playwright')).href; }
    catch { throw new QaBlocked('BLOCKED: the "playwright" package was not found. Install it (npm i --no-save playwright) or set QA_PLAYWRIGHT_PATH to an installed copy. Browser checks were NOT run.'); }
  }
  const mod = await import(spec);
  const chromium = mod.chromium ?? mod.default?.chromium;
  if (!chromium) throw new QaBlocked(`BLOCKED: ${spec} did not export chromium.`);
  return chromium;
}

export function resolveChromium(chromium, env = process.env) {
  if (env.QA_CHROMIUM_PATH) {
    if (!isFile(env.QA_CHROMIUM_PATH)) throw new QaBlocked(`BLOCKED: QA_CHROMIUM_PATH=${env.QA_CHROMIUM_PATH} is not a file. Browser checks were NOT run.`);
    return env.QA_CHROMIUM_PATH;
  }
  let def; try { def = chromium.executablePath(); } catch { def = ''; }
  if (def && existsSync(def)) return def;
  throw new QaBlocked('BLOCKED: no Chromium found. Run `npx playwright install chromium` or set QA_CHROMIUM_PATH to a Chromium/Chrome executable. Browser checks were NOT run.');
}

// Browser-side measurement (serialised into the page). Returns the visible interactive controls and those below `min` in either dimension.
export function touchTargetProbe(min) {
  const SEL = 'button, select, [role=button], a[href], input:not([type=hidden]):not([type=file])';
  const vis = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('[hidden]') && !e.disabled; };
  const els = [...document.querySelectorAll(SEL)].filter(vis);
  const small = els.filter(e => { const r = e.getBoundingClientRect(); return r.height < min - 0.5 || r.width < min - 0.5; })
    .map(e => `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]}:${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`);
  return { measured: els.length, small };
}
