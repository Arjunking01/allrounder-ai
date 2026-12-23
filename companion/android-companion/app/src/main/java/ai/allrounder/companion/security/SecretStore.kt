package ai.allrounder.companion.security

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import java.util.UUID

class SecretStore(context: Context) {
    private val prefs = EncryptedSharedPreferences.create(
        context,
        "owner_configuration",
        MasterKey.Builder(context).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
    )

    fun allrounderUrl(): String =
        prefs.getString(KEY_ALLROUNDER_URL, DEFAULT_ALLROUNDER_URL) ?: DEFAULT_ALLROUNDER_URL

    fun bridgeToken(): String = prefs.getString(KEY_BRIDGE_TOKEN, "").orEmpty()
    fun deviceId(): String = prefs.getString(KEY_DEVICE_ID, null) ?: UUID.randomUUID().toString().also {
        prefs.edit().putString(KEY_DEVICE_ID, it).apply()
    }
    fun localModelUrl(): String =
        prefs.getString(KEY_LOCAL_MODEL_URL, DEFAULT_LOCAL_MODEL_URL) ?: DEFAULT_LOCAL_MODEL_URL
    fun localModelKey(): String = prefs.getString(KEY_LOCAL_MODEL_KEY, "").orEmpty()
    fun localModelId(): String = prefs.getString(KEY_LOCAL_MODEL_ID, "").orEmpty()

    fun save(
        allrounderUrl: String,
        bridgeToken: String,
        deviceId: String,
        localModelUrl: String,
        localModelKey: String,
        localModelId: String
    ) {
        prefs.edit()
            .putString(KEY_ALLROUNDER_URL, allrounderUrl)
            .putString(KEY_BRIDGE_TOKEN, bridgeToken)
            .putString(KEY_DEVICE_ID, deviceId)
            .putString(KEY_LOCAL_MODEL_URL, localModelUrl)
            .putString(KEY_LOCAL_MODEL_KEY, localModelKey)
            .putString(KEY_LOCAL_MODEL_ID, localModelId)
            .apply()
    }

    companion object {
        const val DEFAULT_ALLROUNDER_URL = "https://allrounder-ai-phase1-1.vercel.app/"
        const val DEFAULT_LOCAL_MODEL_URL = "http://127.0.0.1:3001/v1"
        private const val KEY_ALLROUNDER_URL = "allrounder_url"
        private const val KEY_BRIDGE_TOKEN = "termux_bridge_token"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_LOCAL_MODEL_URL = "freellmapi_local_url"
        private const val KEY_LOCAL_MODEL_KEY = "freellmapi_api_key"
        private const val KEY_LOCAL_MODEL_ID = "freellmapi_model"
    }
}
