# Environment variable NAMES (never put values in chat, source or docs)
| Name | Purpose |
|---|---|
| TASK_STORE | `memory` (default) / `file` / `upstash` / `turso` — opt-in; a selected-but-unconfigured shared store throws instead of falling back |
| TURSO_DATABASE_URL | Turso database URL (`libsql://…` or `https://…`), set only in the deployment dashboard |
| TURSO_AUTH_TOKEN | Turso database token (secret), deployment dashboard only |
| UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN (or KV_REST_API_URL / KV_REST_API_TOKEN) | Optional Upstash adapter |
| TASK_STORE_DIR | FileAdapter directory (single host) |
Others: see docs/ENVIRONMENT-VARIABLES-4.0.md (still current for gateway/session variables).
## Migration / rollback
Migrate memory/file -> Turso: export metadata (Storage panel), set TASK_STORE=turso + the two variables, redeploy (schema is created automatically, idempotent), import the export (preview -> confirm). Roll back: set TASK_STORE back, redeploy; an import can be undone with "Undo import" (journaled); dropping the Turso table needs `rollbackMigration({confirm:'DROP kv'})` after an export. Code rollback: baseline 069bbf82…4467 (previous checkpoint).


## ARTIFACT_BACKEND (added 2026-12-10)
`local` or unset: explicit local-only mode (not globally durable). `object`: requires a provider adapter; **none ships**, so the app fails closed with `artifact_backend_unavailable`. No provider credentials are defined yet.
