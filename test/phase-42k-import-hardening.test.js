// Phase 4.2k C2 audit: server-boundary import guarantees (MOCKED, in-memory adapter).
import test from 'node:test'; import assert from 'node:assert/strict';
import { MemoryAdapter } from '../api/_lib/task-store.js';
import { importMetadata, checksumRecords, EXPORT_SCHEMA, EXPORT_VERSION, EXPORT_DEFAULTS } from '../api/_lib/store-backup.js';
const O = 'a'.repeat(24);
const mk = (recs, o = {}) => { const rs = recs.map(r => ({ key: r.key, value: r.value, version: 1 })).sort((x, y) => (x.key < y.key ? -1 : 1)); return { schema: EXPORT_SCHEMA, schemaVersion: EXPORT_VERSION, owner: O, count: rs.length, sha256: checksumRecords(rs), records: rs, ...o }; };
const rec = (k, v = 'x') => ({ key: `notif:${O}:${k}`, value: { id: k, event: 'completed', at: 1, readAt: null, owner: O, v } });
const state = async a => JSON.stringify([await a.list('notif:', 100000, { after: '' }), await a.list('importjournal:', 100000, { after: '' })]);
async function seeded() { const a = new MemoryAdapter(); await a.putIfAbsent(`notif:${O}:a`, { id: 'a', event: 'completed', at: 1, readAt: null, owner: O, v: 'old-a' }); await a.putIfAbsent(`notif:${O}:b`, { id: 'b', event: 'completed', at: 1, readAt: null, owner: O, v: 'old-b' }); return a; }

test('[MOCKED] every rejected import leaves NO journal and NO data change (each validation problem)', async () => {
  const good = mk([rec('a', 'new'), rec('b', 'new-b')]);
  const cases = {
    unknown_schema: { ...good, schema: 'nope' }, unsupported_schema_version: { ...good, schemaVersion: 99 }, records_missing: { ...good, records: 'x' },
    owner_mismatch: { ...good, owner: 'b'.repeat(24) }, checksum_mismatch: { ...good, sha256: '0'.repeat(64) }, count_mismatch: { ...good, count: 7 },
    bad_key: mk([{ key: 'evil:xyz', value: {} }]), duplicate_key_in_bundle: (() => { const r = [rec('a'), rec('a')].map(x => ({ ...x, version: 1 })); return { ...good, records: r, count: 2, sha256: checksumRecords(r) }; })(),
    record_ownership_mismatch: mk([{ key: `notif:${'b'.repeat(24)}:z`, value: { owner: 'b'.repeat(24) } }]),
  };
  for (const [problem, bundle] of Object.entries(cases)) {
    const a = await seeded(); const before = await state(a); const r = await importMetadata(a, O, bundle, { approveOverwrite: true });
    assert.equal(r.status, 'rejected', problem); assert.ok(r.problems.includes(problem), `${problem}: ${r.problems}`); assert.equal(r.journalId, null);
    assert.equal(await state(a), before, `${problem}: no write, no journal`);
  }
  const a = await seeded(); for (const junk of [null, undefined, 5, 'str', [], {}]) assert.equal((await importMetadata(a, O, junk)).status, 'rejected');
});
// The 4.2k conflict-key-list "stale preview" test (and its legacy "absent expectedConflicts keeps the previous behaviour" assertion) was REPLACED in 4.2l by the server-issued snapshot binding: see test/phase-42l-preview-binding.test.js.
test('[MOCKED] import record cap equals the export cap (bounded work per request)', async () => {
  const n = EXPORT_DEFAULTS.maxRecords + 1; const rs = Array.from({ length: n }, (_, i) => ({ key: `notif:${O}:${String(i).padStart(6, '0')}`, value: { owner: O }, version: 1 }));
  const bundle = { schema: EXPORT_SCHEMA, schemaVersion: EXPORT_VERSION, owner: O, count: n, sha256: checksumRecords(rs), records: rs };
  const a = new MemoryAdapter(); const r = await importMetadata(a, O, bundle); assert.equal(r.status, 'rejected'); assert.deepEqual(r.problems, ['too_many_records']); assert.equal((await a.list('importjournal:', 10, { after: '' })).length, 0);
});
