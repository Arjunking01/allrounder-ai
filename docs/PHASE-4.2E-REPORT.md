# PHASE 4.2e — Object-storage backend for ArtifactStore (2026-12-10)

> **HISTORICAL — superseded by `PHASE-4.2F-REPORT.md` and `CONTINUATION-HANDOFF-CURRENT.md`.**

Status: **Phase 4.2 remains PARTIAL.** Evidence: MOCKED (no live provider, no live Turso).

## Baseline
`ALLROUNDER-AI-CONTINUATION-CHECKPOINT.zip` SHA-256 `b8b9b12b85284a30183ff48e3aafa0b4b7d86cb27fa00b6e64140938fcbff262`, 2,382,120 bytes, 330 entries (315 files + 15 dirs), manifest 314/314. The "(6)" file named in the prompt was not uploaded; the archive in the outputs folder is byte-identical (hash and size) and was used. Independently reproduced on that baseline: `npm ci`, **728/728 tests, 0 skipped**, build PASS, `npm audit` 3 advisories (below).

## Implemented
- `api/_lib/artifact-backends.js`: provider contract, `ObjectBackend` (timeouts, read-only bounded retry, opaque owner-scoped keys, error classification, uncertain-write flag), `artifactBackendFromEnv` (ARTIFACT_BACKEND=object **fails closed** because no adapter ships).
- `api/_lib/artifact-store.js`: optional `backend`. Local path unchanged. Object path: metadata row `uploading` FIRST, then duplicate marker, then bytes, then size verification, then `stored`. Reads re-verify size+SHA-256; keys recomputed from the verified owner. Remove tombstones first, deletes object second. `reconcile()` finalizes stale uploads by checksum, deletes partial objects, retries pending deletes, reports orphans/missing objects (deletes orphans only on request). Content-type allowlist. Failed uploads are not counted or listed.
- `test-support/mock-object-provider.js` + `test/phase-42e-artifact-object-storage.test.js` (23 tests).
- Defect found and fixed during the work: duplicate-marker ordering race that could create two blobs.

## NOT implemented / not verified
- **No real provider adapter** (needs owner decision + dependency approval, see research doc). Signed URLs: not implemented (private-only, no URL API).
- Artifact bytes in a deployed Vercel app are still local/ephemeral until an adapter is approved, built and live-verified.
- Local workspaces (extraction scratch) remain local by design.

## Results
Full suite after changes: see CONTINUATION-HANDOFF-CURRENT.md. `npm audit`: `xlsx` high x2 (GHSA-4r6h-8v6p-xvw6 prototype pollution, GHSA-5pgg-2g8v-p4x9 ReDoS) **no fix available** (xlsx parsing stays restricted); `esbuild` moderate (GHSA-67mh-4wv8-2f99, dev-server only; fix is a breaking vite upgrade, not applied). No lint/typecheck script exists in package.json.
Secret scan (custom regex over sk-, AKIA, JWT, private-key headers, gh/slack/google keys, generic key assignments; no gitleaks/trufflehog available; regex cannot detect low-entropy or unusual secrets): every match classified. `sk-<uuid>` hits in `qa/real/last-run-workspace.txt` are false positives (tail of `task-<uuid>`); private-key headers are truncated fake bodies in tests; all other matches are obviously fake fixtures (`sk-abcdefgh…`, `test-secret-*`, `AKIAABCDEFGHIJKLMNOP`). No real `.env`, node_modules, dist or credentials in the archive.
