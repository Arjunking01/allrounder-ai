# Phase 3.8 handoff
1. `npm ci && npm test && npm run build`; browser QA as in `qa/real/README.md`.
2. Google Sheets: follow `docs/GOOGLE-SHEETS-SETUP.md` (Preview env first); verify with `/api/sheets-status?probe=1`.
3. Next (recommended order): (a) authorise a shared store (Upstash/Vercel KV) to make revocation/idempotency/approval/memory global; (b) UI for project, sheet and memory management + approval cards for sheet args; (c) live Sheets test; (d) real web retrieval for Research (needs a search API/network); (e) official SheetJS ≥0.20.2 decision; (f) physical tablet test; (g) Stage 7 UX polish.
