# Object-storage decision brief (OWNER DECISION REQUIRED — nothing selected, registered or provisioned)

`ARTIFACT_BACKEND=object` **fails closed** today (`artifact_backend_unavailable`): no provider adapter ships. This brief only helps you choose; it does not choose. Facts below were read from provider pages on 2026-12-16 and **can change** — re-check the provider's pricing page before relying on them. "Free tier" is not a promise of free forever.

## Candidates (S3-compatible, so one adapter shape fits either)
| | Cloudflare R2 | Backblaze B2 |
|---|---|---|
| Free allowance (Standard) | 10 GB-month storage, 1 M Class A (write/list) and 10 M Class B (read) requests per month | First 10 GB storage free (no time limit stated); API transactions free |
| Egress | No egress fees | Free up to 3× your average monthly stored data, then $0.01/GB (free to several partner CDNs) |
| Beyond the free tier | Pay-as-you-go: $0.015/GB-month storage today; Cloudflare's changelog (2026-12-08) announces **$0.0185/GB-month in 2027**; Class A $4.50/M, Class B $0.36/M | ≈$6.95/TB-month storage (billed by byte-hour) |
| Free-tier scope caveat | Free tier applies to Standard storage only (not Infrequent Access) | — |
| Risk of unexpected charges | Overage is billed automatically once limits are exceeded | Overage is billed automatically once limits are exceeded |
| Auth | Access-key pair (S3 API token) | Application key pair |
| Account friction | Needs a Cloudflare account (see "to verify") | Needs a Backblaze account (see "to verify") |

**To verify at signup (not confirmed from the pages read):** whether each provider requires a payment method on file even for the free tier. If either does, that conflicts with "no cards / no paid fallback" unless you explicitly accept it; that is your call, not engineering's.
Project-boundary note: R2 is only a storage service; it is **not** the rejected "Cloudflare Worker / Wrangler / D1 gateway" and would not change that decision, but you may prefer to keep the vendors separate.

## What a free-only guarantee requires regardless of provider
Provider free tiers do not stop overage billing by themselves. Guards the project already has: per-mission and per-file byte/count limits enforced by the ArtifactStore ledger. Guards to add before any live use: an account-wide byte cap in the app, a provider-side billing alert/spend cap if offered, and a documented kill-switch (`ARTIFACT_BACKEND` unset → local-only).

## Engineering work after you decide (estimate, not started)
1. Provider adapter implementing the existing `ObjectBackend` provider contract (`put/head/get/delete/list` + failure classes incl. `object_timeout` as UNCERTAIN) — S3 SigV4 signing can use Node `crypto`, **no new dependency**.
2. Must pass the shared contract suite `test/artifact-contract.js` and the 4.2n fault tests, then a live run analogous to `npm run live:turso` against a disposable bucket.
3. Secrets only in deployment env vars; never in the repo, ZIP, logs or chat.
Rough effort: one focused session for adapter + contract tests; the live run needs your bucket and keys.

## Decision needed from you
(a) Which provider, or "defer"; (b) whether a payment method on file is acceptable for a free tier; (c) the account-wide byte cap. Until then Phase 4.2's object-storage requirement stays **BLOCKED** and the fail-closed behaviour stays.
