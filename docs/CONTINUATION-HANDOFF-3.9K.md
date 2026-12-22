# Continuation handoff — after 3.9K.1–3
Start from this ZIP (verify SHA-256 first). Read docs/PHASE-3.9-PROGRESS-LEDGER.md (latest entry), docs/FILE-WORKSPACE.md, docs/KNOWN_LIMITATIONS.md.
Run: `npm ci && node --test && npx vite build`; browser QA: `node qa/real/server.mjs &` then `python3 qa/real/qa-workspace.py` (needs Playwright + Chromium).
Next: (1) re-verify storage/sandbox provider docs, decide with the owner; (2) CORE-driven edit content with server-verifiable provenance; (3) 3.9L PDF/DOCX/image handlers; (4) docs/BROWSER-COMPANION.md; (5) Phases F–H. Persistent brief was not supplied in these sessions — re-supply it.
Rollback: previous checkpoints 3.9J/3.9K ZIPs; no data migrations were introduced (workspace journal files are additive).
