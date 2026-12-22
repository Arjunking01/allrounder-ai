# Google Sheets setup (Phase 3.8 handoff)

STATUS: **IMPLEMENTED, mocked-tested only. NOT connected, NOT live-tested** (no credentials were available). Do not treat Sheets as working until the connection test below returns `ok: true`.

The server reads four environment variables (`api/_lib/sheets.js`). Credentials never reach the browser bundle, API responses, logs or errors.

| Variable | Required | Format |
|---|---|---|
| `GOOGLE_SHEETS_CLIENT_EMAIL` | yes | the service account e-mail, `name@project.iam.gserviceaccount.com` |
| `GOOGLE_SHEETS_PRIVATE_KEY` | yes | the PEM `private_key` from the service-account JSON. Paste it as one line with literal `\n` between lines (the code converts `\n` to real newlines), or with real newlines. Keep the `-----BEGIN/END PRIVATE KEY-----` lines. |
| `GOOGLE_SHEETS_ALLOWED` | yes | comma-separated spreadsheet IDs. Optional tab restriction: `ID:Tab1\|Tab2`. Only these spreadsheets (and tabs) can ever be touched. IDs are the long string in the sheet URL between `/d/` and `/edit`. |
| `GOOGLE_SHEETS_ALLOW_WRITE` | no | exactly `true` enables writing. Anything else = read-only (default). |

## Which Vercel environment
Configure **Preview** (and Development) first, on the existing project `allrounder-ai-phase1-1`. Setting **Production** is your decision and was not touched by this phase. Redeploy a Preview after adding variables. Mark the private key as **Sensitive** if the option is offered.

## Google side
1. Google Cloud Console → create/choose a project → enable **Google Sheets API** (no billing needed for normal quotas).
2. IAM → Service Accounts → create one → Keys → Add key → JSON. Keep that file private; copy `client_email` and `private_key` into the Vercel variables only.
3. Open the target spreadsheet → Share → add the service-account e-mail as **Viewer** (read-only use) or **Editor** (if you enable writing). Without sharing, Google returns 403 and the app reports `sheets_permission_denied`.
4. OAuth scopes used: `spreadsheets.readonly` for reads; `spreadsheets` only for approved writes (and only when `GOOGLE_SHEETS_ALLOW_WRITE=true`). No Drive scope: the account cannot list or open other spreadsheets.

## Test the connection without exposing secrets
Signed in, open `GET /api/sheets-status` (configuration only: reports booleans/counts, never ids, e-mail or key) then `GET /api/sheets-status?probe=1` (real, read-only authentication + metadata call on the first allowed spreadsheet). Expected: `connection.ok: true`. Failure codes: `sheets_bad_credentials`, `sheets_auth_failed`, `sheets_permission_denied`, `sheets_not_found`, `sheets_unreachable`.

## How tasks use it (API-only in this phase; no UI fields yet)
`POST /api/core-task` with `"sheet": {"spreadsheetId": "...", "range": "Sheet1!A1:C20"}` → read (needs your per-call approval). Add `"values": [[...]]` (and optionally `"overwrite": true`) → write proposal (approval card shows the exact range and values). Writes: validated 2-D values of exactly the range size (≤500 cells), `RAW` input (formulas stay text; leading `=+-@` is neutralised), before-image stored, non-empty ranges refused unless `overwrite:true`, identical verified writes refused, and success is reported **only** after reading the range back and matching.

## Limits
Read ≤5000 cells, write ≤500 cells, 15 s per Google call. Token caching is per server instance. The write-operation record (before-image, status) uses the task-store adapter, so it is only as durable as that adapter (see PHASE-3.8-STORAGE-ADR.md).
