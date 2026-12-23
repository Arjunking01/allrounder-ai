package ai.allrounder.companion.diagnostics

import android.accessibilityservice.AccessibilityServiceInfo
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.provider.Settings
import android.view.ViewGroup
import android.view.accessibility.AccessibilityManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import ai.allrounder.companion.a11y.AllrounderAccessibilityService
import ai.allrounder.companion.security.NetworkPolicy
import ai.allrounder.companion.security.SafetyPolicy
import ai.allrounder.companion.security.SecretStore
import ai.allrounder.companion.shell.VirtualDisplayManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class SelfCheckActivity : AppCompatActivity() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var results: TextView
    private lateinit var store: SecretStore
    private val client = OkHttpClient.Builder()
        .followRedirects(false)
        .connectTimeout(3, TimeUnit.SECONDS)
        .readTimeout(3, TimeUnit.SECONDS)
        .build()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = SecretStore(this)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(24, 24, 24, 24)
            setBackgroundColor(Color.rgb(16, 17, 22))
        }
        layout.addView(TextView(this).apply {
            text = "ALLROUNDER Companion self-check"
            textSize = 20f
            setTextColor(Color.WHITE)
        })
        results = TextView(this).apply { setTextColor(Color.LTGRAY); text = "Ready to check this device." }
        layout.addView(results)
        layout.addView(Button(this).apply {
            text = "Run self-check"
            setOnClickListener { runCheck() }
        })
        layout.addView(Button(this).apply {
            text = "Enable optional Accessibility"
            setOnClickListener { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        })
        layout.addView(Button(this).apply {
            text = "Open Shizuku Wireless Debugging setup"
            setOnClickListener {
                val launch = packageManager.getLaunchIntentForPackage("moe.shizuku.privileged.api")
                if (launch != null) startActivity(launch)
                else Toast.makeText(this@SelfCheckActivity, "Install Shizuku from its official project first.", Toast.LENGTH_LONG).show()
            }
        })
        layout.addView(Button(this).apply {
            text = "Request Shizuku permission"
            setOnClickListener { VirtualDisplayManager.requestShizukuPermission(this@SelfCheckActivity) }
        })
        setContentView(layout, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    private fun runCheck() {
        results.text = "Checking configured endpoints and local capabilities…"
        scope.launch {
            val lines = mutableListOf("Android SDK: ${android.os.Build.VERSION.SDK_INT} (${if (android.os.Build.VERSION.SDK_INT >= 28) "PASS" else "FAIL"})")
            lines += "Accessibility: ${if (accessibilityEnabled()) "enabled" else "off (opt-in)"}"
            lines += "Shizuku shell: ${if (VirtualDisplayManager.hasShizukuPermission()) "permission granted" else "not ready"}"
            lines += "Bridge: ${checkBridge()}"
            lines += "FreeLLMAPI local endpoint: ${checkLocalModel()}"
            if (VirtualDisplayManager.hasShizukuPermission()) {
                val display = checkDisplay()
                lines += "Virtual display: $display"
            } else {
                lines += "Virtual display: NOT TESTED (Shizuku permission required)"
            }
            results.text = lines.joinToString("\n")
        }
    }

    private suspend fun checkBridge(): String = withContext(Dispatchers.IO) {
        val base = NetworkPolicy.cleanServerUrl(store.allrounderUrl()) ?: return@withContext "FAIL (invalid configured URL)"
        val token = store.bridgeToken()
        if (token.length < 16) return@withContext "NOT CONFIGURED"
        try {
            val request = Request.Builder().url("$base/api/missions")
                .header("x-bridge-token", token)
                .post("""{"op":"self_check"}""".toRequestBody("application/json".toMediaType()))
                .build()
            client.newCall(request).execute().use { response ->
                if (response.code == 400) "PASS (authenticated bridge endpoint reachable)" else "FAIL (HTTP ${response.code})"
            }
        } catch (_: Exception) {
            "FAIL (configured server unreachable)"
        }
    }

    private suspend fun checkLocalModel(): String = withContext(Dispatchers.IO) {
        val base = store.localModelUrl().trimEnd('/')
        if (!NetworkPolicy.isLocalModelUrl(base)) return@withContext "BLOCKED (endpoint must be loopback or private LAN)"
        try {
            val request = Request.Builder().url("$base/models")
                .apply { store.localModelKey().takeIf { it.isNotBlank() }?.let { header("Authorization", "Bearer $it") } }
                .get().build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return@use "FAIL (HTTP ${response.code})"
                val models = try {
                    JSONObject(response.body?.string()?.take(100_000).orEmpty()).getJSONArray("data")
                } catch (_: Exception) {
                    return@use "FAIL (invalid model catalogue)"
                }
                val ids = (0 until models.length())
                    .mapNotNull { models.optJSONObject(it)?.optString("id")?.takeIf(String::isNotBlank) }
                if (ids.isEmpty()) "FAIL (no model IDs available)"
                else {
                    val first = ids.first().take(80)
                    if (SafetyPolicy.isSensitiveText(first)) "PASS (${ids.size} models ready)"
                    else "PASS (${ids.size} models ready; first: $first)"
                }
            }
        } catch (_: Exception) {
            "FAIL (configured local endpoint unreachable)"
        }
    }

    private suspend fun checkDisplay(): String = withContext(Dispatchers.IO) {
        return@withContext try {
            val handle = VirtualDisplayManager.create(this@SelfCheckActivity)
            VirtualDisplayManager.release(handle.id)
            if (handle.fallbackMode) "FALLBACK (untrusted display flags unavailable)" else "PASS"
        } catch (e: Exception) {
            "FAIL (${e.javaClass.simpleName}: ${e.message ?: "unknown"})"
        }
    }

    private fun accessibilityEnabled(): Boolean {
        val manager = getSystemService(Context.ACCESSIBILITY_SERVICE) as AccessibilityManager
        val target = ComponentName(this, AllrounderAccessibilityService::class.java).flattenToString()
        return manager.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
            .any { it.id == target || it.resolveInfo.serviceInfo.packageName == packageName &&
                it.resolveInfo.serviceInfo.name == AllrounderAccessibilityService::class.java.name }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }
}
