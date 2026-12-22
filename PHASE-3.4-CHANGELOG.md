# Phase 3.4 changelog (v0.3.4)
Reliability/verification phase; deliberately small source change.
- `FileAdapter`: best-effort directory fsync after atomic rename. Deep review recorded in docs/PHASE-3.3-STORAGE.md.
- Tests: +4 FileAdapter process/heartbeat/fencing tests, +14 session/CSRF/lifecycle tests, +2 adapter conformance tests (306 total).
- Docs: storage assessment (no shared store available), residual FileAdapter risks, security audit result.
- No change to routing, UI, agents, workbook reading (still disabled, `xlsx@0.18.5`), or any Production/Vercel setting.
