#!/data/data/com.termux/files/usr/bin/bash
# One-command full-stack launcher for ALLROUNDER AI on Android Termux:
# Starts (1) local FreeLLMAPI server on port 3001, (2) Cloudflare HTTP/2 tunnel, and (3) scoped Termux bridge runner.
set -euo pipefail

if [ -f "$HOME/.allrounder-bridge.env" ]; then
  # shellcheck disable=SC1090
  source "$HOME/.allrounder-bridge.env"
fi

: "${ALLROUNDER_URL:?Set ALLROUNDER_URL in ~/.allrounder-bridge.env}"
: "${TERMUX_BRIDGE_TOKEN:?Set TERMUX_BRIDGE_TOKEN in ~/.allrounder-bridge.env}"
export DEVICE_ID="${DEVICE_ID:-android-tab-1}"
FREELLMAPI_PORT="${FREELLMAPI_PORT:-3001}"
FREELLMAPI_DIR="${FREELLMAPI_DIR:-$HOME/freellmapi-main}"

PIDS=()
cleanup() {
  for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null || true; done
  command -v termux-wake-unlock >/dev/null 2>&1 && termux-wake-unlock || true
}
trap cleanup EXIT

command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock || true

if [ -f "$FREELLMAPI_DIR/server/dist/index.js" ]; then
  echo "[1/3] Starting FreeLLMAPI server on port ${FREELLMAPI_PORT} ..."
  (cd "$FREELLMAPI_DIR" && PORT="$FREELLMAPI_PORT" npm run start -w server) &
  PIDS+=($!)
  sleep 2
else
  echo "[1/3] Skipping FreeLLMAPI (not built at $FREELLMAPI_DIR/server/dist/index.js)."
fi

echo "[2/3] Starting Cloudflare HTTP/2 tunnel for http://127.0.0.1:${FREELLMAPI_PORT} ..."
cloudflared tunnel --url "http://127.0.0.1:${FREELLMAPI_PORT}" --protocol http2 &
PIDS+=($!)

if [ "${ENABLE_HOURLY_LEADS:-false}" = "true" ]; then
  echo "[bonus] Starting hourly lead-generation loop (every ${LEAD_INTERVAL_MIN:-60} min) ..."
  node "$(dirname "$0")/hourly-leads.mjs" &
  PIDS+=($!)
fi

echo "[3/3] Starting ALLROUNDER AI scoped Termux bridge runner as ${DEVICE_ID} ..."
node "$(dirname "$0")/bridge.mjs"
