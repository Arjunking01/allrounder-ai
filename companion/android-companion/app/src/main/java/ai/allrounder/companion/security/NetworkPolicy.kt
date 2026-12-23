package ai.allrounder.companion.security

import java.net.URI

object NetworkPolicy {
    private fun parse(value: String): URI? = try { URI(value.trim()) } catch (_: Exception) { null }

    fun isSafeHttpUrl(value: String): Boolean {
        val uri = parse(value) ?: return false
        return uri.scheme in setOf("https", "http") && uri.userInfo == null && !uri.host.isNullOrBlank()
    }

    fun cleanServerUrl(value: String): String? {
        val uri = parse(value) ?: return null
        if (uri.scheme !in setOf("https", "http") || uri.host.isNullOrBlank() ||
            uri.userInfo != null || uri.query != null || uri.fragment != null ||
            uri.path !in setOf("", "/")) return null
        return value.trim().trimEnd('/')
    }

    fun sameServerOrigin(url: String, configuredBase: String): Boolean {
        val candidate = parse(url) ?: return false
        val configured = parse(configuredBase) ?: return false
        return candidate.userInfo == null && configured.userInfo == null &&
            candidate.scheme != null && candidate.scheme == configured.scheme &&
            candidate.host != null && candidate.host.equals(configured.host, ignoreCase = true) &&
            effectivePort(candidate) == effectivePort(configured)
    }

    fun isAllowedWebRequest(url: String, serverBase: String, localModelBase: String): Boolean =
        sameServerOrigin(url, serverBase) ||
            (isLocalModelUrl(localModelBase) && sameServerOrigin(url, localModelBase))

    fun isLocalModelUrl(value: String): Boolean {
        val uri = parse(value) ?: return false
        if (uri.scheme != "http" || uri.userInfo != null || uri.query != null || uri.fragment != null) return false
        val host = uri.host?.lowercase() ?: return false
        if (host == "localhost" || host.endsWith(".local")) return true
        val parts = host.split('.')
        if (parts.size != 4) return false
        val octets = parts.map { it.toIntOrNull() ?: return false }
        if (octets.any { it !in 0..255 }) return false
        return octets[0] == 10 || octets[0] == 127 ||
            (octets[0] == 192 && octets[1] == 168) ||
            (octets[0] == 172 && octets[1] in 16..31) ||
            (octets[0] == 169 && octets[1] == 254)
    }

    private fun effectivePort(uri: URI): Int =
        if (uri.port != -1) uri.port else if (uri.scheme == "https") 443 else 80
}
