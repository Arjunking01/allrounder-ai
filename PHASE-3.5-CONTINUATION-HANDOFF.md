# Phase 3.5 → 3.6 handoff
Source of truth: ALLROUNDER-AI-PHASE3.5-COMPLETE.zip (v0.3.5, 318 tests). Project is ALLROUNDER AI only (not HELPER / artistic.Aura). Production untouched; keep it so unless the owner decides.

## Suggested Phase 3.6 start (in order)
1. Extend `qa/real/qa.mjs` to the checks not run in 3.5: manual provider/model selectors (loading, error, unavailable rejection), approval cards (expiry, reject, cancel), result display, provider catalogue refresh.
2. Fix pre-existing Vite warnings (local-files.js static+dynamic import; 667 kB chunk) only if they matter.
3. Verify an official SheetJS CE >= 0.20.2 (integrity + source) before any workbook re-enable.
4. If the owner authorises a shared store (not Edge Config), implement an adapter and run the existing conformance suite; only then claim global revocation/idempotency/nonce.
5. Physical Android tablet pass; live inference smoke test only with server-side credentials and authorisation.
Don't add agents just to fill the list.
