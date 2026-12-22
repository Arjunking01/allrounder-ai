# Login rate limiting — recommendation (NOT applied; Production untouched)
Sources (Vercel docs, last updated 2026-08-28): WAF Rate Limiting is available on all plans; Hobby allows 1 rate-limit rule (within 3 custom rules) and, per Vercel's course material, windows up to 10 minutes; counters are tracked PER REGION, so this is not a single global counter; priced usage-based (check WAF usage/pricing before enabling).
Proposed rule (owner applies in Dashboard → Firewall, or review via Preview first): match `POST /api/auth-login`; key = IP; e.g. 10 requests / 10 min; action = Rate Limit (429). Roll out: create as log-only → watch traffic → switch to rate-limit. Rollback: disable rule.
Not provided: app-level account/session limiter (per-instance memory would not be global; a shared store e.g. KV is needed — paid/new infra, so not added). IP keys can be shared (NAT) or rotated by attackers; the app's password strength remains the primary defence.

## Phase 3.2 review (no change made; owner action required)

Unchanged: login adds only a per-instance failure delay. That is friction, not a rate limit. Distinctions: **per-instance** counters (in-memory) reset on cold start and are not shared; **per-region WAF counters** are shared inside a region only; **truly global** counters need a shared store, which this project does not have and which was not purchased. Because the app is a single-password gate, account-level and IP-level limits are the same account; only IP-level limiting is meaningful.
Plan: (1) owner creates a Vercel Firewall rate-limit rule for `POST /api/auth-login` (e.g. 5 requests / 1 minute / IP, action: deny) in the Vercel dashboard — Production firewall was NOT touched by this phase; (2) after the rule exists, verify with a controlled burst against a Preview URL; (3) optionally, once an owner-approved shared store exists, add an account-level lockout counter via the `TaskStore` adapter interface.

## Phase 3.3 review (no change made; owner action still required)

No code change to login throttling. The distinctions, precisely:

| Limit type | Exists in this build? | Reach |
|---|---|---|
| Per-process failure delay (`LOGIN_FAILURE_DELAY_MS`, default 400 ms) | Yes | One server instance only; resets on cold start. Friction, not a limit. |
| Per-region WAF counter (Vercel Firewall rate-limit rule) | **No** (owner must create it) | Counted per Vercel region; NOT one global counter. |
| IP-level limit | Only via the WAF rule above | Shared NATs and rotating IPs reduce its value. |
| Account-level limit | No | This is a single-password gate, so account-level = IP-agnostic global lockout; it needs a shared store (not configured). |
| Truly global limit | No | Requires a shared atomic store (see docs/PHASE-3.3-STORAGE.md). Not purchased or created. |

Exact owner action (optional, free-tier compatible per Vercel docs): Dashboard → Project → Firewall → add a rate-limit rule for `POST /api/auth-login`, key = IP, e.g. 5 requests / 1 minute, start in log-only mode, then enforce. The rule is not published by this phase; Production configuration was not touched. Limitation: per-region counters, so an attacker spread across regions gets a limit per region. Phase 3.3 *does* make a leaked session cookie revocable (see SECURITY.md), which is separate from password brute-force limiting.
