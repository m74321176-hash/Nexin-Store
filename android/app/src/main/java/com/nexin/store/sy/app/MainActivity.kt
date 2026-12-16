package com.nexin.store.sy.app

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.os.SystemClock
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.lifecycle.lifecycleScope
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import com.nexin.store.sy.app.auth.GoogleSignInManager
import com.nexin.store.sy.app.bridge.NexinAndroidBridge
import com.nexin.store.sy.app.network.NetworkMonitor
import com.nexin.store.sy.app.ui.NexinColors
import com.nexin.store.sy.app.ui.NexinTheme
import com.nexin.store.sy.app.ui.OfflineScreen
import com.nexin.store.sy.app.webview.NexinWebChromeClient
import com.nexin.store.sy.app.webview.NexinWebView
import com.nexin.store.sy.app.webview.NexinWebViewClient
import com.nexin.store.sy.app.webview.StoreUrlPolicy
import com.nexin.store.sy.app.webview.configureSecureWebView
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {

    private lateinit var networkMonitor: NetworkMonitor
    private lateinit var googleSignInManager: GoogleSignInManager

    private var webView: NexinWebView? = null
    private var swipeRefreshLayout: SwipeRefreshLayout? = null
    private var bridge: NexinAndroidBridge? = null

    private var filePathCallback: ValueCallback<Array<Uri>>? = null

    private var hasLoadedAnyPage by mutableStateOf(false)
    private var mainFrameFailed by mutableStateOf(false)
    private var pageProgress by mutableIntStateOf(0)
    private var isPageLoading by mutableStateOf(true)
    private var isRetryingOffline by mutableStateOf(false)
    private var splashReady = false
    private var lastIsOnline = true

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = filePathCallback
        filePathCallback = null
        if (callback == null) return@registerForActivityResult

        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
            ?: result.data?.data?.let { arrayOf(it) }
        callback.onReceiveValue(uris)
    }

    @SuppressLint("JavascriptInterface")
    override fun onCreate(savedInstanceState: Bundle?) {
        val splashStartMs = SystemClock.elapsedRealtime()
        val splashScreen = installSplashScreen()
        splashScreen.setKeepOnScreenCondition {
            !splashReady && (SystemClock.elapsedRealtime() - splashStartMs < 1400L)
        }

        super.onCreate(savedInstanceState)

        networkMonitor = NetworkMonitor(this)
        googleSignInManager = GoogleSignInManager(this)
        lastIsOnline = networkMonitor.refreshNow()

        val initialUrl = StoreUrlPolicy.sanitizeStoreEntryUrl(intent?.dataString)

        val createdWebView = NexinWebView(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            configureSecureWebView(this)
        }

        val createdBridge = NexinAndroidBridge(
            webView = createdWebView,
            onRequestGoogleSignIn = { authIntent, linkTicket ->
                lifecycleScope.launch {
                    val result = googleSignInManager.authenticate(
                        intent = authIntent,
                        linkTicket = linkTicket,
                    )
                    bridge?.dispatchGoogleAuthResult(authIntent, result)
                }
            },
            onSyncAuthState = { _, _, _ ->
                CookieManager.getInstance().flush()
            },
        )
        createdWebView.addJavascriptInterface(createdBridge, "NexinAndroid")

        val createdSwipeRefresh = SwipeRefreshLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            val isDark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
                Configuration.UI_MODE_NIGHT_YES
            setColorSchemeColors(
                if (isDark) 0xFFD4AF37.toInt() else 0xFF9A6F1A.toInt()
            )
            setProgressBackgroundColorSchemeColor(
                if (isDark) 0xFF151310.toInt() else 0xFFFFFFFF.toInt()
            )
            setOnChildScrollUpCallback { _, _ ->
                !createdWebView.isStrictlyAtTop()
            }
            setOnRefreshListener {
                if (!networkMonitor.refreshNow()) {
                    isRefreshing = false
                    Toast.makeText(
                        this@MainActivity,
                        getString(R.string.offline_title),
                        Toast.LENGTH_SHORT
                    ).show()
                    return@setOnRefreshListener
                }
                val target = createdWebView.url
                if (StoreUrlPolicy.isAllowedStoreUrl(target)) {
                    createdWebView.reload()
                } else {
                    createdWebView.loadUrl(StoreUrlPolicy.BASE_URL)
                }
            }
            addView(createdWebView)
        }

        createdWebView.webViewClient = NexinWebViewClient(
            onPageStartedCallback = {
                isPageLoading = true
                if (networkMonitor.refreshNow()) {
                    mainFrameFailed = false
                }
            },
            onPageFinishedCallback = { _, isAllowed ->
                isPageLoading = false
                isRetryingOffline = false
                createdSwipeRefresh.isRefreshing = false
                splashReady = true
                if (isAllowed && networkMonitor.refreshNow()) {
                    hasLoadedAnyPage = true
                    mainFrameFailed = false
                }
            },
            onMainFrameNetworkError = {
                isPageLoading = false
                isRetryingOffline = false
                createdSwipeRefresh.isRefreshing = false
                splashReady = true
                if (!networkMonitor.refreshNow() || !hasLoadedAnyPage) {
                    mainFrameFailed = true
                }
            },
        )

        createdWebView.webChromeClient = NexinWebChromeClient(
            onFileChooserRequested = { callback, params ->
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback
                return@NexinWebChromeClient try {
                    fileChooserLauncher.launch(params.createIntent())
                    true
                } catch (_: Exception) {
                    filePathCallback = null
                    false
                }
            },
            onProgressChangedCallback = { progress ->
                pageProgress = progress
            },
        )

        createdWebView.setDownloadListener { downloadUrl, userAgent, contentDisposition, mimetype, _ ->
            if (!StoreUrlPolicy.isHttpsUrl(downloadUrl)) {
                Toast.makeText(this, getString(R.string.download_failed), Toast.LENGTH_SHORT).show()
                return@setDownloadListener
            }
            try {
                val fileName = URLUtil.guessFileName(downloadUrl, contentDisposition, mimetype)
                val request = DownloadManager.Request(Uri.parse(downloadUrl)).apply {
                    setMimeType(mimetype)
                    val cookies = CookieManager.getInstance().getCookie(downloadUrl)
                    if (!cookies.isNullOrBlank()) {
                        addRequestHeader("Cookie", cookies)
                    }
                    addRequestHeader("User-Agent", userAgent)
                    setTitle(fileName)
                    setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
                }
                val dm = getSystemService(DOWNLOAD_SERVICE) as DownloadManager
                dm.enqueue(request)
                Toast.makeText(this, getString(R.string.download_started), Toast.LENGTH_SHORT).show()
            } catch (_: Exception) {
                Toast.makeText(this, getString(R.string.download_failed), Toast.LENGTH_SHORT).show()
            }
        }

        webView = createdWebView
        swipeRefreshLayout = createdSwipeRefresh
        bridge = createdBridge

        if (savedInstanceState != null) {
            createdWebView.restoreState(savedInstanceState)
            hasLoadedAnyPage = true
        } else if (lastIsOnline) {
            createdWebView.loadUrl(initialUrl)
        } else {
            mainFrameFailed = true
            isPageLoading = false
            splashReady = true
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val currentWebView = webView
                if (currentWebView != null && currentWebView.canGoBack()) {
                    currentWebView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })

        lifecycleScope.launch {
            networkMonitor.isOnline.collectLatest { online ->
                val transitionedOnline = !lastIsOnline && online
                lastIsOnline = online
                if (transitionedOnline) {
                    if (mainFrameFailed || !hasLoadedAnyPage) {
                        retryLoadStore()
                    }
                }
            }
        }

        setContent {
            val online by networkMonitor.isOnline.collectAsState()
            val showOfflineScreen = (!online && !hasLoadedAnyPage) || (!online && mainFrameFailed) || (mainFrameFailed && !hasLoadedAnyPage)

            NexinTheme {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .safeDrawingPadding(),
                ) {
                    AndroidView(
                        factory = { createdSwipeRefresh },
                        modifier = Modifier.fillMaxSize(),
                    )

                    if (isPageLoading && pageProgress in 1..99 && !showOfflineScreen) {
                        LinearProgressIndicator(
                            progress = { pageProgress / 100f },
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(2.dp)
                                .align(Alignment.TopCenter),
                            color = NexinColors.LightGoldBright,
                            trackColor = Color.Transparent,
                        )
                    }

                    AnimatedVisibility(
                        visible = showOfflineScreen,
                        enter = fadeIn(),
                        exit = fadeOut(),
                    ) {
                        OfflineScreen(
                            onRetry = { retryLoadStore() },
                            isRetrying = isRetryingOffline,
                        )
                    }
                }
            }
        }
    }

    private fun retryLoadStore() {
        val currentWebView = webView ?: return
        isRetryingOffline = true
        if (!networkMonitor.refreshNow()) {
            isRetryingOffline = false
            return
        }
        mainFrameFailed = false
        val current = currentWebView.url
        if (StoreUrlPolicy.isAllowedStoreUrl(current) && hasLoadedAnyPage) {
            currentWebView.reload()
        } else {
            currentWebView.loadUrl(StoreUrlPolicy.BASE_URL)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val deepLinkUrl = intent.dataString
        if (StoreUrlPolicy.isAllowedStoreUrl(deepLinkUrl)) {
            webView?.loadUrl(deepLinkUrl!!)
        }
    }

    override fun onStart() {
        super.onStart()
        networkMonitor.start()
    }

    override fun onResume() {
        super.onResume()
        webView?.onResume()
    }

    override fun onPause() {
        webView?.onPause()
        CookieManager.getInstance().flush()
        super.onPause()
    }

    override fun onStop() {
        networkMonitor.stop()
        CookieManager.getInstance().flush()
        super.onStop()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView?.saveState(outState)
    }

    override fun onDestroy() {
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        webView?.apply {
            removeJavascriptInterface("NexinAndroid")
            stopLoading()
            destroy()
        }
        webView = null
        swipeRefreshLayout = null
        bridge = null
        super.onDestroy()
    }
}
