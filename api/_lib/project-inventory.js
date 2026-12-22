// Phase D.2 — structured project inventory from a working copy. STATIC inspection only: nothing from the project is executed.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
const LANG = { js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript', py: 'Python', go: 'Go', rs: 'Rust', java: 'Java', rb: 'Ruby', php: 'PHP', css: 'CSS', html: 'HTML', md: 'Markdown', json: 'JSON', yml: 'YAML', yaml: 'YAML', sh: 'Shell' };
const SECRET = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bsk-[A-Za-z0-9_-]{20,}/, /\bAIza[0-9A-Za-z_-]{30,}/, /\bAKIA[0-9A-Z]{16}\b/, /\bgh[pousr]_[A-Za-z0-9]{30,}/, /\bBearer\s+[A-Za-z0-9._-]{24,}/];
export const hasSecretContent = txt => SECRET.some(r => r.test(txt));
export async function buildInventory(filesDir, files /* [{path,size,sha256}] */, { excluded = [], maxSnippetFiles = 12, snippetBytes = 2000 } = {}) {
  const names = new Set(files.map(f => f.path)); const langs = {}; for (const f of files) { const x = f.path.split('.').pop().toLowerCase(); if (LANG[x]) langs[LANG[x]] = (langs[LANG[x]] || 0) + 1; }
  let pkg = null, pkgErr = null; if (names.has('package.json')) { try { pkg = JSON.parse(await readFile(join(filesDir, 'package.json'), 'utf8')); } catch { pkgErr = 'invalid_json'; } }
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) }; const tests = files.filter(f => /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[jt]sx?$/.test(f.path)).map(f => f.path);
  const entry = [pkg?.main, pkg?.module, ...['index.html', 'src/main.jsx', 'src/main.js', 'src/index.js', 'src/index.tsx', 'index.js', 'main.py', 'app.py', 'server.js'].filter(n => names.has(n))].filter(Boolean);
  const topDirs = [...new Set(files.map(f => f.path.split('/')[0]).filter((s, i, a) => files.some(f => f.path.startsWith(s + '/'))))].slice(0, 30);
  const concerns = []; for (const x of excluded) if (['sensitive_filename', 'credential_like_content'].includes(x.reason)) concerns.push({ path: x.path, concern: x.reason, action: 'excluded_from_working_copy' });
  if (deps.xlsx && /^[\^~]?0\.(18\.5|1[0-7])/.test(String(deps.xlsx).replace(/^[\^~]/, ''))) concerns.push({ path: 'package.json', concern: 'xlsx_vulnerable_version', action: 'review' });
  if (pkg?.scripts && Object.entries(pkg.scripts).some(([k, v]) => /^(pre|post)?install$/.test(k))) concerns.push({ path: 'package.json', concern: 'install_lifecycle_script', action: 'review_before_running' });
  const docs = files.filter(f => /^(README|CHANGELOG|SECURITY|docs\/)/i.test(f.path)).map(f => f.path).slice(0, 20);
  // bounded snippets for MODEL CONTEXT: never the whole project, never excluded/secret files
  const prio = p => (p === 'package.json' ? 0 : /^README/i.test(p) ? 1 : entry.includes(p) ? 2 : /\.(jsx?|tsx?|py)$/.test(p) && !tests.includes(p) ? 3 : 9);
  const snippets = []; for (const f of [...files].sort((a, b) => prio(a.path) - prio(b.path)).slice(0, maxSnippetFiles)) { if (prio(f.path) > 3) break; try { const t = (await readFile(join(filesDir, f.path), 'utf8')).slice(0, snippetBytes); if (!hasSecretContent(t)) snippets.push({ path: f.path, text: t }); } catch {} }
  return { languages: langs, framework: deps.next ? 'Next.js' : deps.react ? (deps.vite ? 'React + Vite' : 'React') : deps.vue ? 'Vue' : deps.express ? 'Express' : null, packageManager: names.has('pnpm-lock.yaml') ? 'pnpm' : names.has('yarn.lock') ? 'yarn' : names.has('package-lock.json') ? 'npm' : null,
    structure: { fileCount: files.length, topLevel: topDirs, totalBytes: files.reduce((s, f) => s + f.size, 0) }, entryPoints: entry, dependencies: { count: Object.keys(deps).length, names: Object.keys(deps).slice(0, 60) }, scripts: pkg?.scripts ? Object.keys(pkg.scripts) : [], tests: { count: tests.length, sample: tests.slice(0, 10) },
    buildConfig: ['vite.config.js', 'vite.config.ts', 'next.config.js', 'tsconfig.json', 'vercel.json', 'webpack.config.js'].filter(n => names.has(n)), documentation: docs, securityConcerns: concerns, packageJsonError: pkgErr, modelContextSnippets: snippets,
    note: 'Static inspection only. No project code or script was executed; reading source is not a test result.' };
}
