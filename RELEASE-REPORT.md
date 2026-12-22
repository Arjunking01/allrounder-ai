# ALLROUNDER AI 0.2.1 — Phase 2.0 Recovery Candidate + Routing Reliability Patch

**Artifact type:** complete source ZIP (not a production-certified deployment)

## Provenance

The previous Phase 2.0 local working tree was not available in this execution environment. This source was rebuilt from the recoverable Phase 1.9 archive and is explicitly labelled a recovery candidate. It is not represented as the exact historical `9a1ed80` checkpoint.

## Completed in this recovery pass

- Chat attachment extraction for bounded UTF-8 text/code and modern `.xlsx` files.
- Attachment context included only when the user sends the message, labelled as untrusted reference data, capped at 45,000 characters, and saved in local chat history.
- Failed sends restore prompt and selected files without leaving a duplicate pending message.
- Excel backup export includes attachment metadata and extracted context.
- Excel import validates archive structure, bounds workbook sheets/cells, sanitizes attachment context, and deduplicates chats and nested records by stable IDs.
- API POST request size and same-origin validation for chat, AI planning, login and logout.
- Bounded streaming JSON reads for upstream model responses and a 55-second overall chat fallback deadline.
- Additional CSP and browser security headers.
- Vercel AI Gateway remains opt-in.

## Phase 2.0.1 routing reliability additions

- Configured model IDs are filtered against successful live catalogues; explicitly unavailable models are skipped.
- Automatic chat and AI planning fallback rotate across providers before trying another model on the same provider.
- Manual model selection is checked against the provider's available catalogue/configured allowlist.
- Settings distinguishes catalogue reachability from inference testing.
- Chat attachment input can be reset and the same file selected again.
- AI-assisted planning enforces its 30,000-character input limit before sending.

## Verification

| Check | Result |
|---|---|
| Automated Node tests | 65 passed, 0 failed |
| JSX parser diagnostics | 0 |
| JavaScript syntax checks | Passed |
| JSON manifests | Valid |
| Dependency install | Blocked by DNS/network `EAI_AGAIN` to npm registry |
| Vite production build | Not run successfully; Vite is not installed |
| Real browser / Android QA | Not performed |
| Live provider inference | Not performed |
| Production deployment | Not performed |
| GitHub push | Not performed |

## Not production-ready yet

1. Install dependencies and run `npm run build` successfully.
2. Complete browser and Android tablet QA, including attachment retry, workbook export/import round-trip, mobile layout and session flows.
3. Add edge-level login rate limiting / Vercel Firewall protection before public production use. The app does not claim its serverless functions provide reliable distributed brute-force protection.
4. Configure `APP_PASSWORD`, `SESSION_SECRET` and an authorized server-side gateway. Do not expose local gateway endpoints publicly.
5. Verify live inference independently of `/models` catalogue reachability.

See `docs/PHASE-2.0-VERIFICATION.md`, `docs/PHASE-2.0.1-ROUTING-FIXES.md` and `SECURITY.md` before deployment.
