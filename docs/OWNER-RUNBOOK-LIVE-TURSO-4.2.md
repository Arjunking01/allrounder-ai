# Owner runbook — live Turso check (closes the "real shared-storage adapter" half of the Phase 4.2 gate)

**Status: NOT RUN.** No Turso credentials or confirmation existed in any engineering session. Nothing below has been executed against a live service. Never paste credentials into a chat; keep them in your own terminal only.

## What it does — exactly
`npm run live:turso` (= `node qa/live/turso-live-check.mjs`) contacts **only** `https://<your-db-host>/v2/pipeline` (the Turso HTTP API) and **nothing else**. Without all three variables it prints `NOT RUN … Nothing was contacted.` and exits 2.
It creates, inside a unique namespace `qa-live-<random>:` of your database:
- the adapter's tables `schema_migrations` and `kv` (`CREATE TABLE IF NOT EXISTS` — **use a disposable database**, because these tables are created if absent);
- 9 adapter checks (health; migrate twice; `putIfAbsent` uniqueness; `get`; compare-and-set right/stale version; **concurrent compare-and-set → exactly one winner**; ordered paginated list; prefix isolation; `deleteIfVersion` stale/current), 4 ArtifactStore checks (6×40 B uploads from 2 store instances vs a 100 B limit → exactly 2; 6 identical uploads → 1 row; a taken-over stale worker cannot publish; reconcile after a scan keeps a concurrent reservation) and a final cleanup check (no keys left under its prefix) = 14. Artifact bytes go to a local temp directory that is removed afterwards.
Cleanup: every key it created (and all `blob:` / `blobclaim:` / `blobusage:` keys in its own namespace) is deleted at the end. It never touches keys outside its `qa-live-<random>:` prefix. It does not need, and must not be given, a production database.

## Steps (you, locally)
1. Create a **new, empty, free-plan** Turso database (name it e.g. `allrounder-livecheck`). Create a database-scoped token for it. Do not reuse a production database or token.
2. In your terminal, without echoing the secrets or saving them to shell history:
   ```
   read -rs TURSO_AUTH_TOKEN; export TURSO_AUTH_TOKEN
   export TURSO_DATABASE_URL='libsql://<your-db>.turso.io'     # libsql:// is rewritten to https:// by the adapter
   export LIVE_TURSO_CONFIRM=I_UNDERSTAND
   npm ci && npm run live:turso
   ```
3. Expected: 14 lines starting `PASS`, then `14 passed, 0 failed`. The token is redacted in error output.
4. Verify cleanup (optional): in the Turso shell, `SELECT count(*) FROM kv;` → 0 (the tables remain).
5. Delete the disposable database and revoke its token. `unset TURSO_AUTH_TOKEN TURSO_DATABASE_URL LIVE_TURSO_CONFIRM`.
6. Send back **only** the printed PASS/FAIL lines (they contain no secrets). A `FAIL` line names the check and a short error code.

## How the result is used
All 14 PASS = the metadata half of the Phase 4.2 gate becomes **LIVE-TESTED** for single-database semantics. It does not by itself close Phase 4.2 (object storage remains). Any FAIL is a real defect against the real adapter and becomes the next engineering task. Free-tier note: the run issues on the order of a few hundred small statements; Turso plan limits can change, so check your dashboard — nothing here enables paid usage.
