# ALLROUNDER AI — Phase 2.0.7 Release Report

## 1. Starting archive (provenance — read first)
The brief expected `ALLROUNDER-AI-PHASE2.0.6-COMPLETE.zip` (115,957 bytes, SHA-256 `13be1e97…974b`, 68 files, 72 tests). **That archive was not supplied.** The attached file was `ALLROUNDER-AI-PHASE2.0.5-COMPLETE.zip`:

- Size 113,248 bytes; SHA-256 `2c163876191e8e4a8deac686ab6cb13d2692a4ed9339da0e58c81e1c54b11763`; `unzip -t` clean.
- Baseline reproduced: **67/67** tests (not 72).
- The reported 2.0.6 malformed-catalogue fix was **absent** (confirmed defect D1/D2 below). Phase 2.0.7 therefore implements that fix itself from first principles and tests it; it does not reconstruct 2.0.6 from a report. If a real 2.0.6 ZIP exists, diff it against this release before replacing.

## 2. Source audit — confirmed defects (all reproduced by new tests)
| ID | File / function | Root cause | Fix | Regression test |
|---|---|---|---|---|
| D1 | `gateway.js` `discoverProviderStatus` | HTTP 200 + invalid JSON threw inside `try`, fell to offline allowlist | JSON failure → `catalogue_invalid_json`, no models | "invalid JSON never restores…" |
| D2 | same | HTTP 200 + non-array / malformed `data` fell through to allowlist | `catalogue_invalid_schema`, no models | "invalid schema never restores…" |
| D3 | same | *Every* non-2xx (401/403/404/429/5xx) silently became `configured_allowlist_offline` with no status | Failure matrix (§3), `catalogueStatus`/`httpStatus` exposed | HTTP-status matrix tests |
| D4 | `buildProviderAttempts` | Round-robin ignored verified vs unverified; no de-dup | Tiered (verified first), round-robin, de-duplicated | "attempts: verified tier first…" |
| D5 | `availableModelIds`, `getProviders` | Duplicate model IDs produced duplicate attempts | De-dup at both layers | duplicate-attempt tests |
| D6 | `api/agent-plan.js` | Used `discoverProviderModels` (no verified flag) | Uses `discoverProviderStatus` + `extractContent` | existing planner tests (mocks corrected) |
| D7 | `chat.js` | Response gave no verification metadata; `usage` forwarded raw upstream object | Adds `routing`, `catalogueVerified`, `catalogueSource`, `inferenceVerified`; `sanitizeUsage` whitelists numeric token counts | auto-routing tests |
| D8 | `chat.js` manual | Unavailable model gave a vague 400; failure copy did not say no other model was tried | `code:'model_unavailable'`, `catalogueStatus`, `retryable`, explicit message | manual tests |
| D9 | `chat.js` | HTTP 402 not treated as provider-wide; non-OK bodies not cancelled | 402 added to provider-wide; body cancelled | — (behavioural) |
| D10 | `chat.js` | Array-of-parts `message.content` rejected as empty | `extractContent` | extractContent test |
| D11 | `src/main.jsx` `send` | Duplicate-send guard relied on async React state | `useRef` guard; manual-mode empty-selection error; 401 from `/api/chat` returns to login; response label shows "catalogue unverified" | `provider-status.test.js` (helper only) |

Two existing tests (`chat route returns model output…`, `agent planner rejects model proposals…`) used a mock `fetch` that answered **every** URL, including `/models`, with a chat-completion body. The 2.0.5 code treated that as "catalogue unparseable → use allowlist", which is exactly D2. The mocks were made URL-aware (`/models` → proper catalogue or 404). Assertions were not weakened.

## 3. Provider discovery policy (decision matrix)
Catalogue (`GET {base}/models`) and inference (`POST {base}/chat/completions`) are separate operational states. Both use the same bearer key in this codebase, which drives the 401/402/403 rows. No provider documentation could be fetched in this sandbox, so **404 = "route unsupported" is an inference about generic OpenAI-compatible gateways, not a verified provider fact**; owners can force strictness by leaving `*_MODELS` empty.

| Catalogue condition | Models offered | Label | Rationale |
|---|---|---|---|
| network error / timeout | configured allowlist | `configured_allowlist_offline`, unverified | catalogue unreachable; inference independent |
| 404 / 405 / 501 | configured allowlist | same | route unsupported |
| 408 / 429 / 5xx | configured allowlist | same | transient; inference result classified by the bounded chat loop |
| 401 / 402 / 403 | none | `catalogue_http_N` | same key used for inference; avoids wasted/doomed attempts |
| other 4xx | none | `catalogue_http_N` | ambiguous |
| 200 invalid JSON | none | `catalogue_invalid_json` | |
| 200 invalid schema | none | `catalogue_invalid_schema` | |
| 200 oversized (>256 KB) | none | `catalogue_response_too_large` | |
| 200 empty catalogue | none | `live_empty` | never resurrect stale IDs |
| 200 empty intersection | none | `live_empty_intersection` | |
| 200 valid | live (∩ allowlist) | `live_catalogue` / `live_intersect_allowlist`, `verified:true` | still not an inference guarantee |

**Deviation from the reported 2.0.6 behaviour:** 2.0.6 reportedly returned no models for 404/429/5xx. 2.0.7 allows labelled unverified fallback for those, because a catalogue outage does not prove inference is down, and only for models the owner explicitly configured. This is a policy choice the owner may reverse by changing `catalogueFallbackPolicy` (one function).

## 4. Routing behaviour
- Auto is the default (`useState('auto')`). Discovery status feeds `buildProviderAttempts`: verified tier → unverified tier, provider-interleaved, de-duplicated, ≤4 attempts, per-attempt timeout 3–15 s (`AI_TIMEOUT_MS`), 55 s overall deadline.
- 401/402 skip the rest of that provider within the request; 403 is model-scoped; timeouts, 429, 5xx, malformed/empty/oversized bodies are classified and move to the next candidate.
- Manual: exactly the chosen provider/model, one attempt, no substitution; prompt and attachments are restored client-side on any failure, and the user retries with Send.
- The UI shows the provider/model that actually answered and flags unverified-catalogue answers.

## 5. Dependency installation, lockfile, build
- Environment: Node v22.23.5, npm 10.9.9. Package manager is npm (`package.json`, no other lockfile present).
- Command: `npm install --package-lock-only --no-audit --no-fund` (also `npm ping`).
- Exact error: `http fetch GET https://registry.npmjs.org/@vitejs%2fplugin-react attempt 1..3 failed with ENOTFOUND` (same for every package) → `npm error network This is a problem related to network connectivity`.
- Classification: **environment/network** (DNS for the registry fails; Bash network access is disabled for this account). Not a package-configuration or compatibility failure. Not retried repeatedly.
- **Lockfile: NOT generated** (none fabricated). **`vite build`: NOT run — BLOCKED.** Only a syntactic JSX check via the TypeScript compiler (0 diagnostics) and `node --check` on all API/lib files were possible; these are *not* a production build.
- `package.json` change: added `"engines": {"node": ">=18.18"}` (Vite 5 requirement). No dependency versions changed.
- Risk noted, not changed: `xlsx@^0.18.5` is the last version published to npm and carries known advisories (prototype pollution, ReDoS) fixed only in SheetJS's own CDN distribution. The app already bounds workbook size/structure client-side; owner should decide whether to move to the SheetJS CDN tarball when a lockfile is generated.

## 6. Tests
`npm test` (node --test): **104/104 pass** (67 baseline + 37 new in `test/discovery-routing-207.test.js` and `test/provider-status.test.js`). Covers: catalogue network failure/timeout, HTTP matrix, invalid JSON/schema, empty, empty intersection, oversize, offline fallback labelling, 401 provider-wide vs 403 model-scoped, auto routing (verified tier, 404-catalogue-but-working-inference, 200-catalogue-but-failing-inference, bounded/no duplicate attempts), malformed/empty/oversized inference, timeout + 429 retry, manual exactness/no-switch/retry with identical prompt+attachment text, Gateway opt-in (`'true'` only), auth/origin/size rejection. All tests mock `fetch`; **no real provider was contacted.**

## 7. Security audit (code inspection)
- Gateway opt-in: only exact `ENABLE_VERCEL_AI_GATEWAY==='true'` adds the provider; credentials alone do nothing (tested). Default `false`.
- Sessions: HMAC-SHA256, 7-day expiry, `timingSafeEqual`, HttpOnly, SameSite=Lax, Secure when `NODE_ENV=production`; unauthenticated calls 401 (tested). Password compare is constant-time on equal lengths.
- Same-origin check on POST routes; request body limits (131072 B chat); upstream limits 1 MB (inference), 256 KB (catalogue); error bodies from providers are never forwarded (kind codes only); `usage` whitelisted.
- Secrets: keys read only from server env; grep of the archive found no keys/tokens; `.env` is git-ignored and excluded.
- **Gaps (unchanged):** no login rate-limiting/lockout (use Vercel Firewall rate limit on `/api/auth-login`); no CSRF token beyond same-origin + SameSite; CSP allows `style-src 'unsafe-inline'`; `xlsx` advisory above; no `npm audit` possible offline.

## 8. Not done / blockers
Lockfile, Vite build, live inference, Preview deployment (no authorised Preview action was taken; Production untouched; no Vercel tool was called), browser/tablet QA, and the CORE + six-agent vision (only the bounded planner, approval-gated orchestrator and four deterministic tools exist; no agent expansion was started).
