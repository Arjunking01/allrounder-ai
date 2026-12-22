# Phase 3.7 handoff
Run: `npm ci && npm test && npm run build`, then `node qa/real/server.mjs` and in another shell `QA_CHROMIUM_PATH=<chromium> npm run qa:real && npm run qa:real:extended`. Exit 2 means BLOCKED (no browser/server), not PASS.
The QA server is loopback-only, refuses Vercel, mocks only the upstream provider, and keeps its fixture in the OS temp dir.
Next recommended: obtain the official SheetJS ≥0.20.2 tarball (network access to cdn.sheetjs.com) and decide on the workbook path; then physical-tablet testing; then a shared store for global revocation/idempotency. Do not start new agents before those.
