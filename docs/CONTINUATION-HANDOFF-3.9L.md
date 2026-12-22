# Continuation handoff — after 3.9L
1. Verify the ZIP SHA-256 (given in the delivery message), then read `docs/PHASE-3.9-PROGRESS-LEDGER.md` (last entry), `docs/BROWSER-COMPANION.md`, `docs/PHASE-3.9L-RELEASE-REPORT.md`, `docs/KNOWN_LIMITATIONS.md`.
2. `npm ci && node --test && npx vite build` (Node 22.23.5). Real-browser QA: `node qa/real/server.mjs &` then `python3 qa/real/qa-workspace.py`.
3. Re-supply the persistent brief (it is not stored in the ZIP).
4. Owner decisions pending (nothing is provisioned): (a) Vercel Sandbox for project tests; (b) shared KV/object storage; (c) companion→app auth (cookie vs scoped token); (d) XLSX parser replacement; (e) OCR engine.
5. Build order: F.1 Project Development Agent (coordinates existing change-control: inspect → plan → approve → CORE content → review → release); notifications; browser QA of workspace panel 4b and the companion on a real desktop session; F.2/F.3 only after the Level-2/3 policy gate exists as code.
Rollback: previous checkpoint ZIP (c8ebe4ac…). No data migration; new storage keys (`bjobs:<mission>`) are additive; `pdfjs-dist` is the only new dependency.
