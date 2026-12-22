// Central, auditable security switches. Keep workbook READING disabled until a verified, patched parser
// is selected, installed and its tests pass.
// Phase 4.2j: the vulnerable `xlsx@0.18.5` (CVE-2023-30533 prototype pollution, CVE-2024-22363 ReDoS) was REMOVED from
// the dependency tree. Workbook EXPORT now uses the dependency-free writer in src/lib/workbook-writer.js (write-only).
// There is intentionally NO workbook parser installed: WORKBOOK_PARSER is null and every read call site is gated on it.
export const WORKBOOK_PARSER = null;
export const WORKBOOK_READING = Object.freeze({ enabled: false, reason: 'No workbook parser is installed. The vulnerable xlsx@0.18.5 (CVE-2023-30533, CVE-2024-22363) was removed in Phase 4.2j; a patched, verified parser has not been selected.' });
export const WORKBOOK_READING_BLOCKED_MESSAGE = 'Workbook (.xlsx) reading is temporarily disabled for security: no verified spreadsheet parser is installed. Export still works. Use CSV or text instead.';
