# Continuation handoff — Phase 4.0 F1 checkpoint
Start from this ZIP. In an environment with network: `npm ci`, `npm test` (expect the 2 PDF tests to pass), `npm run build`, `npm audit`.
Next, in order: (1) F1 UI: run panel in `src/MissionWorkspace.jsx` calling `run_create/run_plan/run_step/run_status/run_preview_edits/run_apply_edits`; (2) live gateway test with `config_diagnose live:true` then a real run; (3) durable storage decision; (4) notifications UI + service worker; (5) sandbox investigation; (6) F3/F4 tooling; (7) migrate legacy agents in `src/lib/agents/` to skills; (8) Phase H certification.
API contract and invariants: docs/PHASE-4.0-F1-RELEASE-REPORT.md, docs/SECURITY-AND-PERMISSIONS.md. Never restore the Worker gateway; never hardcode the tunnel URL.
