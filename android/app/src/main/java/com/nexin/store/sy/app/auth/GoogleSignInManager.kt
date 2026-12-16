package com.nexin.store.sy.app.auth

import android.app.Activity
import android.util.Base64
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException
import com.nexin.store.sy.app.BuildConfig
import com.nexin.store.sy.app.webview.StoreUrlPolicy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.IOException
import java.net.URL
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import javax.net.ssl.HttpsURLConnection

sealed class NativeGoogleAuthResult {
    data class LoginSuccess(val exchangeCode: String) : NativeGoogleAuthResult()
    data object LinkSuccess : NativeGoogleAuthResult()
    data object Cancelled : NativeGoogleAuthResult()
    data class Error(val message: String) : NativeGoogleAuthResult()
}

class GoogleSignInManager(private val activity: Activity) {

    private val credentialManager: CredentialManager by lazy {
        CredentialManager.create(activity)
    }

    @Volatile
    private var cachedWebClientId: String? =
        BuildConfig.GOOGLE_WEB_CLIENT_ID.trim().takeIf { it.isNotEmpty() }

    suspend fun authenticate(
        intent: String,
        linkTicket: String = "",
    ): NativeGoogleAuthResult {
        val normalizedIntent = if (intent == "link") "link" else "login"
        if (normalizedIntent == "link" && linkTicket.isBlank()) {
            return NativeGoogleAuthResult.Error("جلسة ربط حساب Google غير صالحة.")
        }

        val webClientId = try {
            resolveWebClientId()
        } catch (e: Exception) {
            return NativeGoogleAuthResult.Error(
                e.message ?: "تعذر جلب إعدادات تسجيل الدخول عبر Google من الخادم."
            )
        }

        if (webClientId.isBlank()) {
            return NativeGoogleAuthResult.Error(
                "تسجيل الدخول عبر Google غير مفعّل بعد على الخادم."
            )
        }

        val nonce = generateNonce()

        val credentialResponse = try {
            requestGoogleCredential(webClientId, nonce)
        } catch (_: GetCredentialCancellationException) {
            return NativeGoogleAuthResult.Cancelled
        } catch (_: NoCredentialException) {
            return NativeGoogleAuthResult.Error(
                "لم يتم العثور على حساب Google مؤهل على الجهاز. أضف حساب Google في إعدادات الجهاز ثم أعد المحاولة."
            )
        } catch (e: GetCredentialException) {
            return NativeGoogleAuthResult.Error(
                mapCredentialExceptionMessage(e)
            )
        } catch (e: Exception) {
            return NativeGoogleAuthResult.Error(
                "تعذر إتمام اختيار حساب Google، يرجى المحاولة مجدداً."
            )
        }

        val idToken = extractIdToken(credentialResponse)
            ?: return NativeGoogleAuthResult.Error(
                "تعذر قراءة بيانات المصادقة من حساب Google المختار."
            )

        return try {
            withContext(Dispatchers.IO) {
                if (normalizedIntent == "link") {
                    verifyLinkWithBackend(idToken = idToken, linkTicket = linkTicket, nonce = nonce)
                    NativeGoogleAuthResult.LinkSuccess
                } else {
                    val exchangeCode = verifyLoginWithBackend(idToken = idToken, nonce = nonce)
                    NativeGoogleAuthResult.LoginSuccess(exchangeCode)
                }
            }
        } catch (e: Exception) {
            NativeGoogleAuthResult.Error(
                e.message ?: "تعذر التحقق من حساب Google مع الخادم."
            )
        }
    }

    private suspend fun requestGoogleCredential(
        webClientId: String,
        nonce: String,
    ): GetCredentialResponse {
        val googleIdOption = GetGoogleIdOption.Builder()
            .setFilterByAuthorizedAccounts(false)
            .setServerClientId(webClientId)
            .setAutoSelectEnabled(false)
            .setNonce(nonce)
            .build()

        val primaryRequest = GetCredentialRequest.Builder()
            .addCredentialOption(googleIdOption)
            .build()

        return try {
            credentialManager.getCredential(
                context = activity,
                request = primaryRequest,
            )
        } catch (primaryError: NoCredentialException) {
            val signInWithGoogleOption = GetSignInWithGoogleOption.Builder(webClientId)
                .setNonce(nonce)
                .build()

            val fallbackRequest = GetCredentialRequest.Builder()
                .addCredentialOption(signInWithGoogleOption)
                .build()

            credentialManager.getCredential(
                context = activity,
                request = fallbackRequest,
            )
        }
    }

    private fun extractIdToken(response: GetCredentialResponse): String? {
        val credential = response.credential
        if (credential !is CustomCredential) return null
        if (credential.type != GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
            return null
        }
        return try {
            val googleIdCredential = GoogleIdTokenCredential.createFrom(credential.data)
            googleIdCredential.idToken.takeIf { it.isNotBlank() }
        } catch (_: GoogleIdTokenParsingException) {
            null
        }
    }

    private suspend fun resolveWebClientId(): String {
        cachedWebClientId?.let { if (it.isNotBlank()) return it }

        return withContext(Dispatchers.IO) {
            val url = URL("${StoreUrlPolicy.BASE_URL}/api/auth/google/client-config")
            val conn = (url.openConnection() as HttpsURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10_000
                readTimeout = 10_000
                setRequestProperty("Accept", "application/json")
            }

            try {
                val statusCode = conn.responseCode
                val bodyText = readResponseBody(conn, statusCode)
                if (statusCode !in 200..299) {
                    throw IOException("تعذر تحميل إعدادات Google من الخادم.")
                }
                val json = JSONObject(bodyText)
                val configured = json.optBoolean("configured", false)
                val clientId = json.optString("webClientId", "").trim()
                if (!configured || clientId.isEmpty()) {
                    throw IllegalStateException("تسجيل الدخول عبر Google غير مفعّل على الخادم.")
                }
                cachedWebClientId = clientId
                clientId
            } finally {
                conn.disconnect()
            }
        }
    }

    private fun verifyLoginWithBackend(idToken: String, nonce: String): String {
        val payload = JSONObject().apply {
            put("idToken", idToken)
            put("nonce", nonce)
        }
        val responseJson = postJson(
            endpoint = "${StoreUrlPolicy.BASE_URL}/api/auth/google/native",
            body = payload,
        )
        val exchangeCode = responseJson.optString("exchangeCode", "").trim()
        if (exchangeCode.isEmpty()) {
            throw IOException("استجابة الخادم لا تحتوي على رمز جلسة صالح.")
        }
        return exchangeCode
    }

    private fun verifyLinkWithBackend(
        idToken: String,
        linkTicket: String,
        nonce: String,
    ) {
        val payload = JSONObject().apply {
            put("idToken", idToken)
            put("linkTicket", linkTicket)
            put("nonce", nonce)
        }
        val responseJson = postJson(
            endpoint = "${StoreUrlPolicy.BASE_URL}/api/auth/google/native/link",
            body = payload,
        )
        if (!responseJson.optBoolean("ok", false)) {
            throw IOException("تعذر تأكيد ربط حساب Google على الخادم.")
        }
    }

    private fun postJson(endpoint: String, body: JSONObject): JSONObject {
        val url = URL(endpoint)
        val conn = (url.openConnection() as HttpsURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 15_000
            readTimeout = 15_000
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Accept", "application/json")
            setRequestProperty("X-Requested-With", "com.nexin.store.sy.app")
        }

        try {
            conn.outputStream.use { os ->
                os.write(body.toString().toByteArray(StandardCharsets.UTF_8))
            }

            val statusCode = conn.responseCode
            val rawResponse = readResponseBody(conn, statusCode)
            val parsed = try {
                if (rawResponse.isNotBlank()) JSONObject(rawResponse) else JSONObject()
            } catch (_: Exception) {
                JSONObject()
            }

            if (statusCode !in 200..299) {
                val serverError = parsed.optString("error", "").trim()
                throw IOException(
                    serverError.ifEmpty {
                        "تعذر إتمام المصادقة عبر Google على الخادم."
                    }
                )
            }

            return parsed
        } finally {
            conn.disconnect()
        }
    }

    private fun readResponseBody(conn: HttpsURLConnection, statusCode: Int): String {
        val stream = if (statusCode in 200..299) conn.inputStream else conn.errorStream
        return stream?.bufferedReader(StandardCharsets.UTF_8)?.use { it.readText() } ?: ""
    }

    private fun generateNonce(): String {
        val bytes = ByteArray(32)
        SecureRandom().nextBytes(bytes)
        return Base64.encodeToString(
            bytes,
            Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING
        )
    }

    private fun mapCredentialExceptionMessage(e: GetCredentialException): String {
        val raw = e.message?.lowercase() ?: ""
        return when {
            raw.contains("developer_error") || raw.contains("10:") ->
                "إعدادات تسجيل الدخول عبر Google للتطبيق غير مكتملة (تأكد من تسجيل بصمة SHA-1 ومعرّف التطبيق)."
            raw.contains("network") ->
                "تعذر الاتصال بخدمات Google، تحقق من اتصال الإنترنت وحاول مجدداً."
            else ->
                "تعذر إكمال تسجيل الدخول عبر Google، يرجى المحاولة مجدداً."
        }
    }
}
