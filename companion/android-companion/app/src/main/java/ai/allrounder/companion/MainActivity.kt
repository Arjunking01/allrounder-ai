package ai.allrounder.companion

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewFeature
import androidx.webkit.WebViewCompat
import androidx.webkit.WebSettingsCompat
import ai.allrounder.companion.diagnostics.SelfCheckActivity
import ai.allrounder.companion.files.DownloadsHandoffActivity
import ai.allrounder.companion.security.NetworkPolicy
import ai.allrounder.companion.security.SafetyPolicy
import ai.allrounder.companion.security.SecretStore
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class MainActivity : AppCompatActivity() {
    private lateinit var store: SecretStore
    private lateinit var web: WebView
    private var fileCallback: android.webkit.ValueCallback<Array<Uri>>? = null
    private var shareText: String? = null
    private var pendingDownloadUrl: String? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = SecretStore(this)
        window.statusBarColor = Color.rgb(16, 17, 22)
        window.navigationBarColor = Color.rgb(16, 17, 22)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(16, 17, 22))
        }
        val toolbar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(8, 8, 8, 8)
        }
        toolbar.addView(button("FILES") {
            startActivity(Intent(this, DownloadsHandoffActivity::class.java))
        }, weightParams())
        toolbar.addView(button("Settings") { showSettings() }, weightParams())
        toolbar.addView(button("Bridge") { toggleBridge() }, weightParams())
        toolbar.addView(button("Self-check") {
            startActivity(Intent(this, SelfCheckActivity::class.java))
        }, weightParams())
        root.addView(toolbar, LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)

        web = WebView(this).apply {
            setBackgroundColor(Color.rgb(16, 17, 22))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.javaScriptCanOpenWindowsAutomatically = false
            settings.setSupportMultipleWindows(false)
            settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
            CookieManager.getInstance().setAcceptCookie(true)
            CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                    !NetworkPolicy.sameServerOrigin(request.url.toString(), store.allrounderUrl())

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                    if (NetworkPolicy.isAllowedWebRequest(request.url.toString(), store.allrounderUrl(), store.localModelUrl())) return null
                    return WebResourceResponse("text/plain", "UTF-8", 403, "Blocked by local network policy", emptyMap(), null)
                }

                override fun onPageFinished(view: WebView, url: String) {
                    CookieManager.getInstance().flush()
                    injectSharedTextIfPresent()
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: android.webkit.PermissionRequest) {
                    request.deny()
                }

                override fun onGeolocationPermissionsShowPrompt(
                    origin: String,
                    callback: android.webkit.GeolocationPermissions.Callback
                ) {
                    callback.invoke(origin, false, false)
                }

                override fun onShowFileChooser(
                    webView: WebView,
                    callback: android.webkit.ValueCallback<Array<Uri>>,
                    params: FileChooserParams
                ): Boolean {
                    fileCallback?.onReceiveValue(null)
                    fileCallback = callback
                    return try {
                        startActivityForResult(params.createIntent(), REQUEST_FILE)
                        true
                    } catch (_: Exception) {
                        fileCallback = null
                        false
                    }
                }
            }
            setDownloadListener(DownloadListener { url, _, contentDisposition, mimeType, _ ->
                if (!NetworkPolicy.sameServerOrigin(url, store.allrounderUrl())) {
                    Toast.makeText(context, "Download blocked by the configured-server policy.", Toast.LENGTH_SHORT).show()
                } else {
                    pendingDownloadUrl = url
                    startActivityForResult(
                        Intent(Intent.ACTION_CREATE_DOCUMENT)
                            .addCategory(Intent.CATEGORY_OPENABLE)
                            .setType(mimeType?.takeIf { it.isNotBlank() } ?: "application/octet-stream")
                            .putExtra(Intent.EXTRA_TITLE, android.webkit.URLUtil.guessFileName(url, contentDisposition, mimeType)),
                        REQUEST_DOWNLOAD
                    )
                }
            })
        }
        root.addView(web, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(web, requestGuardScript(), setOf("*"))
        } else {
            web.settings.javaScriptEnabled = false
            Toast.makeText(this, "This WebView lacks the required request-isolation feature; JavaScript is disabled.", Toast.LENGTH_LONG).show()
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SAFE_BROWSING_ENABLE)) {
            WebSettingsCompat.setSafeBrowsingEnabled(web.settings, true)
        }

        val requestedUrl = intent?.getStringExtra(EXTRA_CONFIGURED_URL)
        web.loadUrl(requestedUrl?.takeIf { NetworkPolicy.sameServerOrigin(it, store.allrounderUrl()) } ?: store.allrounderUrl())
        handleShareIntent(intent)
    }

    private fun requestGuardScript(): String {
        fun origin(value: String): String {
            val uri = Uri.parse(value)
            val port = uri.port.takeIf { it != -1 && it != (if (uri.scheme == "https") 443 else 80) }?.let { ":$it" }.orEmpty()
            return "${uri.scheme}://${uri.host}$port"
        }
        val origins = listOf(store.allrounderUrl(), store.localModelUrl())
            .map(::origin).distinct().joinToString(",") { JSONObject.quote(it) }
        return """
            (() => {
              const allowed = new Set([$origins]);
              const permits = (value, socket=false) => {
                try {
                  const u = new URL(value instanceof Request ? value.url : String(value), location.href);
                  if (socket && u.protocol === 'ws:') u.protocol = 'http:';
                  if (socket && u.protocol === 'wss:') u.protocol = 'https:';
                  return allowed.has(u.origin);
                } catch (_) { return false; }
              };
              const block = () => { throw new DOMException('Blocked by ALLROUNDER network policy','SecurityError'); };
              const nativeFetch = window.fetch.bind(window);
              Object.defineProperty(window,'fetch',{configurable:false,writable:false,value:(input,init={}) =>
                permits(input) ? nativeFetch(input instanceof Request ? new Request(input,{...init,redirect:'error'}) : input,{...init,redirect:'error'})
                  : Promise.reject(new TypeError('Blocked by ALLROUNDER network policy'))});
              const NativeXHR = window.XMLHttpRequest;
              const xhrOpen = NativeXHR.prototype.open;
              Object.defineProperty(NativeXHR.prototype,'open',{configurable:false,writable:false,value:function(method,url,...rest) {
                if (!permits(url)) block();
                return xhrOpen.call(this,method,url,...rest);
              }});
              Object.defineProperty(window,'XMLHttpRequest',{configurable:false,writable:false,value:NativeXHR});
              for (const name of ['WebSocket','EventSource']) {
                const Native = window[name];
                if (Native) Object.defineProperty(window,name,{configurable:false,writable:false,
                  value:new Proxy(Native,{construct(target,args) {
                    if (!permits(args[0],true)) block();
                    return Reflect.construct(target,args);
                  }})});
              }
              if (navigator.sendBeacon) {
                const beacon = Navigator.prototype.sendBeacon;
                Object.defineProperty(Navigator.prototype,'sendBeacon',{configurable:false,writable:false,
                  value:function(url,data) { return permits(url) && beacon.call(this,url,data); }});
              }
              if (navigator.serviceWorker) {
                Object.defineProperty(ServiceWorkerContainer.prototype,'register',{configurable:false,writable:false,
                  value:() => Promise.reject(new TypeError('Service workers are disabled by local policy'))});
              }
              for (const name of ['Worker','SharedWorker','RTCPeerConnection','WebTransport']) {
                if (window[name]) Object.defineProperty(window,name,{configurable:false,writable:false,value:class {
                  constructor() { block(); }
                }});
              }
              Object.defineProperty(window,'open',{configurable:false,writable:false,value:() => null});
            })();
        """.trimIndent()
    }


    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val requestedUrl = intent.getStringExtra(EXTRA_CONFIGURED_URL)
        if (requestedUrl != null && NetworkPolicy.sameServerOrigin(requestedUrl, store.allrounderUrl())) web.loadUrl(requestedUrl)
        else handleShareIntent(intent)
    }

    @Deprecated("WebView file chooser result")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQUEST_FILE) {
            val result = if (resultCode == RESULT_OK) WebChromeClient.FileChooserParams.parseResult(resultCode, data) else null
            fileCallback?.onReceiveValue(result)
            fileCallback = null
        } else if (requestCode == REQUEST_DOWNLOAD) {
            val url = pendingDownloadUrl
            pendingDownloadUrl = null
            if (resultCode == RESULT_OK && data?.data != null && url != null) copyDownload(url, data.data!!)
        }
    }

    @Deprecated("Permission result")
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQUEST_NOTIFICATION && grantResults.firstOrNull() == android.content.pm.PackageManager.PERMISSION_GRANTED) {
            startBridge()
        }
    }

    private fun handleShareIntent(intent: Intent?) {
        if (intent?.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            val shared = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.take(10_000).orEmpty()
            if (SafetyPolicy.isSensitiveText(shared)) {
                Toast.makeText(this, "Secret-like or OTP content cannot be shared into ALLROUNDER.", Toast.LENGTH_LONG).show()
                return
            }
            shareText = shared
            if (!NetworkPolicy.sameServerOrigin(web.url.orEmpty(), store.allrounderUrl())) web.loadUrl(store.allrounderUrl())
            else injectSharedTextIfPresent()
        }
    }

    private fun copyDownload(url: String, destination: Uri) {
        Thread({
            var connection: HttpURLConnection? = null
            try {
                require(NetworkPolicy.sameServerOrigin(url, store.allrounderUrl()))
                val conn = URL(url).openConnection() as HttpURLConnection
                connection = conn
                conn.instanceFollowRedirects = false
                conn.connectTimeout = 10_000
                conn.readTimeout = 30_000
                conn.setRequestProperty("Cookie", CookieManager.getInstance().getCookie(url).orEmpty())
                conn.connect()
                require(conn.responseCode in 200..299 && NetworkPolicy.sameServerOrigin(conn.url.toString(), store.allrounderUrl()))
                require(conn.contentLengthLong in -1..(20L * 1024 * 1024))
                contentResolver.openOutputStream(destination)?.use { output ->
                    conn.inputStream.use { input ->
                        val buffer = ByteArray(8192)
                        var total = 0L
                        while (true) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            total += count
                            require(total <= 20L * 1024 * 1024)
                            output.write(buffer, 0, count)
                        }
                    }
                } ?: error("Destination unavailable")
                runOnUiThread { Toast.makeText(this, "Download saved.", Toast.LENGTH_SHORT).show() }
            } catch (_: Exception) {
                runOnUiThread { Toast.makeText(this, "Download failed or was blocked by the configured-server policy.", Toast.LENGTH_LONG).show() }
            } finally {
                connection?.disconnect()
            }
        }, "allrounder-download").start()
    }

    private fun injectSharedTextIfPresent() {
        val text = shareText ?: return
        shareText = null
        val quoted = JSONObject.quote(text)
        val script = """
            (() => {
              const e = [...document.querySelectorAll('textarea,[contenteditable=true]')]
                .find(x => { const r=x.getBoundingClientRect(); return r.width>0 && r.height>0 && !x.disabled && !x.readOnly; });
              if (!e) return false;
              if (/pass|otp|one-time/i.test(e.autocomplete || '') || /pass|otp/i.test(e.getAttribute('aria-label') || '')) return false;
              if (e.isContentEditable) e.textContent=$quoted; else {
                const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value')?.set;
                if (setter) setter.call(e,$quoted); else e.value=$quoted;
              }
              e.dispatchEvent(new Event('input',{bubbles:true}));
              e.dispatchEvent(new Event('change',{bubbles:true}));
              e.focus();
              return true;
            })()
        """.trimIndent()
        web.evaluateJavascript(script) { result ->
            if (result != "true") Toast.makeText(this, "Open a message field in ALLROUNDER, then share again.", Toast.LENGTH_LONG).show()
        }
    }

    private fun showSettings() {
        val form = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(20, 6, 20, 0)
        }
        fun field(label: String, value: String, secret: Boolean = false): EditText {
            form.addView(TextView(this).apply { text = label; setTextColor(Color.WHITE) })
            return EditText(this).apply {
                setSingleLine()
                setText(value)
                setTextColor(Color.WHITE)
                setHintTextColor(Color.LTGRAY)
                if (secret) inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
                form.addView(this)
            }
        }
        val base = field("ALLROUNDER_URL", store.allrounderUrl())
        val token = field("TERMUX_BRIDGE_TOKEN", store.bridgeToken(), true)
        val device = field("DEVICE_ID", store.deviceId())
        val modelUrl = field("FREELLMAPI_LOCAL_URL", store.localModelUrl())
        val modelKey = field("FREELLMAPI_API_KEY (optional)", store.localModelKey(), true)
        val modelId = field("FREELLMAPI_MODEL (blank = auto-detect)", store.localModelId())
        AlertDialog.Builder(this)
            .setTitle("Private device settings")
            .setView(form)
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Save") { _, _ ->
                val cleanBase = NetworkPolicy.cleanServerUrl(base.text.toString())
                val cleanModel = modelUrl.text.toString().trim().trimEnd('/')
                val cleanDevice = device.text.toString().trim()
                if (cleanBase == null || !NetworkPolicy.isLocalModelUrl(cleanModel) ||
                    !cleanDevice.matches(Regex("[A-Za-z0-9._-]{3,64}"))) {
                    Toast.makeText(this, "URL, local endpoint, or device ID is invalid.", Toast.LENGTH_LONG).show()
                    return@setPositiveButton
                }
                store.save(
                    cleanBase,
                    token.text.toString(),
                    cleanDevice,
                    cleanModel,
                    modelKey.text.toString(),
                    modelId.text.toString().trim()
                )
                web.loadUrl(cleanBase)
                Toast.makeText(this, "Saved only in encrypted app storage.", Toast.LENGTH_SHORT).show()
            }
            .show()
    }

    private fun toggleBridge() {
        if (store.bridgeToken().length < 16) {
            Toast.makeText(this, "Set the bridge token in Settings first.", Toast.LENGTH_SHORT).show()
            return
        }
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATION)
            return
        }
        startBridge()
    }

    private fun startBridge() {
        ContextCompat.startForegroundService(this, Intent(this, BridgePollerService::class.java))
        Toast.makeText(this, "Bridge service started. Use its notification to stop.", Toast.LENGTH_SHORT).show()
    }

    private fun button(label: String, action: () -> Unit) = Button(this).apply {
        text = label
        setTextColor(Color.WHITE)
        setBackgroundColor(Color.rgb(42, 44, 52))
        setOnClickListener { action() }
    }

    private fun weightParams() = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)

    override fun onDestroy() {
        fileCallback?.onReceiveValue(null)
        web.destroy()
        super.onDestroy()
    }

    companion object {
        const val EXTRA_CONFIGURED_URL = "ai.allrounder.companion.CONFIGURED_URL"
        private const val REQUEST_FILE = 4102
        private const val REQUEST_DOWNLOAD = 4103
        private const val REQUEST_NOTIFICATION = 4104
    }
}
