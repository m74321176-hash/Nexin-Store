package com.nexin.store.sy.app.bridge

import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.nexin.store.sy.app.auth.NativeGoogleAuthResult
import com.nexin.store.sy.app.webview.StoreUrlPolicy
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class NexinAndroidBridge(
    private val webView: WebView,
    private val onRequestGoogleSignIn: (intent: String, linkTicket: String) -> Unit,
    private val onSyncAuthState: (isAuthenticated: Boolean, userId: Long, usernameRequired: Boolean) -> Unit,
) {
    private val mainHandler = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun isOfficialApp(): Boolean {
        return isCurrentOriginTrusted()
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
                    }
                    is NativeGoogleAuthResult.Error -> {
                        put("success", false)
                        put("error", result.message)
                    }
                }
            }

            val script =
                "window.__nexinOnGoogleAuthResult && window.__nexinOnGoogleAuthResult(${payload});"
            webView.evaluateJavascript(script, null)
        }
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
