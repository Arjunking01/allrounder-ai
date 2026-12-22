# Phase 1.8 — Bounded local XLSX intake

## Implemented
- Added `.xlsx` workbook reading to the Agent Lab local-file picker using the existing `xlsx` dependency; no new runtime dependency was introduced.
- File bytes are read in the browser and are not uploaded to the Vercel API or an AI provider by this feature.
- Added ZIP central-directory checks before invoking the workbook parser: EOCD validation, central-directory bounds, required XLSX parts, entry-count limits, compression-method allowlist, encryption rejection, ZIP64 and multi-disk rejection, per-entry and total expanded-size limits, and a maximum compression ratio.
- Disabled formula parsing and VBA loading. The reader does not execute formulas, macros, scripts or external links.
- Added extraction limits: 1 MB compressed file, 4 MB expanded archive, 100 ZIP entries, 8 worksheets, 100 rows per worksheet, 30 columns per worksheet, 1,000 cells total, 500 characters per cell and 40,000 output characters.
- Rejects legacy `.xls`, macro-enabled `.xlsm`, malformed archives, unsupported MIME types and out-of-bounds worksheet ranges.
- Preserved the existing `.txt`, `.md`, `.json` and `.csv` reader.

## Verification
- `npm test`: 41 tests pass, including 6 new spreadsheet intake tests.
- Node syntax checks pass for the new local-file module and existing API/orchestrator modules.
- The spreadsheet parser is dependency-injected in unit tests; tests verify archive validation and extraction boundaries without requiring a downloaded npm package.
- Full Vite build and browser-level XLSX parsing remain unverified because the npm registry could not be reached (`EAI_AGAIN`) in this environment. The app already depended on `xlsx` for workbook import/export; this phase reuses that existing dependency.
- Android tablet visual/file-picker QA and live deployment remain pending.

## Security note
These controls reduce accidental oversized/malformed input and ZIP-bomb exposure, but do not certify the third-party SheetJS parser as vulnerability-free. Keep the `xlsx` dependency current and only open files from sources you trust. No file content is sent to a model by this local intake feature.
