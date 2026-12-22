# New environment variables (Phase 4.0)
| Variable | Purpose | Default |
|---|---|---|
| `ALLROUNDER_STRONG_MODELS` | Comma list of model ids (or `providerId:model`) YOU declare strong. Used only for tier ordering; no benchmark is inferred. | none (evidence order) |
| `ALLROUNDER_USER_ADDRESS` | Name used in notifications ("Arjun sir, your task …"). | `Arjun sir` |
Existing `FREELLMAPI_BASE_URL`, `FREELLMAPI_API_KEY`, `FREELLMAPI_PRIORITY` are unchanged; the URL is read at runtime (no rebuild). Use action `config_diagnose` to check shape without exposing the key.
| `TASK_STORE` | `upstash` selects the durable Redis adapter (fails loudly if not configured). | memory |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL` / `KV_REST_API_TOKEN`) | Upstash credentials. Server-side only; never returned or logged. | none |
