package com.nexin.store.sy.app.auth

import android.app.Activity
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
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
    data class Error(
        val message: String,
        val stage: String = "unknown",
        val errorCode: String = "UNKNOWN",
    ) : NativeGoogleAuthResult()
}

private class BackendAuthException(
    message: String,
    val errorCode: String,
) : IOException(message)

private class ConfigAuthException(
    message: String,
    val errorCode: String,
) : IOException(message)

class GoogleSignInManager(private val activity: Activity) {

    private val credentialManager: CredentialManager by lazy {
        CredentialManager.create(activity)
    }

    @Volatile
    private var serverVerifiedWebClientId: String? = null

    suspend fun authenticate(
        intent: String,
        linkTicket: String = "",
    ): NativeGoogleAuthResult {
        val normalizedIntent = if (intent == "link") "link" else "login"
        if (normalizedIntent == "link" && linkTicket.isBlank()) {
            Log.w(TAG, "stage=init code=LINK_TICKET_EMPTY")
            return NativeGoogleAuthResult.Error(
                message = "جلسة ربط حساب Google غير صالحة.",
                stage = "init",
                errorCode = "LINK_TICKET_EMPTY",
            )
        }

        val webClientId = try {
            resolveWebClientId()
        } catch (e: ConfigAuthException) {
            Log.w(TAG, "stage=config code=${e.errorCode}")
            return NativeGoogleAuthResult.Error(
                message = e.message ?: "تعذر جلب إعدادات تسجيل الدخول عبر Google من الخادم.",
                stage = "config",
                errorCode = e.errorCode,
            )
        } catch (e: Exception) {
            Log.w(TAG, "stage=config code=CONFIG_FETCH_ERROR")
            return NativeGoogleAuthResult.Error(
                message = e.message ?: "تعذر جلب إعدادات تسجيل الدخول عبر Google من الخادم.",
                stage = "config",
                errorCode = "CONFIG_FETCH_ERROR",
            )
        }

        if (webClientId.isBlank()) {
            Log.w(TAG, "stage=config code=WEB_CLIENT_ID_EMPTY")
            return NativeGoogleAuthResult.Error(
                message = "تسجيل الدخول عبر Google غير مفعّل بعد على الخادم.",
                stage = "config",
                errorCode = "WEB_CLIENT_ID_EMPTY",
            )
        }

        val nonce = generateNonce()
        val lastAttemptStartMs = longArrayOf(SystemClock.elapsedRealtime())

        val credentialResponse = try {
            requestGoogleCredential(webClientId, nonce, lastAttemptStartMs)
        } catch (e: GetCredentialCancellationException) {
            val elapsedMs = SystemClock.elapsedRealtime() - lastAttemptStartMs[0]
            val rawDetail = "${e.type} ${e.errorMessage ?: ""} ${e.message ?: ""}".lowercase()
            Log.w(TAG, "stage=credential_manager code=CM_CANCELED elapsedMs=$elapsedMs")
            if (elapsedMs < 280L || rawDetail.contains("developer") || rawDetail.contains("10:") || rawDetail.contains("28444")) {
                return NativeGoogleAuthResult.Error(
                    message = "تعذر فتح نافذة اختيار حساب Google على الجهاز. تأكد من تفعيل خدمات Google Play وتسجيل بصمة SHA-1 لشهادة التطبيق.",
                    stage = "credential_manager",
                    errorCode = "CM_ABORTED_FAST",
                )
            }
            return NativeGoogleAuthResult.Cancelled
        } catch (e: NoCredentialException) {
            val code = classifyCredentialExceptionCode(e)
            Log.w(TAG, "stage=credential_manager code=$code")
            return NativeGoogleAuthResult.Error(
                message = mapCredentialExceptionMessage(e, code),
                stage = "credential_manager",
                errorCode = code,
            )
        } catch (e: GetCredentialException) {
            val code = classifyCredentialExceptionCode(e)
            Log.w(TAG, "stage=credential_manager code=$code")
            return NativeGoogleAuthResult.Error(
                message = mapCredentialExceptionMessage(e, code),
                stage = "credential_manager",
                errorCode = code,
            )
        } catch (_: Exception) {
            Log.w(TAG, "stage=credential_manager code=CM_UNEXPECTED")
            return NativeGoogleAuthResult.Error(
                message = "تعذر إتمام اختيار حساب Google، يرجى المحاولة مجدداً.",
                stage = "credential_manager",
                errorCode = "CM_UNEXPECTED",
            )
        }

        val idToken = extractIdToken(credentialResponse)
            ?: run {
                Log.w(TAG, "stage=id_token_extract code=TOKEN_PARSE_EMPTY")
                return NativeGoogleAuthResult.Error(
                    message = "تعذر قراءة بيانات المصادقة من حساب Google المختار.",
                    stage = "id_token_extract",
                    errorCode = "TOKEN_PARSE_EMPTY",
                )
            }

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
        } catch (e: BackendAuthException) {
            Log.w(TAG, "stage=backend_verify code=${e.errorCode}")
            NativeGoogleAuthResult.Error(
                message = e.message ?: "تعذر التحقق من حساب Google مع الخادم.",
                stage = "backend_verify",
                errorCode = e.errorCode,
            )
        } catch (e: Exception) {
            Log.w(TAG, "stage=backend_verify code=BACKEND_NETWORK_ERROR")
            NativeGoogleAuthResult.Error(
                message = e.message ?: "تعذر الاتصال بالخادم للتحقق من حساب Google.",
                stage = "backend_verify",
                errorCode = "BACKEND_NETWORK_ERROR",
            )
        }
    }

    private suspend fun requestGoogleCredential(
        webClientId: String,
        nonce: String,
        lastAttemptStartMs: LongArray,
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

        lastAttemptStartMs[0] = SystemClock.elapsedRealtime()
        return try {
            credentialManager.getCredential(
                context = activity,
                request = primaryRequest,
            )
        } catch (cancelError: GetCredentialCancellationException) {
            val primaryElapsedMs = SystemClock.elapsedRealtime() - lastAttemptStartMs[0]
            val rawDetail = "${cancelError.type} ${cancelError.errorMessage ?: ""} ${cancelError.message ?: ""}".lowercase()
            val shouldFallback = primaryElapsedMs < 280L ||
                rawDetail.contains("developer") ||
                rawDetail.contains("10:") ||
                rawDetail.contains("28444")
            if (!shouldFallback) {
                throw cancelError
            }
            val signInWithGoogleOption = GetSignInWithGoogleOption.Builder(webClientId)
                .setNonce(nonce)
                .build()
            val fallbackRequest = GetCredentialRequest.Builder()
                .addCredentialOption(signInWithGoogleOption)
                .build()
            lastAttemptStartMs[0] = SystemClock.elapsedRealtime()
            credentialManager.getCredential(
                context = activity,
                request = fallbackRequest,
            )
        } catch (_: GetCredentialException) {
            val signInWithGoogleOption = GetSignInWithGoogleOption.Builder(webClientId)
                .setNonce(nonce)
                .build()

            val fallbackRequest = GetCredentialRequest.Builder()
                .addCredentialOption(signInWithGoogleOption)
                .build()

            lastAttemptStartMs[0] = SystemClock.elapsedRealtime()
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
        serverVerifiedWebClientId?.let { if (it.isNotBlank()) return it }

        val buildConfigFallback = BuildConfig.GOOGLE_WEB_CLIENT_ID.trim()

        return withContext(Dispatchers.IO) {
            val url = URL("${StoreUrlPolicy.BASE_URL}/api/auth/google/client-config")
            val conn = (url.openConnection() as HttpsURLConnection).apply {
                requestMethod = "GET"
                instanceFollowRedirects = false
                connectTimeout = 10_000
                readTimeout = 10_000
                setRequestProperty("Accept", "application/json")
            }

            try {
                val statusCode = conn.responseCode
                val bodyText = readResponseBody(conn, statusCode)
                if (statusCode !in 200..299) {
                    if (buildConfigFallback.isNotEmpty()) {
                        return@withContext buildConfigFallback
                    }
                    throw ConfigAuthException(
                        message = "تعذر تحميل إعدادات Google من الخادم.",
                        errorCode = "CONFIG_HTTP_$statusCode",
                    )
                }
                val json = JSONObject(bodyText)
                val configured = json.optBoolean("configured", false)
                val clientId = json.optString("webClientId", "").trim()
                if (!configured || clientId.isEmpty()) {
                    throw ConfigAuthException(
                        message = "تسجيل الدخول عبر Google غير مفعّل على الخادم.",
                        errorCode = "SERVER_GOOGLE_DISABLED",
                    )
                }
                serverVerifiedWebClientId = clientId
                clientId
            } catch (e: ConfigAuthException) {
                throw e
            } catch (e: Exception) {
                if (buildConfigFallback.isNotEmpty()) {
                    return@withContext buildConfigFallback
                }
                throw ConfigAuthException(
                    message = "تعذر الاتصال بالخادم لجلب إعدادات Google.",
                    errorCode = "CONFIG_NETWORK_ERROR",
                )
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
            throw BackendAuthException(
                message = "استجابة الخادم لا تحتوي على رمز جلسة صالح.",
                errorCode = "EXCHANGE_CODE_MISSING",
            )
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
            throw BackendAuthException(
                message = "تعذر تأكيد ربط حساب Google على الخادم.",
                errorCode = "LINK_CONFIRM_FAILED",
            )
        }
    }

    private fun postJson(endpoint: String, body: JSONObject): JSONObject {
        val url = URL(endpoint)
        val conn = (url.openConnection() as HttpsURLConnection).apply {
            requestMethod = "POST"
            instanceFollowRedirects = false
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
                val serverCode = parsed.optString("code", "").trim()
                val code = if (serverCode.isNotEmpty()) {
                    "BACKEND_${statusCode}_$serverCode"
                } else {
                    "BACKEND_HTTP_$statusCode"
                }
                throw BackendAuthException(
                    message = serverError.ifEmpty {
                        "تعذر إتمام المصادقة عبر Google على الخادم."
                    },
                    errorCode = code,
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

    private fun classifyCredentialExceptionCode(e: GetCredentialException): String {
        val raw = "${e.type} ${e.errorMessage ?: ""} ${e.message ?: ""}".lowercase()
        return when {
            raw.contains("developer_error") || raw.contains("28444") || raw.contains("10:") || raw.contains("[10]") ->
                "CM_DEV_ERROR_10"
            raw.contains("16:") || raw.contains("[16]") || raw.contains("reauth") ->
                "CM_REAUTH_16"
            raw.contains("network") || raw.contains("7:") || raw.contains("[7]") ->
                "CM_NETWORK_7"
            e is GetCredentialProviderConfigurationException ->
                "CM_PROVIDER_CONFIG"
            e is NoCredentialException ->
                "CM_NO_CREDENTIAL"
            else ->
                "CM_GET_CREDENTIAL"
        }
    }

    private fun mapCredentialExceptionMessage(
        e: GetCredentialException,
        code: String,
    ): String {
        return when (code) {
            "CM_DEV_ERROR_10" ->
                "إعدادات تسجيل الدخول عبر Google للتطبيق غير مكتملة (تأكد من تسجيل بصمة SHA-1 لشهادة التوقيع ومعرّف التطبيق com.nexin.store.sy.app في Google Cloud Console)."
            "CM_REAUTH_16" ->
                "تعذر توثيق حساب Google من خدمات Google Play على هذا الجهاز (تأكد من مطابقة بصمة SHA-1 للشهادة ومن تحديث خدمات Google Play)."
            "CM_NETWORK_7" ->
                "تعذر الاتصال بخدمات Google، تحقق من اتصال الإنترنت وحاول مجدداً."
            "CM_PROVIDER_CONFIG" ->
                "مزود تسجيل الدخول عبر Google غير متاح على هذا الجهاز أو خدمات Google Play بحاجة للتحديث."
            "CM_NO_CREDENTIAL" ->
                "لم يتم العثور على حساب Google مؤهل على الجهاز، أو أن بصمة SHA-1 للتطبيق غير مسجلة في Google Cloud Console."
            else -> {
                val hint = e.errorMessage?.toString()?.trim().orEmpty()
                if (hint.isNotEmpty() && hint.length <= 120 && !hint.contains("token", ignoreCase = true)) {
                    "تعذر إكمال تسجيل الدخول عبر Google، يرجى المحاولة مجدداً."
                } else {
                    "تعذر إكمال تسجيل الدخول عبر Google، يرجى المحاولة مجدداً."
                }
            }
        }
    }

    companion object {
        private const val TAG = "NexinGoogleSignIn"
    }
}
