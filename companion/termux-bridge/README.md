# ALLROUNDER AI — Termux Local Bridge & FreeLLMAPI Setup

Run this on your Android tablet inside **Termux** so ALLROUNDER AI can use your local FreeLLMAPI gateway, execute strictly allowlisted tablet actions, and optionally submit explicitly approved tasks to the Mika app. The bridge polls outbound; it opens no inbound ports.

## 1. Prerequisites in Termux
```bash
pkg update && pkg install nodejs termux-api cloudflared python git pipx
```
Install the **Termux:API** companion app on Android so `termux-open-url`, `termux-notification`, and `termux-clipboard-set` work.

## Optional: connect Mika
Mika remains a separate Android app; this integration invokes its official CLI instead of copying Mika's app code. Install Mika on the phone, configure a model, and enable **Settings → Use from other AIs → Other ways to connect → Connect through Wi-Fi**. Use only a trusted private network.

Install the CLI version matching the Mika APK (example: v0.1.68):
```bash
pipx install 'git+https://github.com/wangzan101/Mika.git@v0.1.68#subdirectory=companions/mika'
pipx ensurepath
mika --version
```
Restart Termux if the `mika` command is not yet on your `PATH`.

In Mika's **Command line and Skill** settings, copy the CLI token. Store only the raw token in a private Termux file:
```bash
mkdir -p "$HOME/.config/mika"
read -rsp 'Paste Mika CLI token: ' MIKA_TOKEN; echo
printf '%s' "$MIKA_TOKEN" > "$HOME/.config/mika/token"
unset MIKA_TOKEN
chmod 600 "$HOME/.config/mika/token"
```
Set these in `~/.allrounder-bridge.env`, using the Wi-Fi address shown by Mika and the actual version you installed:
```bash
MIKA_URL="http://192.168.1.23:8765"
MIKA_TOKEN_FILE="$HOME/.config/mika/token"
# Optional: full path to mika_cli.py; without this, the installed `mika` command is used.
# MIKA_CLI_PATH="$HOME/path/to/Mika/companions/mika/scripts/mika_cli.py"
```
The ALLROUNDER UI's **Termux Tablet Bridge → Check Mika Status** queues the official `doctor --json` check. **Start a Mika task** requires a fresh Level-3 user confirmation; optionally wait up to 90 seconds for a task update. Completed task receipts can request a redacted **task export**. Mika still applies its own confirmation rules. Never share the token or expose the plain-HTTP connection outside a trusted private network.

## 2. Configure Vercel Environment Variables (Owner Console Only)
- `APP_USERNAME` (optional) + `APP_PASSWORD` + `SESSION_SECRET`
- `ENABLE_STABLE_OWNER_ID=true` (recommended so re-login never locks you out of missions/backups)
- `TERMUX_BRIDGE_TOKEN` (generate a random 32+ char secret)
- `TASK_STORE=turso`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` (after `npm run live:turso` passes 14/14)

## 3. Start FreeLLMAPI + Cloudflare Tunnel + Termux Bridge
```bash
# Terminal 1: start your local FreeLLMAPI server on port 3001
# Terminal 2: expose it securely via HTTP/2 tunnel
cloudflared tunnel --url http://127.0.0.1:3001 --protocol http2

# Terminal 3: start the scoped Termux bridge runner
export ALLROUNDER_URL="https://your-allrounder-app.vercel.app"
export TERMUX_BRIDGE_TOKEN="same-secret-as-vercel"
export DEVICE_ID="android-tab-1"
node companion/termux-bridge/bridge.mjs
```

## Security Guarantees
- Uses `execFile` only (never a shell), strictly limited to the six allowlisted actions in `api/_lib/termux-bridge.js`; Mika requests run through its CLI, not arbitrary commands.
- Mika task submissions require explicit Level-3 confirmation in ALLROUNDER and remain subject to Mika's own confirmation rules.
- Every job is single-use nonce protected, expires within 15 minutes, redacts secret-like text, and requires explicit Level-3 user confirmation for `termux.run_approved_test`.
