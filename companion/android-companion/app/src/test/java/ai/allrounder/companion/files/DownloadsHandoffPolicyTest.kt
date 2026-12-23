package ai.allrounder.companion.files

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DownloadsHandoffPolicyTest {
    @Test fun excludesEnvironmentKeyDatabaseAndSecretNamedFiles() {
        listOf(".env", ".env.production", "service.key", "identity.pem", "cache.db", "access_token.txt", "password-notes.pdf", "private_key.backup")
            .forEach { assertFalse("$it must be excluded", DownloadsHandoffPolicy.isSafeFilename(it)) }
    }

    @Test fun permitsOrdinaryDownloadNames() {
        listOf("invoice.pdf", "website-preview.html", "photo-2026.png")
            .forEach { assertTrue("$it should remain available", DownloadsHandoffPolicy.isSafeFilename(it)) }
    }
}
