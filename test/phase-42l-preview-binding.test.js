// Phase 4.2l C2 repair: server-issued preview binding (MOCKED, in-memory adapter; no live service).
// Each scenario runs against BOTH the internal importMetadata() and the real storagePost() API boundary.
import test from 'node:test'; import assert from 'node:assert/strict';
import { TaskStore, MemoryAdapter } from '../api/_lib/task-store.js';
import { importMetadata, previewImport, checksumRecords, EXPORT_SCHEMA, EXPORT_VERSION } from '../api/_lib/store-backup.js';
import { storagePost } from '../api/_lib/storage-actions.js';
import { issuePreviewToken, snapshotHash, verifyPreviewToken, PREVIEW_TTL_MS } from '../api/_lib/import-preview.js';
const O = 'a'.repeat(24); const O2 = 'b'.repeat(24); const SECRET = 'unit-secret-4.2l'; const ENV = { SESSION_SECRET: SECRET };
const mk = (recs, owner = O) => { const rs = recs.map(r => ({ key: r.key, value: r.value, version: 1 })).sort((x, y) => (x.key < y.key ? -1 : 1)); return { schema: EXPORT_SCHEMA, schemaVersion: EXPORT_VERSION, owner, count: rs.length, sha256: checksumRecords(rs), records: rs }; };
const rec = (k, v, owner = O) => ({ key: `notif:${owner}:${k}`, value: { id: k, event: 'completed', at: 1, readAt: null, owner, v } });
const state = async a => JSON.stringify(await a.list('', 100000, { after: '' }));
const journals = async a => (await a.list('importjournal:', 100000, { after: '' })).length;
async function seeded() { const a = new MemoryAdapter(); await a.putIfAbsent(`notif:${O}:a`, { id: 'a', event: 'completed', at: 1, readAt: null, owner: O, v: 'old-a' }); await a.putIfAbsent(`notif:${O}:b`, { id: 'b', event: 'completed', at: 1, readAt: null, owner: O, v: 'old-b' }); return a; }
const bundleAB = () => mk([rec('a', 'imp-a'), rec('b', 'imp-b'), rec('c', 'imp-c')]);
const edit = async (a, key, value) => { const cur = await a.get(key); const w = await a.compareAndSet(key, cur.version, value); assert.ok(w.ok); };
// Two layers with one calling convention: apply(adapter, bundle, token, extra) -> { status, problems, result }
const layers = {
  internal: async (a, bundle, token, extra = {}) => { const r = await importMetadata(a, O, bundle, { approveOverwrite: true, previewToken: token, previewSecret: SECRET, ...extra }); return { code: r.status, problems: r.problems, result: r }; },
  api: async (a, bundle, token, extra = {}) => { const store = new TaskStore(a); const body = { action: 'storage_import_apply', bundle, confirm: true, approveOverwrite: true, ...(token === undefined ? {} : { previewToken: token }), ...(extra.body || {}) }; const o = await storagePost(O, store, body, ENV); return { code: o.body.result?.status, http: o.status, problems: o.body.result?.problems, result: o.body.result }; },
};
const preview = async (a, bundle, opts = {}) => (await storagePost(O, new TaskStore(a), { action: 'storage_import_preview', bundle }, ENV)).body.preview;
for (const [name, apply] of Object.entries(layers)) {
  const rejectsClean = async (a, bundle, token, expectCode, extra) => { const before = await state(a); const j0 = await journals(a); const r = await apply(a, bundle, token, extra); assert.ok(['rejected', 'preview_stale'].includes(r.code), `${name}: ${r.code}`); if (expectCode) assert.ok(r.problems.includes(expectCode), `${name}: ${expectCode} in ${r.problems}`); assert.equal(await state(a), before, `${name}: no data change, no journal`); assert.equal(await journals(a), j0); return r; };
  test(`[MOCKED] C2/${name} 1 same conflict key, VALUE changed after preview -> preview_stale (the 4.2k defect)`, async () => {
    const a = await seeded(); const b = bundleAB(); const pv = await preview(a, b); assert.deepEqual(pv.conflicts.sort(), [`notif:${O}:a`, `notif:${O}:b`]);
    await edit(a, `notif:${O}:a`, { id: 'a', event: 'completed', at: 1, readAt: null, owner: O, v: 'COMPETING-NEWER' }); // a is STILL a conflict: the conflict-key list is identical
    const r = await rejectsClean(a, b, pv.previewToken, 'preview_stale', { body: { expectedConflicts: pv.conflicts } }); if (name === 'api') assert.equal(r.http, 409);
    assert.equal((await a.get(`notif:${O}:a`)).value.v, 'COMPETING-NEWER');
  });
  test(`[MOCKED] C2/${name} 2 same conflict key, VERSION changed (same value rewritten) after preview -> preview_stale`, async () => {
    const a = await seeded(); const b = bundleAB(); const pv = await preview(a, b); await edit(a, `notif:${O}:a`, { id: 'a', event: 'completed', at: 1, readAt: null, owner: O, v: 'old-a' });
    await rejectsClean(a, b, pv.previewToken, 'preview_stale');
  });
  test(`[MOCKED] C2/${name} 3 a NEW conflicting record appeared after preview -> preview_stale`, async () => {
    const a = await seeded(); const b = bundleAB(); const pv = await preview(a, b); assert.ok(!pv.conflicts.includes(`notif:${O}:c`));
    await a.putIfAbsent(`notif:${O}:c`, { id: 'c', event: 'completed', at: 1, readAt: null, owner: O, v: 'appeared-later' }); await rejectsClean(a, b, pv.previewToken, 'preview_stale'); assert.equal((await a.get(`notif:${O}:c`)).value.v, 'appeared-later');
  });
  test(`[MOCKED] C2/${name} 4 a previewed conflict DISAPPEARED after preview -> preview_stale`, async () => {
    const a = await seeded(); const b = bundleAB(); const pv = await preview(a, b); await edit(a, `notif:${O}:b`, { id: 'b', event: 'completed', at: 1, readAt: null, owner: O, v: 'imp-b' }); // now identical to the bundle
    await rejectsClean(a, b, pv.previewToken, 'preview_stale');
  });
  test(`[MOCKED] C2/${name} 5 missing preview token -> refused (fail closed; the old "absent expectedConflicts keeps previous behaviour" is gone)`, async () => {
    const a = await seeded(); const b = bundleAB(); const pv = await preview(a, b);
    const r = await rejectsClean(a, b, undefined, 'preview_required', { body: { expectedConflicts: pv.conflicts } }); if (name === 'api') assert.equal(r.http, 400);
  });
  test(`[MOCKED] C2/${name} 6 null / malformed / forged tokens -> refused`, async () => {
    const a = await seeded(); const b = bundleAB(); const pv = await preview(a, b); const [pl, sig] = pv.previewToken.split('.');
    for (const bad of [null, '', 5, true, {}, [], 'abc', 'a.b', `${pl}.${'0'.repeat(64)}`, `${pl}x.${sig}`, `${pl}.${sig}.extra`, 'x'.repeat(5000), `${Buffer.from('{"v":1}').toString('base64url')}.${sig}`]) {
      const before = await state(a); const r = await apply(a, b, bad); assert.equal(r.code, 'rejected', JSON.stringify(bad)?.slice(0, 40)); assert.ok(r.problems.some(p => ['preview_required', 'preview_invalid'].includes(p)), String(r.problems)); assert.equal(await state(a), before);
    }
  });
  test(`[MOCKED] C2/${name} 7 expired token -> preview_expired, nothing written`, async () => {
    const a = await seeded(); const b = bundleAB(); const old = await previewImport(a, O, b, { secret: SECRET, now: Date.now() - PREVIEW_TTL_MS - 1000 });
    await rejectsClean(a, b, old.previewToken, 'preview_expired');
  });
  test(`[MOCKED] C2/${name} 8 token issued for another owner/session -> refused`, async () => {
    const a = await seeded(); const b = bundleAB(); const pv = await previewImport(a, O, b, { secret: SECRET });
    const snap = verifyPreviewToken(pv.previewToken, { owner: O, bundleSha256: b.sha256, secret: SECRET }).snap; const foreign = issuePreviewToken({ owner: O2, bundleSha256: b.sha256, snap, secret: SECRET }).token;
    await rejectsClean(a, b, foreign, 'preview_invalid');
  });
  test(`[MOCKED] C2/${name} 9 token paired with a DIFFERENT backup bundle -> refused`, async () => {
    const a = await seeded(); const b1 = bundleAB(); const b2 = mk([rec('a', 'other-bundle-a'), rec('b', 'other-bundle-b')]); const pv = await previewImport(a, O, b1, { secret: SECRET });
    await rejectsClean(a, b2, pv.previewToken, 'preview_invalid');
  });
  test(`[MOCKED] C2/${name} 10 a token signed with a different secret (not server-issued) is refused`, async () => {
    const a = await seeded(); const b = bundleAB(); const forged = await previewImport(a, O, b, { secret: 'attacker-secret' }); await rejectsClean(a, b, forged.previewToken, 'preview_invalid');
  });
  test(`[MOCKED] C2/${name} 11 unchanged snapshot imports; replaying the same token afterwards is refused (no double apply)`, async () => {
    const a = await seeded(); const b = bundleAB(); const pv = await preview(a, b); const r = await apply(a, b, pv.previewToken); assert.equal(r.code, 'imported'); assert.deepEqual([...r.result.overwritten].sort(), [`notif:${O}:a`, `notif:${O}:b`]); assert.deepEqual(r.result.written, [`notif:${O}:c`]);
    assert.equal((await a.get(`notif:${O}:a`)).value.v, 'imp-a'); assert.equal(await journals(a), 1);
    const again = await apply(a, b, pv.previewToken); assert.equal(again.code, 'preview_stale'); assert.equal(await journals(a), 1);
  });
}
test('[MOCKED] C2 12 concurrent modification AFTER the plan (before mutation) is refused by CAS: the competitor is preserved, nothing is silently overwritten', async () => {
  const a = await seeded(); const b = bundleAB(); const pv = await previewImport(a, O, b, { secret: SECRET });
  const hooks = { at: async (point, info) => { if (point === 'before_mutation' && info.op.key === `notif:${O}:b`) await edit(a, `notif:${O}:b`, { id: 'b', event: 'completed', at: 1, readAt: null, owner: O, v: 'WRITTEN-IN-THE-GAP' }); } };
  const r = await importMetadata(a, O, b, { approveOverwrite: true, previewToken: pv.previewToken, previewSecret: SECRET, hooks });
  assert.equal(r.status, 'partial_failure'); assert.ok(r.journalId); assert.equal((await a.get(`notif:${O}:b`)).value.v, 'WRITTEN-IN-THE-GAP', 'competitor data preserved');
});
test('[MOCKED] C2 12b a change in the window BETWEEN validation and planning is caught by the plan re-check (stale, no journal)', async () => {
  const a = await seeded(); const b = bundleAB(); const pv = await previewImport(a, O, b, { secret: SECRET }); const before0 = await state(a);
  const hooks = { at: async point => { if (point === 'before_journal') await edit(a, `notif:${O}:a`, { id: 'a', event: 'completed', at: 1, readAt: null, owner: O, v: 'GAP-WRITE' }); } };
  const r = await importMetadata(a, O, b, { approveOverwrite: true, previewToken: pv.previewToken, previewSecret: SECRET, hooks });
  assert.equal(r.status, 'preview_stale'); assert.equal(await journals(a), 0); assert.equal((await a.get(`notif:${O}:a`)).value.v, 'GAP-WRITE'); assert.notEqual(await state(a), before0);
});
test('[MOCKED] C2 12c WITHOUT overwrite approval, a record that becomes a conflict between validation and planning is never overwritten (previously it would have been)', async () => {
  const a = new MemoryAdapter(); const b = mk([rec('a', 'imp-a'), rec('b', 'imp-b')]);
  const hooks = { at: async point => { if (point === 'before_journal') await a.putIfAbsent(`notif:${O}:b`, { id: 'b', event: 'completed', at: 1, readAt: null, owner: O, v: 'created-in-gap' }); } };
  const r = await importMetadata(a, O, b, { hooks }); assert.equal(r.status, 'conflicts_need_approval'); assert.equal(await journals(a), 0); assert.equal((await a.get(`notif:${O}:b`)).value.v, 'created-in-gap'); assert.equal(await a.get(`notif:${O}:a`), null, 'nothing written');
});
test('[MOCKED] C2 13 expectedConflicts supplied by a client is IGNORED: a correct list without a token never authorises an overwrite', async () => {
  const a = await seeded(); const b = bundleAB(); const before = await state(a);
  const r = await importMetadata(a, O, b, { approveOverwrite: true, expectedConflicts: [`notif:${O}:a`, `notif:${O}:b`] }); assert.equal(r.status, 'rejected'); assert.deepEqual(r.problems, ['preview_required']); assert.equal(await state(a), before);
});
test('[MOCKED] C2 14 no SESSION_SECRET -> no token is issued and overwrite is impossible (fail closed); non-overwriting import still works', async () => {
  const a = await seeded(); const b = bundleAB(); const out = await storagePost(O, new TaskStore(a), { action: 'storage_import_preview', bundle: b }, {}); assert.equal(out.body.preview.previewToken, null); assert.equal(out.body.preview.overwriteApprovalAvailable, false);
  const ap = await storagePost(O, new TaskStore(a), { action: 'storage_import_apply', bundle: b, confirm: true, approveOverwrite: true, previewToken: 'x.y' }, {}); assert.equal(ap.status, 400);
  const fresh = new MemoryAdapter(); const ok = await storagePost(O, new TaskStore(fresh), { action: 'storage_import_apply', bundle: b, confirm: true }, {}); assert.equal(ok.status, 200);
});
test('[MOCKED] C2 15 preview exposes keys/counts/kinds only: no record values in the response or the token; no write happens', async () => {
  const a = await seeded(); await a.putIfAbsent(`notif:${O}:secretish`, { id: 'secretish', event: 'completed', at: 1, readAt: null, owner: O, v: 'SECRET-VALUE-XYZ' }); const b = mk([rec('secretish', 'OTHER-SECRET-ABC')]); const before = await state(a); const pv = await preview(a, b);
  assert.equal(await state(a), before); const dump = JSON.stringify(pv) + Buffer.from(pv.previewToken.split('.')[0], 'base64url').toString(); assert.ok(!dump.includes('SECRET-VALUE-XYZ') && !dump.includes('OTHER-SECRET-ABC')); assert.deepEqual(pv.conflictKinds, { notif: 1 }); assert.equal(pv.overwriteApprovalAvailable, true);
});
test('[MOCKED] C2 16 snapshotHash is order-independent and sensitive to key, version, value hash and the excluded set', () => {
  const e = [{ key: 'a', version: 1, hash: 'h1' }, { key: 'b', version: 2, hash: 'h2' }];
  assert.equal(snapshotHash(e), snapshotHash([...e].reverse())); assert.notEqual(snapshotHash(e), snapshotHash([{ ...e[0], version: 2 }, e[1]])); assert.notEqual(snapshotHash(e), snapshotHash([{ ...e[0], hash: 'x' }, e[1]])); assert.notEqual(snapshotHash(e), snapshotHash(e, ['g']));
});
