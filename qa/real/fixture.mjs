// Phase 3.7: isolated, deterministic workspace fixture for the real-bundle QA server.
// Lives in the OS temp directory (never inside the project tree); cleanup only ever deletes a directory
// that this module created (prefix + marker file + inside os.tmpdir()), so user files cannot be removed.
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

export const FIXTURE_PREFIX = 'allrounder-qa-ws-';
export const FIXTURE_MARKER = '.allrounder-qa-fixture';
export const FIXTURE_FILES = Object.freeze({ 'src/a.js': 'export const add = (a, b) => a + b;\n' });

export function isInside(child, parent) {
  const c = resolve(child), p = resolve(parent);
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}

export function createFixture({ projectRoot, baseDir = tmpdir() } = {}) {
  const base = realpathSync(baseDir);
  if (projectRoot && isInside(base, realpathSync(projectRoot))) throw new Error('QA fixture base directory must be outside the project tree');
  const root = mkdtempSync(join(base, FIXTURE_PREFIX));
  if (projectRoot && isInside(root, realpathSync(projectRoot))) { rmSync(root, { recursive: true, force: true }); throw new Error('QA fixture resolved inside the project tree'); }
  writeFileSync(join(root, FIXTURE_MARKER), 'created by qa/real/fixture.mjs\n');
  for (const [rel, body] of Object.entries(FIXTURE_FILES)) { const f = join(root, rel); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, body); }
  let done = false;
  const cleanup = () => { if (done) return false; done = true; return removeFixture(root, base); };
  return { root, cleanup };
}

// Deletes ONLY a directory that looks exactly like a fixture created above. Returns true if removed.
export function removeFixture(root, base = tmpdir()) {
  try {
    const real = realpathSync(root);
    if (!isInside(real, realpathSync(base)) || !real.split(sep).pop().startsWith(FIXTURE_PREFIX) || !existsSync(join(real, FIXTURE_MARKER))) return false;
    rmSync(real, { recursive: true, force: true }); return true;
  } catch { return false; }
}
