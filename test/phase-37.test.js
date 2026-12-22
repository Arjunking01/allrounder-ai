// Phase 3.7 regression tests (unit / source-level; NOT browser certification).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createFixture, removeFixture, isInside, FIXTURE_PREFIX, FIXTURE_MARKER } from '../qa/real/fixture.mjs';

const ROOT = resolve(new URL('../', import.meta.url).pathname);
const read = p => readFileSync(join(ROOT, p), 'utf8');

test('fixture is created outside the project tree, deterministic, and cleaned up', () => {
  const f = createFixture({ projectRoot: ROOT });
  assert.ok(!isInside(f.root, ROOT));
  assert.ok(f.root.includes(FIXTURE_PREFIX));
  assert.equal(readFileSync(join(f.root, 'src/a.js'), 'utf8'), 'export const add = (a, b) => a + b;\n');
  assert.equal(f.cleanup(), true);
  assert.equal(existsSync(f.root), false);
  assert.equal(f.cleanup(), false, 'second cleanup is a no-op');
});
test('fixture refuses a base directory inside the project tree', () => {
  assert.throws(() => createFixture({ projectRoot: ROOT, baseDir: join(ROOT, 'qa') }), /outside the project tree/);
});
test('cleanup never deletes a directory it did not create (no marker / wrong prefix / outside tmp)', () => {
  const base = mkdtempSync(join(tmpdir(), 'qa-iso-test-'));
  try {
    const noMarker = join(base, FIXTURE_PREFIX + 'x'); mkdirSync(noMarker); writeFileSync(join(noMarker, 'user.txt'), 'keep');
    assert.equal(removeFixture(noMarker, base), false); assert.ok(existsSync(join(noMarker, 'user.txt')));
    const wrongPrefix = join(base, 'my-project'); mkdirSync(wrongPrefix); writeFileSync(join(wrongPrefix, FIXTURE_MARKER), 'x'); writeFileSync(join(wrongPrefix, 'user.txt'), 'keep');
    assert.equal(removeFixture(wrongPrefix, base), false); assert.ok(existsSync(join(wrongPrefix, 'user.txt')));
    assert.equal(removeFixture(ROOT, base), false, 'project root can never be removed'); assert.ok(existsSync(join(ROOT, 'package.json')));
    assert.equal(removeFixture(tmpdir(), base), false);
    assert.equal(removeFixture(join(base, 'does-not-exist'), base), false);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
test('QA server uses the isolated fixture and no longer writes into the source tree', () => {
  const s = read('qa/real/server.mjs');
  assert.ok(/createFixture\(\{ projectRoot: ROOT \}\)/.test(s) && /fixture\.root/.test(s) && /SIGTERM/.test(s) && /SIGINT/.test(s));
  assert.ok(!/qa\/ws/.test(s) && !/writeFileSync/.test(s) && !/mkdirSync/.test(s));
});
test('source tree ships no QA workspace fixture, legacy esbuild QA scripts or machine-specific QA paths', () => {
  assert.equal(existsSync(join(ROOT, 'qa/ws')), false);
  for (const f of ['qa/build.mjs', 'qa/server.mjs', 'qa/qa.mjs']) assert.equal(existsSync(join(ROOT, f)), false, f);
  for (const f of readdirSync(join(ROOT, 'qa/real'))) if (f.endsWith('.mjs')) assert.ok(!/\/opt\/|\/home\/claude/.test(read('qa/real/' + f).replace(/^\s*\/\/.*$/gm, '')), f);
});
test('extended browser QA is loopback-only, uses the real bundle, portable, and mocks only the upstream provider', () => {
  const q = read('qa/real/qa-extended.mjs'), s = read('qa/real/server.mjs'), pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.scripts['qa:real:extended'], 'node qa/real/qa-extended.mjs');
  assert.ok(/resolveBaseUrl/.test(q) && /exit\(2\)/.test(q), 'BLOCKED exit path present');
  assert.ok(!/\/opt\/|\/home\/claude/.test(q.replace(/^\s*\/\/.*$/gm, '')));
  assert.ok(/127\.0\.0\.1/.test(s) && /VERCEL/.test(s), 'server stays loopback-only and refuses Vercel');
  assert.ok(/\/__ctl/.test(s) && /global\.fetch/.test(s) && !/api\/_lib\/.*mock/i.test(s), 'only global fetch (upstream) is mocked');
});
test('package.json and package-lock.json root metadata agree; xlsx removed (4.2j; workbook reading disabled)', () => {
  const p = JSON.parse(read('package.json')), l = JSON.parse(read('package-lock.json'));
  assert.equal(l.version, p.version); assert.equal(l.packages[''].version, p.version); assert.equal(l.packages['node_modules/xlsx'], undefined);
});
