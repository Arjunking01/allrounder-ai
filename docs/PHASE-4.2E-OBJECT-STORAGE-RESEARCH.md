# Phase 4.2e — Artifact object-storage research (retrieved 2026-12-10)

Sources are the providers' own documentation/pricing pages, retrieved 2026-12-10. Figures change; **re-verify before any account setup**. Nothing here creates an account, provisions a bucket or selects a paid service. **This is a recommendation for owner decision, not a selection. No real provider adapter is implemented.**

## Official facts

| | Vercel Blob (Hobby) | Cloudflare R2 (Free) | Supabase Storage (Free) |
|---|---|---|---|
| Recurring free allowance | 1 GB storage; 10K simple ops (reads); 2K advanced ops (put/copy/list/TTL/store creation); 10 GB Blob data transfer; per month. Hobby allowance is shared across the Vercel project | 10 GB-month storage; 1M Class A (writes/lists); 10M Class B (reads/heads); egress free. Free tier is Standard storage only | 1 GB file storage; 5 GB egress + 5 GB cached egress; org-wide quotas |
| Max object | NOT retrieved (UNKNOWN: check size limits + serverless request-body limit; client uploads bypass the function) | NOT retrieved for single PUT (UNKNOWN here) | 50 MB per upload on Free (official pricing table) |
| What happens at the limit | "You will not pay for any additional usage", but Blob becomes inaccessible until 30 days pass (official Hobby text). Hard stop, no overage | Usage beyond free is billed pay-as-you-go ($4.50/M Class A, $0.36/M Class B, $0.015/GB-mo). No hard cap documented in what was retrieved (UNKNOWN) | Free plan restriction when over quota (community reports show HTTP 402 and a platform-applied restriction); overage billing is a paid-plan feature |
| Inactivity | none stated | none stated | **Free projects pause after 1 week of inactivity**; 2 active projects max |
| Card / account | Same Vercel account the app already uses; no separate service. Hobby is non-commercial/personal only | Needs an "R2 subscription" through a checkout flow. **Whether a card is mandatory: UNKNOWN from retrieved text.** Guardian likely involved | New Supabase org/project; card requirement UNKNOWN |
| Access control | Private stores exist (private and public priced the same for storage/ops) | Private buckets by default; S3-compatible credentials server-side | Private buckets; policies |
| API / lock-in | Proprietary REST/SDK (`@vercel/blob`) = new dependency needing approval | S3-compatible: most portable | S3-compatible endpoint + proprietary REST |
| Notable | Dashboard interactions count as advanced ops. Pricing page was last updated Nov 2026 | **Standard-storage price rises to $0.0185/GB-mo from 2027 (changelog 2026-12-08)**; irrelevant inside the free tier | Pausing is a real reliability risk for an artifact store |

## Assessment (for owner decision)
- **Vercel Blob Hobby** best matches "free-only, no automatic paid overage" (hard stop) and needs no extra account, but **2,000 writes/month is the binding limit** (each artifact put = 1; `list`/reconcile = 1) and the max-object/serverless-body limits must be confirmed before use. Adds a dependency: needs approval.
- **R2** has by far the largest free allowance and free egress and is the most portable, but overage is **billed automatically** (conflicts with the free-only rule unless the owner is prepared to guarantee staying inside the tier) and card requirement is unverified.
- **Supabase Storage** is weakest for this use: 1-week inactivity pause, 50 MB cap, restriction behaviour at limits.
- Not recommended on headline storage alone: R2's 10 GB looks best but its free-only risk is the overage model.
- Decision needed from owner: which provider (if any), and approval for the matching adapter dependency. Until then `ARTIFACT_BACKEND=object` fails closed and local-only mode stays labelled local.

## Turso (settled; facts re-verified 2026-12-10)
Free plan: 100 databases, 5 GB, 500M monthly row reads, 10M monthly row writes, 1-day PITR, no credit card. Supabase announced acquiring Turso on 2 Oct 2026; Supabase states Turso "will continue operating". **No change to the decision.** Re-check before any account setup.
Quota response: official `docs.turso.tech/billing-details` states over-quota queries fail "indicated by the BLOCKED error code". The exact data-plane HTTP status/JSON body is **not officially documented** (a third-party site claims 429; unverified). Detection therefore remains **PROVISIONAL, LIVE NOT TESTED**: a BLOCKED/quota wording is quota; plain 429 is rate limit.
