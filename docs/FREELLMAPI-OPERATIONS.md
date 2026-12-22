# FreeLLMAPI operations note (2026-12-05)
FreeLLMAPI runs on the owner's own device (e.g. Termux, port 3001). A Cloudflare **Quick Tunnel** (`*.trycloudflare.com`) may expose it; that is NOT a Worker and NOT part of this repo. Quick Tunnel URLs change on restart, so FREELLMAPI_BASE_URL (must end in /v1) must be updated and the Vercel deployment redeployed after any restart. Closing Termux stops inference.
Env names: FREELLMAPI_BASE_URL, FREELLMAPI_API_KEY (the unified key of that instance), FREELLMAPI_MODELS (optional allowlist of REAL ids), FREELLMAPI_PRIORITY. Never paste keys into chat.
Diagnose (signed-in): GET /api/models → `diagnosis.class` ∈ catalogue_ok | auth_rejected | tunnel_or_origin_down | gateway_unreachable | invalid_catalogue | empty_catalogue | allowlist_mismatch | rate_limited | provider_failure. GET /api/models?probe=1 additionally sends one tiny real chat completion; only `inference.ok:true` proves inference.

## Safe diagnostic procedure (no secrets leave your devices)
1. On the device running FreeLLMAPI, confirm it is up and note the CURRENT tunnel URL (Quick Tunnel URLs change on restart). The base URL must end in `/v1`.
2. In Vercel, check which environment you are testing (Production vs Preview): `FREELLMAPI_BASE_URL` and `FREELLMAPI_API_KEY` must exist in THAT environment, and the deployment must be redeployed after any change. Do not paste the key anywhere else.
3. Signed in to the app, open `/api/models` and read `diagnosis.class`:
   - `auth_rejected` → URL reachable, key refused (re-enter the instance's unified key in Vercel, redeploy);
   - `key_unusable` → value contains spaces/line breaks; no credential was sent;
   - `tunnel_or_origin_down` / `gateway_unreachable` → FreeLLMAPI or the tunnel is down or the URL changed;
   - `allowlist_mismatch` / `empty_catalogue` / `invalid_catalogue` → model list problems;
   - `catalogue_ok` → authentication works; this does NOT prove inference.
4. Open `/api/models?probe=1`: expect `diagnosis.inference.ok: true` and `class: inference_ok`. This sends one tiny real chat completion and is the only proof of inference.
Live verification of the real tunnel was NOT possible from the build environment (BLOCKED — live gateway verification unavailable).
