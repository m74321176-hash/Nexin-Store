package com.nexin.store.sy.app.webview

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.os.Message
import android.util.AttributeSet
import android.view.MotionEvent
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewFeature

class NexinWebView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : WebView(context, attrs) {

    @Volatile
    var hasScrolledInnerContainer: Boolean = false
        private set

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) {
            if (scrollY > 0 || canScrollVertically(-1)) {
                hasScrolledInnerContainer = true
            } else {
                hasScrolledInnerContainer = false
                checkDomScrollTop(ev.x, ev.y)
            }
        }
        return super.dispatchTouchEvent(ev)
    }

    fun isStrictlyAtTop(): Boolean {
        return scrollY <= 0 && !canScrollVertically(-1) && !hasScrolledInnerContainer
    }

    private fun checkDomScrollTop(rawX: Float, rawY: Float) {
        if (!StoreUrlPolicy.isAllowedStoreUrl(url)) return
        val density = resources.displayMetrics.density.coerceAtLeast(1f)
        val cssX = (rawX / density).toInt()
        val cssY = (rawY / density).toInt()
        val script = """
            (function() {
              if ((window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0) > 1) {
                return true;
              }
              var el = document.elementFromPoint($cssX, $cssY);
              while (el && el !== document.body && el !== document.documentElement) {
                if (el.scrollTop && el.scrollTop > 1) return true;
                el = el.parentElement;
              }
              return false;
            })();
        """.trimIndent()
        evaluateJavascript(script) { value ->
            hasScrolledInnerContainer = value == "true"
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
fun configureSecureWebView(webView: WebView) {
    WebView.setWebContentsDebuggingEnabled(false)

    val cookieManager = CookieManager.getInstance()
    cookieManager.setAcceptCookie(true)
    cookieManager.setAcceptThirdPartyCookies(webView, true)

    webView.settings.apply {
        javaScriptEnabled = true
        domStorageEnabled = true
        databaseEnabled = true

        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        allowFileAccess = false
        allowContentAccess = false
        @Suppress("DEPRECATION")
        allowFileAccessFromFileURLs = false
        @Suppress("DEPRECATION")
        allowUniversalAccessFromFileURLs = false

        cacheMode = WebSettings.LOAD_DEFAULT
        useWideViewPort = true
        loadWithOverviewMode = true
        setSupportZoom(false)
        builtInZoomControls = false
        displayZoomControls = false
        javaScriptCanOpenWindowsAutomatically = false
        setSupportMultipleWindows(true)
        mediaPlaybackRequiresUserGesture = true
    }

    if (WebViewFeature.isFeatureSupported(WebViewFeature.SAFE_BROWSING_ENABLE)) {
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
            webView.settings.safeBrowsingEnabled = true
        }
    }
}

class NexinWebViewClient(
    private val onPageStartedCallback: (url: String?) -> Unit,
    private val onPageFinishedCallback: (url: String?, isAllowed: Boolean) -> Unit,
    private val onMainFrameNetworkError: () -> Unit,
) : WebViewClient() {

    override fun shouldOverrideUrlLoading(
        view: WebView,
        request: WebResourceRequest,
    ): Boolean {
        val targetUrl = request.url?.toString() ?: return true
        if (StoreUrlPolicy.isAllowedStoreUrl(targetUrl)) {
            return false
        }
        if (StoreUrlPolicy.isCleartextHttp(targetUrl)) {
            return true
        }
        if (request.isForMainFrame) {
            StoreUrlPolicy.openExternalSafely(view.context, targetUrl)
        }
        return true
    }

    override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
        super.onPageStarted(view, url, favicon)
        if (!StoreUrlPolicy.isAllowedStoreUrl(url)) {
            view.stopLoading()
            view.loadUrl(StoreUrlPolicy.BASE_URL)
            return
        }
        onPageStartedCallback(url)
    }

    override fun onPageFinished(view: WebView, url: String?) {
        super.onPageFinished(view, url)
        CookieManager.getInstance().flush()
        onPageFinishedCallback(url, StoreUrlPolicy.isAllowedStoreUrl(url))
    }

    override fun onReceivedError(
        view: WebView,
        request: WebResourceRequest,
        error: WebResourceError,
    ) {
        super.onReceivedError(view, request, error)
        if (request.isForMainFrame) {
            onMainFrameNetworkError()
        }
    }

    override fun onReceivedHttpError(
        view: WebView,
        request: WebResourceRequest,
        errorResponse: WebResourceResponse,
    ) {
        super.onReceivedHttpError(view, request, errorResponse)
        // Do not wipe current page on HTTP API errors; only handle if needed
    }
}

class NexinWebChromeClient(
    private val onFileChooserRequested: (
        callback: ValueCallback<Array<Uri>>,
        params: FileChooserParams,
    ) -> Boolean,
    private val onProgressChangedCallback: (progress: Int) -> Unit,
) : WebChromeClient() {

    override fun onProgressChanged(view: WebView?, newProgress: Int) {
        super.onProgressChanged(view, newProgress)
        onProgressChangedCallback(newProgress)
    }

    override fun onShowFileChooser(
        webView: WebView?,
        filePathCallback: ValueCallback<Array<Uri>>,
        fileChooserParams: FileChooserParams,
    ): Boolean {
        return onFileChooserRequested(filePathCallback, fileChooserParams)
    }

    override fun onCreateWindow(
        view: WebView?,
        isDialog: Boolean,
        isUserGesture: Boolean,
        resultMsg: Message?,
    ): Boolean {
        val hitTestResult = view?.hitTestResult
        val targetUrl = hitTestResult?.extra
        if (!targetUrl.isNullOrBlank() && view != null) {
            if (StoreUrlPolicy.isAllowedStoreUrl(targetUrl)) {
                view.loadUrl(targetUrl)
            } else {
                StoreUrlPolicy.openExternalSafely(view.context, targetUrl)
            }
        }
        return false
    }
}
