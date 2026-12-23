package ai.allrounder.companion.security

import ai.allrounder.companion.security.NetworkPolicy
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SafetyPolicyTest {
    @Test fun blocksFinancialPackageFamilies() {
        assertTrue(SafetyPolicy.isBlockedPackage("com.phonepe.app"))
        assertFalse(SafetyPolicy.isBlockedPackage("com.example.notes"))
    }

    @Test fun rejectsOtpAndSecretLikeText() {
        assertTrue(SafetyPolicy.isSensitiveText("Your OTP is 123456"))
        assertTrue(SafetyPolicy.isSensitiveText("Bearer abcdefghijklmnopqrstuvwxyz"))
        assertFalse(SafetyPolicy.isSensitiveText("A normal note"))
    }

    @Test fun blocksRemoteModelEndpointsAndFinancialOrConsentActions() {
        assertTrue(NetworkPolicy.isLocalModelUrl("http://127.0.0.1:3001/v1"))
        assertTrue(NetworkPolicy.isLocalModelUrl("http://192.168.1.40:3001/v1"))
        assertFalse(NetworkPolicy.isLocalModelUrl("https://example.com/v1"))
        assertFalse(NetworkPolicy.sameServerOrigin("https://user@example.com/", "https://example.com"))
        assertTrue(SafetyPolicy.isBlockedInteraction("Confirm purchase"))
        assertTrue(SafetyPolicy.isBlockedInteraction("Allow this permission"))
    }

    @Test fun allowsOnlyWellFormedExternalHttpUrls() {
        assertTrue(NetworkPolicy.isSafeHttpUrl("https://grok.com/"))
        assertTrue(NetworkPolicy.isSafeHttpUrl("https://wa.me/918801847453"))
        assertFalse(NetworkPolicy.isSafeHttpUrl("javascript:alert(1)"))
        assertFalse(NetworkPolicy.isSafeHttpUrl("file:///etc/passwd"))
        assertFalse(NetworkPolicy.isSafeHttpUrl("https://user@example.com/"))
    }
}
