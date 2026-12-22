package ai.allrounder.companion.a11y

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.os.Build
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import ai.allrounder.companion.security.SafetyPolicy
import ai.allrounder.companion.shell.VirtualDisplayManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class AllrounderAccessibilityService : AccessibilityService() {
    override fun onServiceConnected() {
        instance = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) = Unit
    override fun onInterrupt() = Unit

    override fun onUnbind(intent: Intent?): Boolean {
        if (instance === this) instance = null
        return super.onUnbind(intent)
    }

    suspend fun observe(displayId: Int, packageName: String): String = withContext(Dispatchers.Main) {
        if (SafetyPolicy.isBlockedPackage(packageName) || Build.VERSION.SDK_INT < 30) return@withContext ""
        val roots = displayWindows(displayId, packageName).mapNotNull { it.root }
        val result = ArrayList<String>(80)
        roots.forEach { collect(it, packageName, result, 0) }
        result.take(80).joinToString("\n").take(5000)
    }

    suspend fun tap(displayId: Int, packageName: String, label: String): Boolean = withContext(Dispatchers.Main) {
        if (!safeTarget(displayId, packageName) || label.isBlank() || SafetyPolicy.isSensitiveText(label) ||
            SafetyPolicy.isBlockedInteraction(label)) return@withContext false
        val matches = findNodes(displayId, packageName) { node ->
            node.isClickable && nodeLabel(node).equals(label, ignoreCase = true)
        }
        matches.singleOrNull()?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
    }

    suspend fun inputText(displayId: Int, packageName: String, text: String): Boolean = withContext(Dispatchers.Main) {
        if (!safeTarget(displayId, packageName) || text.length > 500 || SafetyPolicy.isSensitiveText(text)) return@withContext false
        val fields = findNodes(displayId, packageName) { it.isEditable && !it.isPassword }
        val field = fields.singleOrNull() ?: return@withContext false
        field.performAction(
            AccessibilityNodeInfo.ACTION_SET_TEXT,
            android.os.Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) }
        )
    }

    suspend fun scroll(displayId: Int, packageName: String, direction: String): Boolean = withContext(Dispatchers.Main) {
        if (!safeTarget(displayId, packageName)) return@withContext false
        val action = when (direction) {
            "down" -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
            "up" -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
            else -> return@withContext false
        }
        findNodes(displayId, packageName) { it.isScrollable }.firstOrNull()?.performAction(action) == true
    }

    suspend fun shareText(displayId: Int, packageName: String, text: String): Boolean = withContext(Dispatchers.Main) {
        if (!safeTarget(displayId, packageName) || text.length > 500 || SafetyPolicy.isSensitiveText(text)) return@withContext false
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            `package` = packageName
            putExtra(Intent.EXTRA_TEXT, text)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {
            val options = android.app.ActivityOptions.makeBasic().setLaunchDisplayId(displayId).toBundle()
            startActivity(intent, options)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun safeTarget(displayId: Int, packageName: String): Boolean =
        Build.VERSION.SDK_INT >= 30 && !SafetyPolicy.isBlockedPackage(packageName) &&
            displayWindows(displayId, packageName).isNotEmpty() &&
            windows.filter { it.displayId == displayId }.firstOrNull()?.root?.packageName?.toString() == packageName &&
            windows.filter { it.displayId == displayId }.none {
                it.root?.packageName?.toString() in setOf(
                    "com.android.systemui", "com.android.permissioncontroller",
                    "com.google.android.permissioncontroller", "com.android.packageinstaller"
                )
            }

    private fun displayWindows(displayId: Int, packageName: String): List<AccessibilityWindowInfo> =
        windows.filter { it.displayId == displayId && it.root?.packageName?.toString() == packageName }

    private fun findNodes(
        displayId: Int,
        packageName: String,
        match: (AccessibilityNodeInfo) -> Boolean
    ): List<AccessibilityNodeInfo> {
        val out = ArrayList<AccessibilityNodeInfo>()
        displayWindows(displayId, packageName).forEach { it.root?.let { root -> find(root, match, out, 0) } }
        return out
    }

    private fun find(
        node: AccessibilityNodeInfo,
        match: (AccessibilityNodeInfo) -> Boolean,
        out: MutableList<AccessibilityNodeInfo>,
        depth: Int
    ) {
        if (depth > 12 || out.size > 20 || node.isPassword || SafetyPolicy.isSensitiveText(nodeLabel(node))) return
        if (match(node)) out.add(node)
        for (index in 0 until node.childCount) node.getChild(index)?.let { find(it, match, out, depth + 1) }
    }

    private fun collect(node: AccessibilityNodeInfo, packageName: String, out: MutableList<String>, depth: Int) {
        if (depth > 12 || out.size >= 80 || node.isPassword ||
            node.packageName?.toString() != packageName || SafetyPolicy.isSensitiveText(nodeLabel(node))) return
        val label = nodeLabel(node).replace(Regex("""\s+"""), " ").take(160)
        if (label.isNotBlank()) {
            out.add("$label [${if (node.isEditable) "editable" else if (node.isClickable) "clickable" else if (node.isScrollable) "scrollable" else "text"}]")
        }
        for (index in 0 until node.childCount) node.getChild(index)?.let { collect(it, packageName, out, depth + 1) }
    }

    private fun nodeLabel(node: AccessibilityNodeInfo): String =
        listOfNotNull(node.text?.toString(), node.contentDescription?.toString()).joinToString(" ").trim()

    companion object {
        @Volatile var instance: AllrounderAccessibilityService? = null
            private set
    }
}
