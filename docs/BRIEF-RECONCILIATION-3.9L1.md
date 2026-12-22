# Persistent brief ↔ code reconciliation (3.9L.1, 2026-12-06)
The persistent brief (dated 2026-12-05) predates 3.9K.1–3 and 3.9L. Where it differs, **the source and the ledger win**.
| Brief says | Actual now |
|---|---|
| Latest archive = the 3.9K.1–3 ZIP (c8ebe4ac…) and phase 3.9K | Latest verified baseline = 3.9L ZIP `4401558e…a7c0`; this checkpoint is 3.9L.1 (see release report for its own hash) |
| CORE plans only; file content is user-entered | CORE content applies via server-verified task-record provenance (3.9L) |
| PDF/DOCX/image not started | Implemented (text/identify), mocked + stress tested; Vercel runtime NOT TESTED |
| Browser companion: investigate | Prototype exists; Claude manual-handoff only (terms); others assisted only with acknowledgement; none live-tested |
| Project Development Agent: not started | First real slice: static analyzer + evidence-derived pipeline coordinator + UI (F1.a). Worker delegation/test execution still open |
| package.json version 0.3.8 | unchanged (not bumped; no release tag) |
Unchanged and still authoritative: project boundaries (Helper/Calculator/artistic.Aura are separate), FreeLLMAPI direct primary, no Worker gateway, permission levels, no deployment without approval.
