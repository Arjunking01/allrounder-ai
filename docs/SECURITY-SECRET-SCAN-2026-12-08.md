# Secret scan (2026-12-08)
Tools: regex pass (sk-*, AKIA*, PRIVATE KEY headers) + detect-secrets (all files, excl. node_modules/lockfile/zips). Values were never printed.
Real `.env`/credential/cookie/browser-profile files in archive: none (only `.env.example`).

| Finding | Where | Classification |
|---|---|---|
| ~30x `sk-abcdefghijklmnop…` alphabet-sequence keys, 1x `sk-supersecr…` | 9 files under test/ | SYNTHETIC redaction fixtures (non-functional) |
| 1x `AKIAAB…` (alphabet sequence) | test/phase-d-workspace.test.js | SYNTHETIC |
| 3x `BEGIN [RSA] PRIVATE KEY` | test/phase-314-zip.test.js, test/phase-39.test.js | SYNTHETIC stubs (header + a few characters + footer; no key material) |
| 3x `sk-…` in qa/real/last-run-workspace.txt | QA log | FALSE POSITIVE: substring of `task-<id>` |
| detect-secrets "Secret Keyword" in api/_lib/release-packager.js:49, api/auth-login.js:10 | source | FALSE POSITIVE: variable names / `req.body.password` handling, no literal |
| 3 docs lines | docs/PHASE-2.0.7/2.0.8 | FALSE POSITIVE: env var NAMES in instructions |
| qa/real/server.mjs:9, qa-extended.mjs:184 | QA | FAKE loopback-only QA credentials (`qa-password-123`), server refuses to run under Vercel env |
| 43 detect-secrets items total (29 files) | | all classified above or in test/ fixtures (entropy strings, basic-auth URL fixture); none authenticate anywhere |
Residual: detect-secrets high-entropy test strings were classified by category and location, not each individually opened. No real secret is known.

## Addendum — individual inspection (2026-12-09, session 4.2)
Method: regex + entropy pass over the whole tree (excl. node_modules, lockfile, binaries); every non-hash hit opened individually with the matched value MASKED (only length/class printed). Real `.env`, `*.pem`, `*.key`, cookie/profile files: none (only `.env.example`).
| Result | Count | Evidence |
|---|---|---|
| SYNTHETIC redaction fixtures (alphabet/repeat sequences or marker words such as test/fake/secret) | 35 `sk-`/`AKIA`/Bearer fixtures in test/ | each is a literal inside a redaction/assertion test |
| PEM header stubs (no key material) | 3 | test/phase-314-zip.test.js:40, phase-39.test.js:107,128 |
| basic-auth URL fixtures | 2 | gateway.test.js:9 (asserts such URLs are REFUSED); phase-42-storage.test.js:85 (asserts constructor rejects credentials in URL) |
| FALSE POSITIVE | 4 | qa/real/last-run-workspace.txt (3x substring of `task-<id>`), docs 2.0.8 line 25 (path-like prose) |
| UNRESOLVED | **0** | — |
QA server: binds 127.0.0.1 only and refuses to start when VERCEL/VERCEL_ENV/VERCEL_PROJECT_ID is set (qa/real/server.mjs:4,70). Caveat: this is a pattern/entropy scan plus manual masked review, not a guarantee against every possible secret format.
Session-2 additions (turso/storage tests) use only marker-word synthetic tokens ("…SECRET…do_not_leak") asserted to be absent from every output; `npm audit` (2026-12-09): 3 known issues unchanged (esbuild/vite dev server; xlsx x2, no fix; XLSX parsing stays disabled).
