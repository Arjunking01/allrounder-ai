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
tunnel_log() {
  local last_tunnel_url=""
  while IFS= read -r line; do
    printf '%s\n' "$line"
    tunnel_url="$(printf '%s\n' "$line" | grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' | head -n 1 || true)"
    if [ -n "$tunnel_url" ] && [ "$tunnel_url" != "$last_tunnel_url" ]; then
      last_tunnel_url="$tunnel_url"
      if command -v termux-clipboard-set >/dev/null 2>&1; then
        termux-clipboard-set "$tunnel_url" >/dev/null 2>&1 || true
      fi
      if command -v termux-notification >/dev/null 2>&1; then
        termux-notification --title "FreeLLMAPI tunnel URL" --content "$tunnel_url" >/dev/null 2>&1 || true
      fi
    fi
  done
}
tunnel_loop() {
  local tunnel_pid=""
  stop_tunnel() {
    if [ -n "$tunnel_pid" ]; then kill "$tunnel_pid" 2>/dev/null || true; fi
    exit 0
  }
  trap stop_tunnel INT TERM
  while true; do
    cloudflared tunnel --url "http://127.0.0.1:${FREELLMAPI_PORT}" --protocol http2 > >(tunnel_log) 2>&1 &
    tunnel_pid=$!
    wait "$tunnel_pid" || true
    tunnel_pid=""
    echo "[tunnel] cloudflared stopped; restarting in 3 seconds ..."
    sleep 3
  done
}
tunnel_loop &
PIDS+=($!)

if [ "${ENABLE_HOURLY_LEADS:-false}" = "true" ]; then
  echo "[bonus] Starting hourly lead-generation loop (every ${LEAD_INTERVAL_MIN:-60} min) ..."
  node "$(dirname "$0")/hourly-leads.mjs" &
  PIDS+=($!)
fi

echo "[3/3] Starting ALLROUNDER AI scoped Termux bridge runner as ${DEVICE_ID} ..."
node "$(dirname "$0")/bridge.mjs"
