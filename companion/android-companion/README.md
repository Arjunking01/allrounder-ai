# ALLROUNDER AI Android Companion

A small Kotlin Android client for the ALLROUNDER web app and its authenticated outbound device bridge. The app is designed to be built by the repository owner from source; the GitHub Actions workflow uploads an unsigned-by-owner debug APK artifact (Android's debug signing is temporary and runner-generated).

## Build your APK for free

1. Open the repository's **Actions** tab and select **Build Android Companion APK**.
2. Select **Run workflow** on the default branch and wait for the `Build and test` job to finish.
3. Download the `allrounder-companion-debug` artifact from that run, extract it, and install `allrounder-companion-debug.apk` on your Android 9+ device.
4. Android may require enabling installation for the browser or file manager used to open the APK. The workflow builds from this repository; it does not download a prebuilt ALLROUNDER APK.

The app targets/compiles against Android 15 (API 35), with `minSdk 28`. The workflow runs JVM unit tests and `assembleDebug`.

## Connect the web app and bridge

1. Open the companion, choose **Settings**, and set `ALLROUNDER_URL` to the exact site you own. The default is `https://allrounder-ai-phase1-1.vercel.app/`.
2. Set `TERMUX_BRIDGE_TOKEN` to the bridge token configured on your ALLROUNDER server. Choose a stable `DEVICE_ID` (3–64 letters, numbers, `.`, `_` or `-`).
3. Set `FREELLMAPI_LOCAL_URL` to the FreeLLMAPI `/v1` endpoint. The default is `http://127.0.0.1:3001/v1`. For a LAN inference server use a private IP (for example `http://192.168.1.20:3001/v1`). Configure the optional `FREELLMAPI_API_KEY` only when your local server requires it.
4. Tap **Bridge** to start the foreground poller. A persistent notification includes a **Stop** action. Basic native actions are open-configured-site URL, clipboard, toast, and notification. The native runner never claims Termux-only Mika or diagnostic jobs.

The WebView loads only the configured ALLROUNDER origin; navigation, ordinary resources, and JavaScript network APIs are constrained to that origin and the configured local model origin. Downloads require a user-selected destination and reject redirects. `ACTION_SEND` text is inserted only into a visible, non-password input on that configured site; it is not submitted automatically. File upload uses Android's system picker.

## Background app tasks (optional)

The Level-3 `android.bg_task` action requires the signed-in user to explicitly approve each task in ALLROUNDER before it enters the queue. It is not enabled by merely starting the bridge.

1. Install and start the official **Shizuku** manager app. In Self-check, **Open Shizuku Wireless Debugging setup** jumps to its on-device pairing/start flow (Android 11+; no PC); keep the Shizuku server active.
2. In the companion, open **Self-check** and request Shizuku permission. Enable **ALLROUNDER Accessibility** only if you intend to use app control; Android shows the system consent screen and requires you to enable it manually.
3. In ALLROUNDER's device bridge panel, choose **Run bounded background app task (Level 3)**, enter the target app package and goal, and check the explicit approval box.

The shell helper is a Shizuku user service (uid 2000). Its Wireless Debugging startup path is through Shizuku's official pairing/start flow; this app does not implement its own ADB pairing protocol. A device/OEM may deny background virtual displays. In that case the helper retries without trusted/own-focus flags and reports `fallbackMode`; fallback mode disables back injection. If Shizuku or Accessibility is unavailable, the task stops safely.

The task runner is bounded to 15 steps and 90 seconds. It sends filtered accessibility text only to the explicitly configured loopback/private-LAN FreeLLMAPI endpoint. It never sends UI content to the ALLROUNDER server: the receipt contains only status, step count, and fallback mode.

## Security and privacy

- `ALLROUNDER_URL`, `TERMUX_BRIDGE_TOKEN`, `DEVICE_ID`, `FREELLMAPI_LOCAL_URL`, and `FREELLMAPI_API_KEY` are stored with AndroidX `EncryptedSharedPreferences`; Android backup is disabled. Credentials are not passed into the WebView, logged, or included in bridge receipts.
- The app makes outbound requests only to the configured ALLROUNDER origin and a validated loopback/private-LAN local model endpoint. WebView subresources, bridge actions, model redirects, and downloads are constrained to those destinations. Local HTTP is enabled to support self-hosted endpoints.
- No notification-listener permission/service is declared, so notification contents (including OTP notifications) are not read. No screenshot API is used; virtual-display image buffers are immediately discarded and never decoded or saved.
- Accessibility is off until the owner opts in. `isPassword` nodes, OTP/secret-like text, financial package families, payment/permission/consent UI, and non-target/system windows are refused. There is no auto-approval of payment, permission, or OS consent dialogs.
- There are no analytics, advertising, voice-ASR, Feishu, PRoot/GPL sandbox, or bundled third-party `.so` files.
- The allowed package-name denylist is defense in depth, not a financial-app classifier. Do not select financial apps or tasks that handle credentials. Android/OEM permission behavior and virtual-display isolation vary; run Self-check and supervise the first use.

## Project and licensing

The Android module is nested under `companion/android-companion/`; it adds no Vercel API function. The repository's existing top-level `api/*.js` cap is preserved. No paid model fallback is configured.

Virtual Display, shell-helper, accessibility, and bounded-loop architecture is informed by the Apache-2.0 Mika project; see `LICENSE` and `NOTICE`. **Shizuku API 13.1.5 is MIT-licensed according to its published repository/POM, not Apache-2.0**; its notice is included in `NOTICE`.
