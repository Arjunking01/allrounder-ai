import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { builtinModules } from 'node:module';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const declared = new Set([...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.devDependencies || {})]);
const root = new URL('..', import.meta.url).pathname;
function files(dir) { return readdirSync(dir).flatMap(n => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : [p]; }); }
const bare = spec => spec.startsWith('node:') ? null : (spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);

test('every bare import in api/ and src/ is a declared dependency or a Node builtin', () => {
  const missing = new Set();
  for (const f of [...files(join(root, 'api')), ...files(join(root, 'src'))].filter(f => /\.(js|jsx)$/.test(f))) {
    for (const m of readFileSync(f, 'utf8').matchAll(/(?:from\s+|import\s+)['"]([^'"]+)['"]/g)) {
      const spec = m[1]; if (spec.startsWith('.') || spec.startsWith('/') || /\.(css|svg)$/.test(spec)) continue;
      const name = bare(spec); if (!name || builtinModules.includes(name)) continue;
      if (!declared.has(name)) missing.add(`${name} (in ${f.replace(root, '')})`);
    }
  }
  assert.deepEqual([...missing], []);
});
test('relative imports resolve to existing files', () => {
  const broken = [];
  for (const f of [...files(join(root, 'api')), ...files(join(root, 'src')), ...files(join(root, 'test'))].filter(f => /\.(js|jsx)$/.test(f))) {
    for (const m of readFileSync(f, 'utf8').matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      const target = join(f, '..', m[1]); if (!existsSync(target)) broken.push(`${f.replace(root, '')} -> ${m[1]}`);
    }
  }
  assert.deepEqual(broken, []);
});
test('declared React plugin is registered in vite.config.js and the build script exists', () => {
  assert.ok(declared.has('@vitejs/plugin-react')); assert.equal(pkg.scripts.build, 'vite build');
  assert.match(readFileSync(join(root, 'vite.config.js'), 'utf8'), /plugin-react[\s\S]*plugins:\s*\[react\(\)\]/);
});
