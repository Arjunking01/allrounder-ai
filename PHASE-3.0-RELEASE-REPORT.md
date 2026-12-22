# ALLROUNDER AI Phase 3.0 — Release Report (release candidate, NOT production-certified)

Source: ALLROUNDER-AI-PHASE2_0_9-COMPLETE.zip — verified: 153,107 bytes, SHA-256 7568c3bf…1918479 (matches), ZIP test OK, 82 files, 140/140 tests reproduced. Original preserved untouched.

## Changes
- Chat payload: fixed a real bug — shortening an older reply could split an emoji surrogate pair (corrupt text). Shortened replies are now disclosed in the UI ("N older reply(ies) shortened"). Latest prompt/attachment is never truncated (throws, prompt kept).
- SheetJS: npm's latest is still xlsx 0.18.5 (vulnerable). Patched SheetJS CE >=0.20.2 is only on cdn.sheetjs.com, which this environment cannot reach → **all .xlsx READING disabled** (agent file loader, chat attachments, workbook import) via `src/lib/security-flags.js`. Export unaffected. Not fixed; mitigated by disabling.
- New `src/lib/agents/`: registry, TaskEngine (state machine, budgets, timeouts, bounded retries, cancel, duplicate prevention), permission gateway (levels 0–4, single-use exact-action approvals, expiry, level-4 confirmation phrase), deterministic Security Guardian (secret redaction, injection flagging, untrusted-data wrapping, path boundary), CORE (classification, minimum-agent selection, context isolation, structured-output validation, verification, explanation).

## Agents
Implemented through CORE (library level): CORE, Planning, Research, Coding, Debugging, Verification, Security Guardian.
Declared but DISABLED (honest, not faked): Knowledge/Memory, Maintenance, Data & Excel (blocked on SheetJS), Device & Tool Operator (no verified Android integration).

## Not done
- No UI for the multi-agent workspace and no `/api` endpoint wiring CORE to live providers (agents take an injected `invoke`). IMPLEMENTED, NOT VERIFIED against live inference.
- No Vite build, no lockfile, no browser/tablet QA (no registry-resolved install performed). 
- Vercel Firewall rate-limit rule for /api/auth-login: not researched or published this phase; owner retains control. Production untouched.

See PHASE-3.0-VERIFICATION-MATRIX.md for statuses.
