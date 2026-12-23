package ai.allrounder.companion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.net.Uri
import android.widget.Toast
import androidx.core.app.NotificationCompat
import ai.allrounder.companion.agent.BackgroundTaskRunner
import ai.allrounder.companion.security.NetworkPolicy
import ai.allrounder.companion.security.SafetyPolicy
import ai.allrounder.companion.security.SecretStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class BridgePollerService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val client = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .callTimeout(25, TimeUnit.SECONDS)
        .build()
    private lateinit var store: SecretStore
    @Volatile private var pollStarted = false

    override fun onCreate() {
        super.onCreate()
        store = SecretStore(this)
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        startForeground(NOTIFICATION_ID, notification("Waiting for approved device actions"))
        if (!pollStarted) {
            pollStarted = true
            scope.launch { pollLoop() }
        }
        return START_STICKY
    }

    private suspend fun pollLoop() {
        while (true) {
            try {
                if (store.bridgeToken().length < 16) {
                    updateNotification("Configure the bridge token in Settings")
                    delay(POLL_INTERVAL_MS)
                    continue
                }
                val claimed = api(JSONObject()
                    .put("op", "claim")
                    .put("deviceId", store.deviceId())
                    .put("actions", JSONArray(NATIVE_ACTIONS)))
                    .optJSONObject("claimed")
                val job = claimed?.optJSONObject("job")
                if (job != null) processJob(job, claimed.optString("nonce"))
                else updateNotification("Waiting for approved device actions")
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                updateNotification("Bridge temporarily unavailable; retrying")
            }
            delay(POLL_INTERVAL_MS)
        }
    }

    private suspend fun processJob(job: JSONObject, nonce: String) {
        val jobId = job.optString("id")
        val deviceId = store.deviceId()
        val result = try {
            val action = job.optString("action")
            if (action == "android.bg_task" &&
                (job.optInt("level") != 3 || job.optString("actor") != "user")) {
                error("Level-3 user approval is missing")
            }
            updateNotification("Running approved ${if (action == "android.bg_task") "background task" else "device action"}")
            execute(action, job.optJSONObject("args") ?: JSONObject())
        } catch (_: CancellationException) {
            throw CancellationException()
        } catch (error: Exception) {
            TaskReceipt(false, safeFailure(error), 1, "")
        }
        api(JSONObject()
            .put("op", "complete")
            .put("jobId", jobId)
            .put("deviceId", deviceId)
            .put("nonce", nonce)
            .put("ok", result.ok)
            .put("summary", result.summary)
            .put("exitCode", result.exitCode)
            .put("output", result.output))
    }

    private suspend fun execute(action: String, args: JSONObject): TaskReceipt {
        return when (action) {
            "termux.open_url" -> {
                val url = args.optString("url").trim()
                require(NetworkPolicy.isSafeHttpUrl(url)) { "Invalid http(s) URL" }
                if (NetworkPolicy.sameServerOrigin(url, store.allrounderUrl())) {
                    val intent = Intent(this, MainActivity::class.java)
                        .putExtra(MainActivity.EXTRA_CONFIGURED_URL, url)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(intent)
                    TaskReceipt(true, "Opened configured ALLROUNDER URL.", 0, "")
                } else {
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(intent)
                    TaskReceipt(true, "Opened externally: ${java.net.URI(url).host}", 0, "")
                }
            }
            "termux.clipboard_set" -> {
                val text = args.optString("text")
                require(text.isNotBlank() && text.length <= 2000 && !SafetyPolicy.isSensitiveText(text))
                withContext(Dispatchers.Main) {
                    getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("ALLROUNDER", text))
                }
                TaskReceipt(true, "Clipboard updated.", 0, "")
            }
            "termux.notify" -> {
                val title = args.optString("title")
                val text = args.optString("content")
                require(title.isNotBlank() && title.length <= 80 && text.isNotBlank() &&
                    text.length <= 300 && !SafetyPolicy.isSensitiveText("$title $text"))
                val notification = NotificationCompat.Builder(this, CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle(title)
                    .setContentText(text)
                    .setAutoCancel(true)
                    .build()
                getSystemService(NotificationManager::class.java).notify(System.currentTimeMillis().toInt(), notification)
                TaskReceipt(true, "Notification shown.", 0, "")
            }
            "termux.toast" -> {
                val text = args.optString("text")
                require(text.isNotBlank() && text.length <= 200 && !SafetyPolicy.isSensitiveText(text))
                withContext(Dispatchers.Main) { Toast.makeText(this@BridgePollerService, text, Toast.LENGTH_SHORT).show() }
                TaskReceipt(true, "Toast shown.", 0, "")
            }
            "termux.handoff_file_prompt" -> {
                val prompt = args.optString("prompt").trim()
                require(prompt.isNotBlank() && prompt.length <= 6000 && !SafetyPolicy.isSensitiveText(prompt)) {
                    "Prompt is invalid or contains sensitive content"
                }
                startActivity(Intent(this, ai.allrounder.companion.files.DownloadsHandoffActivity::class.java)
                    .putExtra(ai.allrounder.companion.files.DownloadsHandoffActivity.EXTRA_PROMPT, prompt)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                TaskReceipt(true, "Opened Downloads prompt handoff for your review.", 0, "")
            }
            "android.bg_task" -> {
                val packageName = args.optString("packageName")
                val goal = args.optString("goal")
                require(!SafetyPolicy.isBlockedPackage(packageName) && !SafetyPolicy.isSensitiveText(goal))
                val result = BackgroundTaskRunner.run(this, packageName, goal)
                TaskReceipt(result.ok, result.summary, if (result.ok) 0 else 1, result.output)
            }
            else -> error("Action is not supported by the native companion")
        }
    }

    private suspend fun api(body: JSONObject): JSONObject = withContext(Dispatchers.IO) {
        val base = NetworkPolicy.cleanServerUrl(store.allrounderUrl())
            ?: throw IllegalArgumentException("Configured server URL is invalid")
        val token = store.bridgeToken()
        require(token.length >= 16) { "Bridge token is not configured" }
        val request = Request.Builder()
            .url("$base/api/missions")
            .header("x-bridge-token", token)
            .post(body.toString().toRequestBody("application/json".toMediaType()))
            .build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw IllegalStateException("Bridge returned ${response.code}")
            JSONObject(response.body?.string().orEmpty())
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "ALLROUNDER device bridge", NotificationManager.IMPORTANCE_LOW)
            )
        }
    }

    private fun notification(message: String): Notification {
        val stop = Intent(this, BridgePollerService::class.java).setAction(ACTION_STOP)
        val pending = PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_info_details)
            .setContentTitle("ALLROUNDER Companion")
            .setContentText(message)
            .setOngoing(true)
            .addAction(0, "Stop", pending)
            .build()
    }

    private fun updateNotification(message: String) {
        getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification(message))
    }

    private fun safeFailure(error: Exception): String {
        val message = error.message?.replace(Regex("""[\r\n\t]+"""), " ")?.trim().orEmpty()
        if (message.isBlank()) return "Action failed without a safe diagnostic."
        if (SafetyPolicy.isSensitiveText(message)) return "Action failed: sensitive details redacted."
        val sanitized = message
            .replace(Regex("""(?i)(authorization|bearer|token|api[_-]?key|password|secret)(\s*[:=]\s*|\s+)\S+"""), "$1$2[REDACTED]")
            .replace(Regex("""https?://\S+"""), "[URL]")
            .take(140)
        return if (SafetyPolicy.isSensitiveText(sanitized)) {
            "Action failed: sensitive details redacted."
        } else {
            "Action failed: $sanitized"
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    private data class TaskReceipt(val ok: Boolean, val summary: String, val exitCode: Int, val output: String)

    companion object {
        private const val CHANNEL_ID = "allrounder_bridge"
        private const val NOTIFICATION_ID = 7321
        private const val POLL_INTERVAL_MS = 5000L
        private const val ACTION_STOP = "ai.allrounder.companion.STOP_BRIDGE"
        private val NATIVE_ACTIONS = listOf("termux.open_url", "termux.clipboard_set", "termux.notify", "termux.toast", "termux.handoff_file_prompt", "android.bg_task")
    }
}
