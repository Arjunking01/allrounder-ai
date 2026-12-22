# Security and permissions (Phase 4.0)
Enforced in `api/_lib/policy.js` (code, frozen table; unknown action = denied). Identity comes from the signed-in session, never from the request body.
- **Level 1** (autonomous): planning, reading approved files, research, isolated coding, drafts, checkpoints, `run_*` generation steps.
- **Level 2** (bounded): `first_contact_send` only inside a user-created grant: exact template text, recipient category, channel (instagram_dm/email), daily cap ≤20, ≥30 s spacing, one first contact per recipient, expiry ≤168 h, revocable. Atomic slot reservation. The decision never sends and never claims a send.
- **Level 3** (user + `confirm:true`): applying edits (`run_apply_edits`), skill approval/rollback, grant create/revoke, deploy, publish, spending, account/credential changes, destructive ops, sharing private data, client replies. Models and system actors can never satisfy Level 3.
- Skills cannot alter policy: core policies are immutable in the store; proposals containing policy-weakening phrases or credentials fail validation.
- Prompts are screened (`assertProviderSafe`): credentials, cookies, tokens never reach a provider. File contents are marked as untrusted data; credential-like files are excluded from worker context.
- Uploaded code is never executed: JS checks use `vm.Script` compile-only.

## Backup import (Phase 4.2l)
Overwriting existing data during import requires a server-issued preview token (signed, 10 minutes, bound to owner, bundle SHA-256 and the exact record snapshot); stale, missing, forged or foreign tokens are refused with no write and no journal. Active permission grants are never restored; skills, grants and pending task approvals are validated on restore. A bundle checksum is integrity only, not authenticity: treat backup files as private and only import files you exported.
