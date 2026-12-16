package com.nexin.store.sy.app.push

import android.content.Context
import android.webkit.CookieManager
import com.google.firebase.messaging.FirebaseMessaging
import com.nexin.store.sy.app.BuildConfig
import com.nexin.store.sy.app.webview.StoreUrlPolicy
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

object FcmTokenManager {
    private const val PREFS_NAME = "nexin_fcm_prefs"
    private const val KEY_DEVICE_ID = "device_id"
    private const val KEY_FCM_TOKEN = "fcm_token"

    private val ioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _tokenFlow = MutableStateFlow<String?>(null)
    val tokenFlow: StateFlow<String?> = _tokenFlow.asStateFlow()

    @Volatile
    private var cachedDeviceId: String? = null

    fun getDeviceId(context: Context): String {
        cachedDeviceId?.let { return it }
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val existing = prefs.getString(KEY_DEVICE_ID, null)?.trim()
        if (!existing.isNullOrEmpty()) {
            cachedDeviceId = existing
            return existing
        }
        val generated = UUID.randomUUID().toString()
        prefs.edit().putString(KEY_DEVICE_ID, generated).apply()
        cachedDeviceId = generated
        return generated
    }

    fun getCachedToken(context: Context): String? {
        _tokenFlow.value?.let { return it }
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val saved = prefs.getString(KEY_FCM_TOKEN, null)?.trim()
        if (!saved.isNullOrEmpty()) {
            _tokenFlow.value = saved
            return saved
        }
        return null
    }

    fun updateToken(context: Context, token: String?) {
        val clean = token?.trim().orEmpty()
        if (clean.isEmpty()) return
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putString(KEY_FCM_TOKEN, clean).apply()
        _tokenFlow.value = clean
    }

    fun refreshToken(context: Context) {
        val appContext = context.applicationContext
        getCachedToken(appContext)
        try {
            FirebaseMessaging.getInstance().token
                .addOnSuccessListener { token ->
                    if (!token.isNullOrBlank()) {
                        updateToken(appContext, token)
                    }
                }
                .addOnFailureListener {
                    // Token fetch will retry on next foreground/resume or via onNewToken
                }
        } catch (_: Exception) {
            // FirebaseMessaging unavailable (e.g., missing Play Services or config)
        }
    }

    fun buildTokenInfoJson(context: Context): String {
        val token = getCachedToken(context).orEmpty()
        val deviceId = getDeviceId(context)
        return JSONObject().apply {
            put("token", token)
            put("deviceId", deviceId)
            put("appVersion", BuildConfig.VERSION_NAME)
        }.toString()
    }

    fun syncRotatedTokenIfSessionExists(context: Context, newToken: String) {
        val appContext = context.applicationContext
        updateToken(appContext, newToken)
        ioScope.launch {
            try {
                val cookies = CookieManager.getInstance().getCookie(StoreUrlPolicy.BASE_URL)
                if (cookies.isNullOrBlank() || !cookies.contains("nexin_session=")) {
                    return@launch
                }
                val endpoint = URL("${BuildConfig.STORE_BASE_URL}/api/notifications/fcm/register")
                val conn = (endpoint.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 10_000
                    readTimeout = 10_000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                    setRequestProperty("Accept", "application/json")
                    setRequestProperty("Origin", StoreUrlPolicy.BASE_URL)
                    setRequestProperty("X-Requested-With", "XMLHttpRequest")
                    setRequestProperty("Cookie", cookies)
                }
                try {
                    val body = JSONObject().apply {
                        put("token", newToken.trim())
                        put("deviceId", getDeviceId(appContext))
                        put("appVersion", BuildConfig.VERSION_NAME)
                    }.toString()
                    OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                        writer.write(body)
                    }
                    conn.responseCode
                } finally {
                    conn.disconnect()
                }
            } catch (_: Exception) {
                // Active WebView session sync will also reconcile on next launch
            }
        }
    }

    fun unregisterTokenAsync(context: Context) {
        val appContext = context.applicationContext
        val token = getCachedToken(appContext) ?: return
        val deviceId = getDeviceId(appContext)
        ioScope.launch {
            try {
                val endpoint = URL("${BuildConfig.STORE_BASE_URL}/api/notifications/fcm/unregister")
                val conn = (endpoint.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 10_000
                    readTimeout = 10_000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                    setRequestProperty("Accept", "application/json")
                    setRequestProperty("Origin", StoreUrlPolicy.BASE_URL)
                    setRequestProperty("X-Requested-With", "XMLHttpRequest")
                }
                try {
                    val body = JSONObject().apply {
                        put("token", token)
                        put("deviceId", deviceId)
                    }.toString()
                    OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                        writer.write(body)
                    }
                    conn.responseCode
                } finally {
                    conn.disconnect()
                }
            } catch (_: Exception) {
                // Best-effort cleanup
            }
        }
    }
}
