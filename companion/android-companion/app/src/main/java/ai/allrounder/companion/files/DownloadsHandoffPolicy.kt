package ai.allrounder.companion.files

object DownloadsHandoffPolicy {
    private val secretName = Regex(
        """(?i)(?:^|[._\-\s])(?:env|key|pem|db)(?:$|[._\-\s])|secret|token|password|credential|private[-_ ]?key|api[-_]?key|auth"""
    )

    fun isSafeFilename(name: String): Boolean {
        val leaf = name.substringAfterLast('/').trim()
        if (leaf.isBlank() || leaf == "." || leaf == "..") return false
        if (leaf.startsWith(".")) return false
        if (leaf.substringAfterLast('.', "").lowercase() in setOf("key", "pem", "db")) return false
        return !secretName.containsMatchIn(leaf)
    }
}
