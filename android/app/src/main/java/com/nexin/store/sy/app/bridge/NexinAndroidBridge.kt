package com.nexin.store.sy.app.bridge

import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.nexin.store.sy.app.auth.NativeGoogleAuthResult
import com.nexin.store.sy.app.webview.StoreUrlPolicy
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class NexinAndroidBridge(
    private val webView: WebView,
    private val onRequestGoogleSignIn: (intent: String, linkTicket: String) -> Unit,
    private val onSyncAuthState: (isAuthenticated: Boolean, userId: Long, usernameRequired: Boolean) -> Unit,
    private val onGetFcmTokenInfo: () -> String,
    private val onHasNotificationPermission: () -> Boolean,
    private val onRequestNotificationPermission: () -> Unit,
    private val onConsumePendingNotificationTap: () -> String,
) {
    private val mainHandler = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun isOfficialApp(): Boolean {
        return isCurrentOriginTrusted()
    }

    @JavascriptInterface
    fun flushCookies() {
        mainHandler.post {
            if (StoreUrlPolicy.isAllowedStoreUrl(webView.url)) {
                CookieManager.getInstance().flush()
            }
        }
    }

    @JavascriptInterface
    fun requestGoogleSignIn(intent: String?, linkTicket: String?) {
        val normalizedIntent = if (intent == "link") "link" else "login"
        val cleanTicket = linkTicket?.trim().orEmpty()
        mainHandler.post {
            if (StoreUrlPolicy.isAllowedStoreUrl(webView.url)) {
                onRequestGoogleSignIn(normalizedIntent, cleanTicket)
            }
        }
    }

    @JavascriptInterface
    fun syncAuthState(isAuthenticated: Boolean, userId: Long, usernameRequired: Boolean) {
        mainHandler.post {
            if (StoreUrlPolicy.isAllowedStoreUrl(webView.url)) {
                onSyncAuthState(isAuthenticated, userId, usernameRequired)
            }
        }
    }

    @JavascriptInterface
    fun getFcmTokenInfo(): String {
        if (!isCurrentOriginTrusted()) {
            return ""
        }
        return onGetFcmTokenInfo()
    }

    @JavascriptInterface
    fun hasNotificationPermission(): Boolean {
        if (!isCurrentOriginTrusted()) {
            return false
        }
        return onHasNotificationPermission()
    }

    @JavascriptInterface
    fun requestNotificationPermission() {
        mainHandler.post {
            if (StoreUrlPolicy.isAllowedStoreUrl(webView.url)) {
                onRequestNotificationPermission()
            }
        }
    }

    @JavascriptInterface
    fun consumePendingNotificationTap(): String {
        if (!isCurrentOriginTrusted()) {
            return ""
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return onConsumePendingNotificationTap()
        }
        val ref = AtomicReference("")
        val latch = CountDownLatch(1)
        mainHandler.post {
            try {
                if (StoreUrlPolicy.isAllowedStoreUrl(webView.url)) {
                    ref.set(onConsumePendingNotificationTap())
                }
            } finally {
                latch.countDown()
            }
        }
        try {
            latch.await(500, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            return ""
        }
        return ref.get()
    }

    fun dispatchGoogleAuthResult(
        intent: String,
        result: NativeGoogleAuthResult,
    ) {
        mainHandler.post {
            if (!StoreUrlPolicy.isAllowedStoreUrl(webView.url)) {
                return@post
            }

            val payload = JSONObject().apply {
                put("intent", if (intent == "link") "link" else "login")
                when (result) {
                    is NativeGoogleAuthResult.LoginSuccess -> {
                        put("success", true)
                        put("exchangeCode", result.exchangeCode)
                    }
                    is NativeGoogleAuthResult.LinkSuccess -> {
                        put("success", true)
                    }
                    is NativeGoogleAuthResult.Cancelled -> {
                        put("success", false)
                        put("cancelled", true)
                        put("stage", "credential_manager")
                        put("errorCode", "CM_CANCELED")
                    }
                    is NativeGoogleAuthResult.Error -> {
                        put("success", false)
                        put("error", result.message)
                        put("stage", result.stage)
                        put("errorCode", result.errorCode)
                    }
                }
            }

            val script =
                "window.__nexinOnGoogleAuthResult && window.__nexinOnGoogleAuthResult(${toSafeJsJson(payload)});"
            webView.evaluateJavascript(script, null)
        }
    }

    fun dispatchFcmToken(token: String, deviceId: String, appVersion: String) {
        mainHandler.post {
            if (!StoreUrlPolicy.isAllowedStoreUrl(webView.url)) {
                return@post
            }
            val payload = JSONObject().apply {
                put("token", token)
                put("deviceId", deviceId)
                put("appVersion", appVersion)
            }
            val script = "window.__nexinOnFcmToken && window.__nexinOnFcmToken(${toSafeJsJson(payload)});"
            webView.evaluateJavascript(script, null)
        }
    }

    fun dispatchNotificationTap(route: String, type: String, notificationId: Int) {
        mainHandler.post {
            if (!StoreUrlPolicy.isAllowedStoreUrl(webView.url)) {
                return@post
            }
            val payload = JSONObject().apply {
                put("route", route)
                put("type", type)
                if (notificationId > 0) {
                    put("notificationId", notificationId)
                }
            }
            val script =
                "window.__nexinOnNotificationTap && window.__nexinOnNotificationTap(${toSafeJsJson(payload)});"
            webView.evaluateJavascript(script, null)
        }
    }

    fun dispatchNotificationPermissionResult(granted: Boolean) {
        mainHandler.post {
            if (!StoreUrlPolicy.isAllowedStoreUrl(webView.url)) {
                return@post
            }
            val script =
                "window.__nexinOnNotificationPermissionResult && window.__nexinOnNotificationPermissionResult(${granted});"
            webView.evaluateJavascript(script, null)
        }
    }

    private fun toSafeJsJson(payload: JSONObject): String {
        return payload.toString()
            .replace("\u2028", "\\u2028")
            .replace("\u2029", "\\u2029")
    }

    private fun isCurrentOriginTrusted(): Boolean {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return StoreUrlPolicy.isAllowedStoreUrl(webView.url)
        }
        val allowed = AtomicBoolean(false)
        val latch = CountDownLatch(1)
        mainHandler.post {
            try {
                allowed.set(StoreUrlPolicy.isAllowedStoreUrl(webView.url))
            } finally {
                latch.countDown()
            }
        }
        try {
            latch.await(500, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            return false
        }
        return allowed.get()
    }
}
