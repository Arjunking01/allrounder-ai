// Test helper (Phase 4.2l): drives the same two-step flow as the product. importApproved() PREVIEWS first (server issues the signed binding) and then applies with that binding.
// It does NOT weaken the product: importMetadata() itself still refuses approveOverwrite without a valid binding (see test/phase-42l-preview-binding.test.js).
import { importMetadata, previewImport } from '../api/_lib/store-backup.js';
export const TEST_SECRET = 'test-preview-secret-4.2l';
export async function importApproved(adapter, owner, bundle, opts = {}) {
  if (opts.approveOverwrite === true && opts.previewToken === undefined) { const pv = await previewImport(adapter, owner, bundle, { secret: TEST_SECRET, now: opts.hooks?.now ? opts.hooks.now() : Date.now() }); return importMetadata(adapter, owner, bundle, { ...opts, previewToken: pv.previewToken, previewSecret: TEST_SECRET }); }
  return importMetadata(adapter, owner, bundle, opts);
}
