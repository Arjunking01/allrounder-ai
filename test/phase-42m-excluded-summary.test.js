// Phase 4.2m: the import preview must tell the user EXACTLY why records are not restored (pure UI helper; no network, no storage).
import test from 'node:test'; import assert from 'node:assert/strict';
import { summarizeExcluded, EXCLUSION_TEXT } from '../src/lib/mission-client.js';
import { readFileSync } from 'node:fs';
test('summarizeExcluded: empty -> empty; counts per reason; unknown reasons are shown, never dropped', () => {
  assert.equal(summarizeExcluded([]), ''); assert.equal(summarizeExcluded(undefined), '');
  const t = summarizeExcluded([{ key: 'a', reason: 'task_pending_approval_not_restored' }, { key: 'b', reason: 'task_pending_approval_not_restored' }, { key: 'c', reason: 'brand_new_reason' }]);
  assert.match(t, /^3 record\(s\) will NOT be restored: 2 × tasks waiting for your approval/); assert.match(t, /1 × brand new reason/);
  assert.ok(!/only|active permission grants/.test(summarizeExcluded([{ reason: 'orun_unfinished_run_not_restored' }])), 'no stale "grants only" wording');
});
test('every exclusion reason the server source can emit has human wording (drift guard, read from import-domain.js)', () => {
  const src = readFileSync(new URL('../api/_lib/import-domain.js', import.meta.url), 'utf8');
  const reasons = new Set([...src.matchAll(/'((?:[a-z]+_)+(?:not_restored))'/g)].map(m => m[1]));
  assert.ok(reasons.size >= 6, `found ${[...reasons]}`);
  for (const r of reasons) assert.ok(EXCLUSION_TEXT[r], `missing wording for ${r}`);
  for (const k of Object.keys(EXCLUSION_TEXT)) assert.ok(reasons.has(k), `wording for a reason the server never emits: ${k}`);
});
