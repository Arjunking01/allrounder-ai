# Storage durability and sandbox options (Phase D.4C) — DECISION PENDING, nothing provisioned

Status: the artifact store is **host-local** (see FILE-WORKSPACE.md). No external store or sandbox is configured, purchased or contacted. Figures below are from general knowledge and were NOT re-verified live; check each provider's current pricing and terms before choosing.

## Shared artifact storage (needed for cross-instance durability)
The `ArtifactStore` keeps bytes behind a small surface (put/read/remove/list on blob ids; metadata in the KV adapter), so an object-store backend can be added without touching missions or the workspace engine. Needed first: a **shared KV adapter** too, because metadata is currently per-process (MemoryAdapter) or same-host (FileAdapter).

| Option | Cross-instance | Privacy/ownership | Cost/limits (verify) | Complexity |
|---|---|---|---|---|
| Vercel Blob (private store) | yes | private access via server only; same vendor as hosting | free allowance then paid; size limits apply | low (SDK + env token) |
| S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2) | yes | private bucket, server-side access keys, per-owner prefixes | R2/B2 have free tiers; S3 pay-per-use | medium (signing, keys) |
| Database blob/KV (Postgres/Upstash/Redis) | yes | server-side only | free tiers small; large blobs poor fit | medium; fine for metadata, not for 25 MB files |
| Self-hosted disk (FileAdapter + persistent volume) | same host only | full control | host cost | none; not for serverless |
| Keep host-local + export | no | private | free | current state; user must download releases |

Recommendation (for owner approval): metadata via a shared KV (e.g. Upstash Redis free tier or Vercel KV equivalent) and bytes via a private object store; keep retention/cleanup via `cleanupMission`. Add per-owner key prefixes, server-only credentials, and a backup/export path. Requires: account creation, credentials (owner-provided via environment variables, never pasted into chat), and a new adapter test suite including cross-instance tests.

## Isolated execution of uploaded project tests/builds
Required properties: no host filesystem or secrets access, no network by default, CPU/memory/time limits, ephemeral per-run, output captured and size-capped, explicit user approval per run.

| Option | Notes |
|---|---|
| Vercel Sandbox / similar hosted microVM sandboxes | purpose-built; paid or limited beta; needs account setup |
| Container runner (Docker/gVisor/Firecracker) on a self-managed host | strongest control; needs infrastructure |
| GitHub Actions on a private repo | works for CI-style tests; uploads source to a third party — needs explicit approval |
| Browser WASM runtimes | limited to simple JS; not equivalent to npm test/build |
| Run inside the app's serverless function | **Rejected**: not an isolation boundary |

Until one is approved and tested, project test/build execution is **BLOCKED**; the app reports this in every evidence view and release manifest.

## Update 3.9L — sandbox facts re-checked (2026-12-06; nothing provisioned, nothing purchased)
Sources retrieved today: Vercel docs "Vercel Sandbox pricing and quotas" (last updated 2026-09-10) and Vercel changelog (2026-08-05); secondary blog for session limits.
- **Vercel Sandbox** is a first-party option because the app already runs on Vercel. Hobby includes a monthly quota (docs: 5 h Active CPU, 420 GB-h memory, 20 GB network, 5,000 creations); beyond it, creation pauses until the next cycle. Pro is metered (Active CPU $0.128/h). A secondary source reports Hobby sessions capped at 45 minutes — verify on the official page before relying on it.
- The changelog says the **full egress firewall is available on Hobby** (deny-all / allow-listed domains), which matches the "network disabled by default" requirement.
- Vercel states **Hobby is for non-commercial personal use**; confirm your use fits before relying on it.
- Vendor claims about isolation were **not independently tested**. Integration code (create sandbox → copy approved workspace in → run test command with deny-all network → capture size-limited logs → destroy) is **NOT BUILT**; project test/build execution stays **BLOCKED**.
- Decision required from you: approve (or reject) provisioning Vercel Sandbox on your account. Until then `SANDBOX_STATUS` stays BLOCKED and no uploaded code is executed.
