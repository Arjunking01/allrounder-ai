# Real-bundle browser QA (Chromium via Playwright)

Runs against the **real Vite production bundle** (`dist/`) and the **real `api/` handlers**; only the upstream AI provider is mocked, with fake credentials, bound to loopback.

## Requirements
- Node >= 18.18 (verified with Node 22 / npm 10), npm.
- `playwright` package and a Chromium build (not part of `package.json` on purpose).

## Run (any machine)
```
npm ci
npm run build
npm i --no-save playwright && npx playwright install chromium     # once
node qa/real/server.mjs &                                          # loopback-only mock-provider server, port 4178
npm run qa:real                                                    # = node qa/real/qa.mjs
```
Exit codes: `0` all checks passed, `1` at least one check failed, `2` **BLOCKED** (Playwright, Chromium or the served bundle unavailable; zero checks executed — never a pass).

## Configuration (env)
| Variable | Meaning |
|---|---|
| `QA_PLAYWRIGHT_PATH` | directory of an installed `playwright` package (default: normal resolution from the project) |
| `QA_CHROMIUM_PATH` | explicit Chromium/Chrome executable (default: Playwright's browser cache) |
| `QA_PORT` | QA server port (default 4178) |
| `QA_BASE_URL` | must be `http://` loopback; Production/remote URLs are refused |
| `QA_NO_SANDBOX=0` | drop `--no-sandbox` (default passes it for containers) |

The server refuses to start inside a Vercel environment. Output lists each check per viewport (1024x768, 800x1280, 360x740). Touch-target check: every visible `button, select, [role=button], a[href], input` (not hidden/file) must be >= 44 CSS px in width and height; it also fails if zero controls were measured.

Physical Android tablet: **NOT TESTED** (emulated viewports only).

## Phase 3.7 additions
- `npm run qa:real:extended` runs 100 further checks (routing, approvals, task lifecycle, outage/recovery, 44px/overflow at 1024×768, 800×1280, 360×740). Same env vars as `qa:real`.
- The workspace fixture is created in the OS temp directory (never in the project) and removed on exit.
- `/__ctl` and `/__down?on=0|1|2` are QA-server-only scenario controls (upstream mock, revocation read/write outage).
- Physical Android tablet testing is NOT covered; these are emulated viewports.

## Phase 4.2g storage QA (`qa-storage.py`)
Needs the Vite production build. `QA_STORE=turso-emulated QA_PORT=4179 node qa/real/server.mjs &` + `node qa/real/server.mjs &` (port 4178), then `python3 qa/real/qa-storage.py`. Mocked Hrana/SQLite emulator, NOT live Turso. **Never executed end to end in the sessions documented here** (blocked: no `vite`); the previously reported 197/200 has no preserved result file. Lost-response check: Chromium replays a dropped POST once, so the fault injector drops 2 attempts and the script asserts the server saw 1-2 attempts.

## Phase 4.2n — running QA where no system Chromium exists
`@sparticuz/chromium` (npm) bundles a Chromium binary; install it and `playwright` in a scratch directory OUTSIDE the project and set `QA_CHROMIUM_PATH` to `chromium.executablePath()`. Launch flags that worked: `--no-sandbox --disable-gpu --disable-dev-shm-usage`; do NOT use `--single-process` (multi-context scenarios crash). Python scripts that call `p.chromium.launch()` without a path need a small `sitecustomize.py` shim on `PYTHONPATH` that injects `executable_path`; `qa-runpanel.mjs` needs `playwright` resolvable from the project (symlink it into the un-shipped `node_modules`). `qa-storage.py` now also runs the `excluded` scenario (records the server will not restore are explained and really absent). Storage QA fixtures must use REAL record shapes (the server validates every exported prefix).

## Phase 4.2o
Browser QA was reproduced from a clean extraction of Checkpoint 19 using the recipe above (all suites pass; see `docs/PHASE-4.2O-REPORT.md` §4). Fixtures must be REAL record shapes; `test/phase-42o-real-writer-roundtrip.test.js` guards that at unit level.
