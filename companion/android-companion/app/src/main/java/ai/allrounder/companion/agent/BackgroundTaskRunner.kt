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
                    val action = requestAction(context, packageName, goal, observation)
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
        } catch (_: Exception) {
            result(false, "Task stopped safely after a local execution error.", steps, fallback, stepLog)
        } finally {
            if (displayId >= 0) withContext(NonCancellable) { VirtualDisplayManager.release(displayId) }
        }
    }

    private suspend fun requestAction(
        context: Context,
        packageName: String,
        goal: String,
        observation: String
    ): JSONObject = withContext(Dispatchers.IO) {
        val store = SecretStore(context)
        val base = store.localModelUrl().trimEnd('/')
        if (!NetworkPolicy.isLocalModelUrl(base)) throw IllegalArgumentException("Local model URL rejected")
        val requestJson = JSONObject()
            .put("model", "local")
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
        store.localModelKey().takeIf { it.isNotBlank() }?.let { builder.header("Authorization", "Bearer $it") }
        http.newCall(builder.build()).execute().use { response ->
            if (!response.isSuccessful) throw IllegalStateException("Local endpoint unavailable")
            val body = response.body?.string()?.take(100_000) ?: throw IllegalStateException("Empty local response")
            val content = JSONObject(body).getJSONArray("choices")
                .getJSONObject(0).getJSONObject("message").getString("content").trim()
                .removePrefix("```json").removePrefix("```").removeSuffix("```").trim()
            if (SafetyPolicy.isSensitiveText(content)) throw IllegalArgumentException("Sensitive model response rejected")
            JSONObject(content).also { parsed ->
                if (parsed.optString("action") !in setOf("tap", "inputText", "scroll", "back", "shareText", "done")) {
                    throw IllegalArgumentException("Unsupported action")
                }
                if (parsed.has("text") && SafetyPolicy.isSensitiveText(parsed.optString("text"))) {
                    throw IllegalArgumentException("Sensitive input rejected")
                }
            }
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
