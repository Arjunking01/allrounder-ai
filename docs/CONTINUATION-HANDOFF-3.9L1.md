# Continuation handoff — after 3.9L.1
1. Verify the ZIP SHA-256 from the delivery message; read the ledger (last entry), docs/PHASE-3.9L1-RELEASE-REPORT.md, docs/BROWSER-COMPANION.md (terms finding), docs/BRIEF-RECONCILIATION-3.9L1.md, docs/KNOWN_LIMITATIONS.md.
2. `npm ci && node --test && npx vite build` (Node 22.23.5). Real-browser QA: `node qa/real/server.mjs &` then `python3 qa/real/qa-workspace.py` (~3 min; run in background and poll). Re-supply the persistent brief (not in the ZIP).
3. Next build order: F1 worker loop (bounded subtasks → CORE content → apply → independent review → correction loop) reusing change-control + pipeline; notifications; then F2 behind a Level-2/3 policy gate implemented as code; Phase H.
4. Do not automate claude.ai pages; Claude = manual handoff or Anthropic API.
