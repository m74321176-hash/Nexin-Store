package com.nexin.store.sy.app.webview

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import java.net.URI
import java.util.Locale

object StoreUrlPolicy {
    const val BASE_URL = "https://nexin-store.top"
    private val ALLOWED_HOSTS = setOf("nexin-store.top", "www.nexin-store.top")

    fun isAllowedStoreUrl(rawUrl: String?): Boolean {
        if (rawUrl.isNullOrBlank()) return false
        return try {
            val uri = URI(rawUrl.trim())
            val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return false
            val host = uri.host?.lowercase(Locale.ROOT) ?: return false
            val port = uri.port
            scheme == "https" &&
                uri.userInfo == null &&
                (port == -1 || port == 443) &&
                ALLOWED_HOSTS.contains(host)
        } catch (_: Exception) {
            false
        }
    }

    fun isHttpsUrl(rawUrl: String?): Boolean {
        if (rawUrl.isNullOrBlank()) return false
        return try {
            val uri = URI(rawUrl.trim())
            uri.scheme?.lowercase(Locale.ROOT) == "https" && !uri.host.isNullOrBlank()
        } catch (_: Exception) {
            false
        }
    }

    fun isCleartextHttp(rawUrl: String?): Boolean {
        if (rawUrl.isNullOrBlank()) return false
        return try {
            URI(rawUrl.trim()).scheme?.lowercase(Locale.ROOT) == "http"
        } catch (_: Exception) {
            false
        }
    }

    fun isExternalAppScheme(rawUrl: String?): Boolean {
        if (rawUrl.isNullOrBlank()) return false
        return try {
            val scheme = URI(rawUrl.trim()).scheme?.lowercase(Locale.ROOT) ?: return false
            scheme == "mailto" || scheme == "tel" || scheme == "sms" || scheme == "tg" || scheme == "whatsapp"
        } catch (_: Exception) {
            false
        }
    }

    fun sanitizeStoreEntryUrl(rawUrl: String?): String {
        return if (isAllowedStoreUrl(rawUrl)) {
            rawUrl!!.trim()
        } else {
            BASE_URL
        }
    }

    fun openExternalSafely(context: Context, rawUrl: String): Boolean {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty() || isCleartextHttp(trimmed)) {
            return false
        }
        val uri = Uri.parse(trimmed)
        return try {
            if (isHttpsUrl(trimmed)) {
                val customTabsIntent = CustomTabsIntent.Builder()
                    .setShowTitle(true)
                    .build()
                customTabsIntent.launchUrl(context, uri)
                true
            } else if (isExternalAppScheme(trimmed)) {
                val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
                true
            } else {
                false
            }
        } catch (_: Exception) {
            try {
                if (isHttpsUrl(trimmed) || isExternalAppScheme(trimmed)) {
                    val fallback = Intent(Intent.ACTION_VIEW, uri).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    context.startActivity(fallback)
                    true
                } else {
                    false
                }
            } catch (_: Exception) {
                false
            }
        }
    }
}
