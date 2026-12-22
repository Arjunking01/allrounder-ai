// Owner-only storage status / export / import actions (mounted inside /api/missions to stay within the function budget). Session required by the caller.
// Never returns credentials or URLs. Import requires explicit confirmation; overwrite requires explicit approval; every real import is journaled and can be rolled back.
import { describeStorage } from './storage-health.js';
import { exportMetadata, importMetadata, previewImport, rollbackImport, recoverImport, recoverAllImports, listImportJournals, previewImportRecovery, verifyJournalStatus, isJournalId } from './store-backup.js';
import { pauseLedger } from './quota-pause.js';
export const STORAGE_ACTIONS = ['storage_import_preview', 'storage_import_apply', 'storage_import_rollback', 'storage_import_recover', 'storage_import_recover_preview'];
export async function storageGet(sid, store, q, env = process.env) {
  if (q.storage === '1') { const d = await describeStorage(store, { env, pauseEvidence: pauseLedger.summary(sid) }); return { status: 200, body: { storage: { ...d, localHalt: store.a.guard ? store.a.guard.status() : null } } }; } // localHalt is process-local and NOT durable
  if (q.storage_journals === '1') return { status: 200, body: await listImportJournals(store.a, sid) }; // read-only; owner's journals only; never record values
  if (q.storage_export === '1') return { status: 200, body: await exportMetadata(store.a, sid) };
  return null;
}
export async function storagePost(sid, store, b, env = process.env) {
  const a = store.a;
  if (b.action === 'storage_import_preview') return { status: 200, body: { preview: await previewImport(a, sid, b.bundle, { secret: env.SESSION_SECRET }) } }; // Phase 4.2l: the server issues the binding for exactly what it just read; nothing is written
  if (b.action === 'storage_import_apply') {
    if (b.confirm !== true) return { status: 400, body: { error: 'Import needs explicit confirmation.', code: 'confirmation_required' } };
    const r = await importMetadata(a, sid, b.bundle, { approveOverwrite: b.approveOverwrite === true, previewToken: typeof b.previewToken === 'string' ? b.previewToken : null, previewSecret: env.SESSION_SECRET }); // b.expectedConflicts is deliberately ignored
    return { status: r.status === 'imported' ? 200 : r.status === 'rejected' ? 400 : 409, body: { result: r } };
  }
  if (b.action === 'storage_import_rollback') {
    if (b.confirm !== true) return { status: 400, body: { error: 'Rollback needs explicit confirmation.', code: 'confirmation_required' } };
    if (!isJournalId(b.journalId)) return { status: 400, body: { error: 'A valid journalId is required.', code: 'invalid_journal_id' } };
    const r = await rollbackImport(a, sid, b.journalId); return { status: 200, body: { result: { ...r, persisted: await verifyJournalStatus(a, sid, b.journalId, r.status), atomic: false } } }; // persisted: true = the stored journal shows this status; false = it does not; null = could not re-read
  }
  if (b.action === 'storage_import_recover_preview') { if (!isJournalId(b.journalId)) return { status: 400, body: { error: 'A valid journalId is required.', code: 'invalid_journal_id' } }; return { status: 200, body: { preview: await previewImportRecovery(a, sid, b.journalId) } }; }
  if (b.action === 'storage_import_recover') {
    if (!b.journalId) return { status: 200, body: { result: { sweep: await recoverAllImports(a, sid) } } };
    if (!isJournalId(b.journalId)) return { status: 400, body: { error: 'A valid journalId is required.', code: 'invalid_journal_id' } };
    const r = await recoverImport(a, sid, b.journalId); return { status: 200, body: { result: { ...r, persisted: await verifyJournalStatus(a, sid, b.journalId, r.status), atomic: false } } };
  }
  return { status: 400, body: { error: 'Unknown storage action.', code: 'unknown_action' } };
}
