#!/data/data/com.termux/files/usr/bin/bash
# One-command launcher for ALLROUNDER AI on Android Termux:
# Starts cloudflared HTTP/2 tunnel for local FreeLLMAPI (port 3001) + scoped Termux bridge runner.
set -euo pipefail

: "${ALLROUNDER_URL:?Set ALLROUNDER_URL=https://your-app.vercel.app}"
: "${TERMUX_BRIDGE_TOKEN:?Set TERMUX_BRIDGE_TOKEN=your-bridge-secret}"
export DEVICE_ID="${DEVICE_ID:-android-tab-1}"
FREELLMAPI_PORT="${FREELLMAPI_PORT:-3001}"

echo "[1/2] Starting Cloudflare HTTP/2 tunnel for http://127.0.0.1:${FREELLMAPI_PORT} ..."
cloudflared tunnel --url "http://127.0.0.1:${FREELLMAPI_PORT}" --protocol http2 &
TUNNEL_PID=$!
trap 'kill "$TUNNEL_PID" 2>/dev/null || true' EXIT

echo "[2/2] Starting ALLROUNDER AI scoped Termux bridge runner as ${DEVICE_ID} ..."
node "$(dirname "$0")/bridge.mjs"
