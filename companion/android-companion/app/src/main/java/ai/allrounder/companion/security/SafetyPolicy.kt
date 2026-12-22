package ai.allrounder.companion.security

object SafetyPolicy {
    private val blockedPackageTerms = listOf(
        "bank", "upi", "payment", "wallet", "paytm", "phonepe", "gpay", "googlepay",
        "bhim", "amazonpay", "paypal", "stripe"
    )
    private val secretPattern = Regex(
        """(?i)(?:\bbearer\s+[a-z0-9._~+/-]{12,}|(?:api[_-]?key|password|token|secret)\s*[:=]\s*\S{8,}|(?:sk|ghp|github_pat)_[a-z0-9_-]{16,})"""
    )
    private val otpPattern = Regex("""(?i)\b(?:otp|one[- ]time|verification code|security code)\b.{0,24}\b\d{4,8}\b""")
    private val forbiddenInteraction = Regex(
        """(?i)\b(?:pay(?:ment)?|transfer|send money|purchase|buy now|permission|allow|grant|consent|authorize|authorise|confirm purchase)\b"""
    )

    fun isBlockedPackage(packageName: String): Boolean =
        blockedPackageTerms.any { packageName.contains(it, ignoreCase = true) }

    fun isSensitiveText(text: String): Boolean =
        secretPattern.containsMatchIn(text) || otpPattern.containsMatchIn(text)

    fun isBlockedInteraction(text: String): Boolean = forbiddenInteraction.containsMatchIn(text)
}
