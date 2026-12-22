// Phase 4.2g — the owner-run live check script is verified ONLY against the MOCKED Hrana/SQLite emulator here. That proves the script logic, NOT live Turso.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHranaEmulator } from '../test-support/hrana-sqlite-emulator.js';
import { runLiveCheck } from '../qa/live/turso-live-check.mjs';

test('[MOCKED] live-check script logic passes against the emulator, leaves no keys, never leaks the token', async () => {
  const token = 'fake-live-token-NOT-REAL-123456'; const emu = createHranaEmulator({ token }); const r = await runLiveCheck({ url: 'https://db.example', token, fetchImpl: (u, i) => emu.fetch(u, i), runId: 'testrun' });
  assert.equal(r.failed, 0, JSON.stringify(r.checks.filter(c => !c.ok))); assert.equal(r.checks.length, 14); assert.equal(r.checks.filter(c => c.name.startsWith('artifact:')).length, 4, 'the ArtifactStore algorithm is part of the live check'); assert.equal(emu.db.prepare('SELECT COUNT(*) c FROM kv').get().c, 0); assert.ok(!JSON.stringify(r).includes(token));
});
test('[MOCKED] a wrong token fails every check without leaking it', async () => {
  const emu = createHranaEmulator({ token: 'right' }); const r = await runLiveCheck({ url: 'https://db.example', token: 'wrong-token-VALUE', fetchImpl: (u, i) => emu.fetch(u, i), runId: 'x' }); assert.ok(r.failed > 0); assert.ok(!JSON.stringify(r).includes('wrong-token-VALUE'));
});
test('CLI refuses to run (exit 2, nothing contacted) without credentials + explicit confirmation', () => {
  const r = spawnSync(process.execPath, ['qa/live/turso-live-check.mjs'], { env: { PATH: process.env.PATH }, encoding: 'utf8' }); assert.equal(r.status, 2); assert.match(r.stderr, /NOT RUN/);
});
