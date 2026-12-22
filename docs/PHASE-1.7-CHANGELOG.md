# Phase 1.7 — Safe local text-file ingestion

## Implemented
- Added a browser-local text reader for `.txt`, `.md`, `.json` and `.csv` files in Agent Lab.
- Files are read with the browser File API; bytes are never uploaded to the Vercel API or an AI provider by this feature.
- Enforced a 50,000-byte maximum, a small extension/MIME allowlist, UTF-8 decoding with fatal error handling, empty-file rejection and NUL-byte rejection.
- Loaded text is placed into the bounded Agent Lab input for review and plan creation.
- Added dependency-free tests for supported formats, MIME/extension mismatch, empty and oversized files, binary content and invalid UTF-8.

## Explicit limitations
- This is local text ingestion, not a cloud upload service.
- PDF, DOCX, XLSX, images, archives and executable files are not accepted by this reader.
- The file content is read into the browser UI and remains subject to the existing 50,000-character orchestrator/tool input bound.
- The reader does not execute file content, render HTML or interpret macros.

## Verification
- `node --test` covers the local reader and all prior API/tool/orchestrator suites.
- Browser file-picker behavior and Android tablet UX still require device testing.
