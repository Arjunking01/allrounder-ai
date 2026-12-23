package ai.allrounder.companion.agent

import android.content.Context
import ai.allrounder.companion.a11y.AllrounderAccessibilityService
import ai.allrounder.companion.security.NetworkPolicy
import ai.allrounder.companion.security.SafetyPolicy
import ai.allrounder.companion.security.SecretStore
import ai.allrounder.companion.shell.VirtualDisplayManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

data class TaskResult(val ok: Boolean, val summary: String, val output: String)

object BackgroundTaskRunner {
    private const val STEP_LIMIT = 15
    private const val RUN_LIMIT_MS = 90_000L
    private val http = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .callTimeout(20, TimeUnit.SECONDS)
        .build()

    suspend fun run(context: Context, packageName: String, goal: String): TaskResult {
        if (SafetyPolicy.isBlockedPackage(packageName) || SafetyPolicy.isSensitiveText(goal) ||
            goal.isBlank() || goal.length > 2000) {
            return result(false, "Task refused by local safety policy.", 0, false)
        }
        val service = AllrounderAccessibilityService.instance
            ?: return result(false, "Enable the optional Accessibility service first.", 0, false)
        if (!VirtualDisplayManager.hasShizukuPermission()) {
            return result(false, "Shizuku shell permission is unavailable.", 0, false)
        }

        var displayId = -1
        var fallback = false
        var steps = 0
        var done = false
        val stepLog = ArrayList<String>(STEP_LIMIT)
        return try {
            withTimeout(RUN_LIMIT_MS) {
                val modelId = resolveModelId(context)
                val display = VirtualDisplayManager.create(context)
                displayId = display.id
                fallback = display.fallbackMode
                if (!VirtualDisplayManager.launch(packageName, displayId)) {
                    return@withTimeout result(false, "Target app could not be opened.", 0, fallback)
                }
                delay(1800)
                while (steps < STEP_LIMIT && !done) {
                    val observation = service.observe(displayId, packageName)
                    if (observation.isBlank()) return@withTimeout result(false, "No safe target-app content is available.", steps, fallback)
                    if (SafetyPolicy.isBlockedInteraction(observation)) {
                        return@withTimeout result(false, "Sensitive, financial, or consent UI was detected.", steps, fallback)
                    }
                    val action = requestAction(context, packageName, goal, observation, modelId)
                    val name = action.optString("action")
                    val succeeded = when (name) {
                        "tap" -> service.tap(displayId, packageName, action.optString("label"))
                        "inputText" -> service.inputText(displayId, packageName, action.optString("text"))
                        "scroll" -> service.scroll(displayId, packageName, action.optString("direction"))
                        "back" -> !fallback && VirtualDisplayManager.back(displayId)
                        "shareText" -> service.shareText(displayId, packageName, action.optString("text"))
                        "done" -> true.also { done = true }
                        else -> false
                    }
                    steps++
                    stepLog.add("$steps:$name:${if (succeeded) "ok" else "refused"}")
                    if (name != "done" && !succeeded) {
                        return@withTimeout result(false, "A bounded task action was refused or did not complete.", steps, fallback, stepLog)
                    }
                    if (!done) delay(900)
                }
                result(done, if (done) "Task finished after $steps bounded steps." else "Step limit reached without a final result.", steps, fallback, stepLog)
            }
        } catch (_: kotlinx.coroutines.TimeoutCancellationException) {
            result(false, "Task stopped at the 90-second limit.", steps, fallback, stepLog)
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            result(false, safeFailure(error), steps, fallback, stepLog)
        } finally {
            if (displayId >= 0) withContext(NonCancellable) { VirtualDisplayManager.release(displayId) }
        }
    }

    private suspend fun requestAction(
        context: Context,
        packageName: String,
        goal: String,
        observation: String,
        modelId: String
    ): JSONObject = withContext(Dispatchers.IO) {
        val store = SecretStore(context)
        val base = store.localModelUrl().trimEnd('/')
        if (!NetworkPolicy.isLocalModelUrl(base)) throw IllegalArgumentException("Local model URL rejected")
        val apiKey = store.localModelKey()
        require(modelId.length <= 200 && modelId.matches(Regex("[A-Za-z0-9._:/-]+")) &&
            !SafetyPolicy.isSensitiveText(modelId)) { "Local model ID is invalid" }
        val requestJson = JSONObject()
            .put("model", modelId)
            .put("temperature", 0)
            .put("max_tokens", 200)
            .put("messages", org.json.JSONArray()
                .put(JSONObject().put("role", "system").put(
                    "content",
                    "Return only one JSON object with action one of tap,inputText,scroll,back,shareText,done. " +
                        "No financial actions, permissions, consent dialogs, passwords, OTPs, or secrets. " +
                        "For tap use an exact visible label. For scroll direction use up/down. " +
                        "Stop with done when the goal is complete or requires sensitive information."
                ))
                .put(JSONObject().put("role", "user").put(
                    "content",
                    "Target package: $packageName\nTask: $goal\nSafe visible UI:\n$observation"
                )))
        val builder = Request.Builder()
            .url("$base/chat/completions")
            .post(requestJson.toString().toRequestBody("application/json".toMediaType()))
        apiKey.takeIf { it.isNotBlank() }?.let { builder.header("Authorization", "Bearer $it") }
        http.newCall(builder.build()).execute().use { response ->
            if (!response.isSuccessful) throw IllegalStateException("Local model returned HTTP ${response.code}")
            val body = response.body?.string()?.take(100_000) ?: throw IllegalStateException("Empty local response")
            val content = try {
                JSONObject(body).getJSONArray("choices")
                    .getJSONObject(0).getJSONObject("message").getString("content").trim()
            } catch (_: Exception) {
                throw IllegalStateException("Local model returned an invalid response shape")
            }
            if (SafetyPolicy.isSensitiveText(content)) throw IllegalArgumentException("Sensitive model response rejected")
            parseAction(content).also { parsed ->
                if (parsed.optString("action") !in setOf("tap", "inputText", "scroll", "back", "shareText", "done")) {
                    throw IllegalArgumentException("Unsupported action")
                }
                if (parsed.has("text") && SafetyPolicy.isSensitiveText(parsed.optString("text"))) {
                    throw IllegalArgumentException("Sensitive input rejected")
                }
            }
        }
    }

    private suspend fun resolveModelId(context: Context): String = withContext(Dispatchers.IO) {
        val store = SecretStore(context)
        val base = store.localModelUrl().trimEnd('/')
        if (!NetworkPolicy.isLocalModelUrl(base)) throw IllegalArgumentException("Local model URL rejected")
        val apiKey = store.localModelKey()
        val configured = store.localModelId().trim()
        val model = configured.ifBlank { discoverModelId(base, apiKey) }
        require(model.length <= 200 && model.matches(Regex("[A-Za-z0-9._:/-]+")) &&
            !SafetyPolicy.isSensitiveText(model)) { "Local model ID is invalid" }
        model
    }

    private fun discoverModelId(base: String, apiKey: String): String {
        val request = Request.Builder().url("$base/models")
            .apply { apiKey.takeIf { it.isNotBlank() }?.let { header("Authorization", "Bearer $it") } }
            .get().build()
        return http.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw IllegalStateException("Local model catalogue returned HTTP ${response.code}")
            val models = try {
                JSONObject(response.body?.string()?.take(100_000).orEmpty()).getJSONArray("data")
            } catch (_: Exception) {
                throw IllegalStateException("Local model catalogue returned an invalid response")
            }
            val first = (0 until models.length())
                .mapNotNull { models.optJSONObject(it)?.optString("id")?.trim()?.takeIf(String::isNotBlank) }
                .firstOrNull {
                    it.length <= 200 && it.matches(Regex("[A-Za-z0-9._:/-]+")) &&
                        !SafetyPolicy.isSensitiveText(it)
                }
                ?: throw IllegalStateException("Local model catalogue has no model IDs")
            first
        }
    }

    private fun parseAction(content: String): JSONObject {
        val trimmed = content.trim()
        val fenced = Regex("""(?is)^```(?:json)?\s*(.*?)\s*```$""").matchEntire(trimmed)?.groupValues?.get(1)
        val json = (fenced ?: trimmed).trim()
        if (!json.startsWith("{") || !json.endsWith("}")) {
            throw IllegalStateException("Local model returned a non-JSON action")
        }
        return try {
            JSONObject(json)
        } catch (_: Exception) {
            throw IllegalStateException("Local model returned an invalid JSON action")
        }
    }

    private fun safeFailure(error: Exception): String {
        val message = error.message?.replace(Regex("""[\r\n\t]+"""), " ")?.trim().orEmpty()
        if (message.isBlank()) return "Task stopped after a local execution error."
        if (SafetyPolicy.isSensitiveText(message)) return "Task stopped: sensitive diagnostic details redacted."
        val sanitized = message
            .replace(Regex("""(?i)(authorization|bearer|token|api[_-]?key|password|secret)(\s*[:=]\s*|\s+)\S+"""), "$1$2[REDACTED]")
            .replace(Regex("""https?://\S+"""), "[URL]")
            .take(140)
        return if (SafetyPolicy.isSensitiveText(sanitized)) {
            "Task stopped: sensitive diagnostic details redacted."
        } else {
            sanitized
        }
    }

    private fun result(ok: Boolean, summary: String, steps: Int, fallback: Boolean, stepLog: List<String> = emptyList()): TaskResult {
        val output = JSONObject()
            .put("status", if (ok) "completed" else "stopped")
            .put("steps", steps)
            .put("fallbackMode", fallback)
            .put("step_log", org.json.JSONArray(stepLog))
            .toString()
        return TaskResult(ok, summary, output)
    }
}
