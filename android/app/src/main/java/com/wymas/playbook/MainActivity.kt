package com.wymas.playbook

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var rootLayout: FrameLayout
    private lateinit var webView: WebView
    private lateinit var splashOverlay: FrameLayout
    private lateinit var shareQueue: ShareQueueStore
    private lateinit var billingManager: PlayBillingManager

    private val mainHandler = Handler(Looper.getMainLooper())
    private var pendingDeepLink: String? = null
    private var pageLoaded = false
    private var splashDismissed = false

    companion object {
        private const val AUTH_STORAGE_KEY = "sb-riwjijzjqfdsfocnzria-auth-token"
        private const val PLAY_SUBS_URL =
            "https://play.google.com/store/account/subscriptions?package=com.wymas.playbook"
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        setStatusBarLight(true)

        shareQueue = ShareQueueStore(this)
        billingManager = PlayBillingManager(
            context = this,
            onEntitlementChanged = { isPro, prices, tokensJson ->
                mainHandler.post { injectEntitlement(isPro, prices, tokensJson) }
            },
            onPurchaseResult = { success, plan ->
                mainHandler.post { postPurchaseResult(success, plan) }
            }
        )

        rootLayout = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#0B2414"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#0B2414"))
            overScrollMode = View.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }

        configureWebView(webView)
        rootLayout.addView(webView)

        splashOverlay = buildSplashOverlay()
        rootLayout.addView(splashOverlay)

        setContentView(rootLayout)

        ViewCompat.setOnApplyWindowInsetsListener(rootLayout) { _, insets ->
            val sys = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val topPx = sys.top
            val bottomPx = maxOf(sys.bottom, ime.bottom)
            webView.setPadding(0, 0, 0, 0)
            if (pageLoaded) {
                injectSafeAreaCss(topPx, bottomPx)
            }
            insets
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    moveTaskToBack(true)
                }
            }
        })

        handleIncomingIntent(intent)
        billingManager.start()

        webView.loadUrl(BuildConfig.APP_URL)

        mainHandler.postDelayed({ dismissSplash() }, 2500L)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        billingManager.onResume()
        if (pageLoaded) {
            flushPendingShares()
        }
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        billingManager.destroy()
        webView.destroy()
        super.onDestroy()
    }

    private fun buildSplashOverlay(): FrameLayout {
        val overlay = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#0B2414"))
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }
        val density = resources.displayMetrics.density
        val iconSize = (96 * density).toInt()
        val icon = ImageView(this).apply {
            setImageResource(R.mipmap.ic_launcher)
            layoutParams = FrameLayout.LayoutParams(iconSize, iconSize, Gravity.CENTER)
        }
        overlay.addView(icon)
        return overlay
    }

    private fun dismissSplash() {
        if (splashDismissed) return
        splashDismissed = true
        splashOverlay.animate()
            .alpha(0f)
            .setDuration(220L)
            .withEndAction { splashOverlay.visibility = View.GONE }
            .start()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView(wv: WebView) {
        val s = wv.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.databaseEnabled = true
        s.mediaPlaybackRequiresUserGesture = false
        s.loadWithOverviewMode = true
        s.useWideViewPort = true
        s.setSupportZoom(false)
        s.builtInZoomControls = false
        s.displayZoomControls = false
        s.allowFileAccess = false
        s.cacheMode = WebSettings.LOAD_DEFAULT
        s.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        s.userAgentString = s.userAgentString.replace("; wv", "")

        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(wv, true)
        }

        wv.addJavascriptInterface(
            PlaySaveBridge { type, payload ->
                mainHandler.post { handleBridgeMessage(type, payload) }
            },
            "PlaySaveAndroid"
        )

        wv.webChromeClient = object : WebChromeClient() {}

        wv.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                super.onPageStarted(view, url, favicon)
                injectBootstrapShim()
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                pageLoaded = true
                injectBootstrapShim()
                ViewCompat.requestApplyInsets(rootLayout)
                flushPendingDeepLink()
                flushPendingShares()
                billingManager.onResume()
                mainHandler.postDelayed({ dismissSplash() }, 400L)
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url ?: return false
                val scheme = uri.scheme?.lowercase() ?: return false
                if (scheme == "playsave" || scheme == "playbook") {
                    forwardDeepLink(uri.toString())
                    return true
                }
                if (scheme == "http" || scheme == "https") {
                    val host = uri.host?.lowercase() ?: ""
                    val isAppHost = host == "playbook-pink.vercel.app" ||
                        (host.endsWith(".vercel.app") && host.startsWith("playbook-"))
                    if (isAppHost) return false
                    if (request.isForMainFrame) {
                        openInCustomTab(uri.toString())
                        return true
                    }
                }
                return false
            }
        }
    }

    private fun injectBootstrapShim() {
        val (sessionJson, hasSignedIn) = shareQueue.getPersistedSession()
        val sessionScript = buildString {
            if (!sessionJson.isNullOrEmpty()) {
                val quoted = JSONObject.quote(sessionJson)
                append("try { if (!localStorage.getItem('$AUTH_STORAGE_KEY')) localStorage.setItem('$AUTH_STORAGE_KEY', $quoted); } catch(e) {}\n")
            }
            if (hasSignedIn) {
                append("try { localStorage.setItem('playbook.hasSignedIn', '1'); } catch(e) {}\n")
            }
        }

        val pendingDeepLinkJs = pendingDeepLink?.let {
            "window.__pbPendingDeepLink = ${JSONObject.quote(it)};"
        } ?: ""

        val pendingSharesJson = shareQueue.getPendingJson()

        val js = """
            (function() {
              $sessionScript
              window.__pbShell = {
                version: "${BuildConfig.VERSION_NAME}",
                build: "${BuildConfig.VERSION_CODE}",
                env: "production",
                platform: "android",
                caps: ["haptics2", "pageLock", "splashHandoff"]
              };
              if (!window.webkit) window.webkit = {};
              if (!window.webkit.messageHandlers) window.webkit.messageHandlers = {};
              window.webkit.messageHandlers.playbook = {
                postMessage: function(msg) {
                  try {
                    if (window.PlaySaveAndroid && typeof window.PlaySaveAndroid.postMessage === "function") {
                      window.PlaySaveAndroid.postMessage(JSON.stringify(msg || {}));
                    }
                  } catch (e) {}
                }
              };
              $pendingDeepLinkJs
              window.__pbPendingCategorized = $pendingSharesJson;
            })();
        """.trimIndent()
        webView.evaluateJavascript(js, null)
    }

    private fun injectSafeAreaCss(topPx: Int, bottomPx: Int) {
        val d = resources.displayMetrics.density
        val topDp = (topPx / d).toInt()
        val bottomDp = (bottomPx / d).toInt()
        val js = """
            (function() {
              document.documentElement.style.setProperty('--pb-safe-top', '${topDp}px');
              document.documentElement.style.setProperty('--pb-safe-bottom', '${bottomDp}px');
            })();
        """.trimIndent()
        webView.evaluateJavascript(js, null)
    }

    private fun handleBridgeMessage(type: String, payload: JSONObject) {
        when (type) {
            "purchase" -> {
                val plan = payload.optString("plan", "")
                billingManager.purchase(this, plan)
            }
            "restore" -> {
                billingManager.restore()
            }
            "manageSubscriptions" -> {
                openInCustomTab(PLAY_SUBS_URL)
            }
            "requestPendingShares" -> {
                flushPendingShares()
            }
            "categorizedIngested" -> {
                val arr = payload.optJSONArray("urls")
                val urls = mutableSetOf<String>()
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val u = arr.optString(i)
                        if (u.isNotEmpty()) urls.add(u)
                    }
                }
                shareQueue.markIngested(urls)
            }
            "persistSession" -> {
                val session = if (payload.isNull("session")) null else payload.optString("session", null)
                val hasSignedIn = payload.optBoolean("hasSignedIn", false)
                shareQueue.persistSession(session, hasSignedIn)
            }
            "syncAuthToken" -> {
                val token = if (payload.isNull("token")) null else payload.optString("token", null)
                shareQueue.setAuthToken(token)
            }
            "accountCleared" -> {
                val reason = payload.optString("reason", "signOut")
                shareQueue.clearAccount(reason)
            }
            "openURL" -> {
                val url = payload.optString("url", "")
                if (url.isNotEmpty()) openInCustomTab(url)
            }
            "openSettings" -> {
                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", packageName, null)
                }
                startActivity(intent)
            }
            "haptic" -> {
                performHaptic(payload.optString("style", "light"))
            }
            "share" -> {
                val url = payload.optString("url", "")
                val title = payload.optString("title", "")
                if (url.isNotEmpty()) {
                    val text = if (title.isNotBlank()) "$title\n$url" else url
                    val send = Intent(Intent.ACTION_SEND).apply {
                        this.type = "text/plain"
                        putExtra(Intent.EXTRA_TEXT, text)
                        if (title.isNotBlank()) putExtra(Intent.EXTRA_SUBJECT, title)
                    }
                    startActivity(Intent.createChooser(send, "Share play"))
                    webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('pb-share-result', { detail: { completed: true } }));",
                        null
                    )
                }
            }
            "statusBar" -> {
                val style = payload.optString("style", "light")
                setStatusBarLight(style == "light")
            }
            "theme" -> {
                val bg = payload.optString("background", "")
                val isDark = payload.optBoolean("dark", true)
                if (bg.isNotEmpty()) {
                    try {
                        val color = Color.parseColor(bg)
                        rootLayout.setBackgroundColor(color)
                        webView.setBackgroundColor(color)
                    } catch (_: Exception) {
                    }
                }
                setStatusBarLight(isDark)
            }
            "webReady" -> {
                dismissSplash()
            }
            "signInWithApple" -> {
                val err = JSONObject().put("error", "AuthorizationError error 1000").toString()
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('pb-apple-session', { detail: $err }));",
                    null
                )
            }
            "pushStatus" -> {
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('pb-push-status', { detail: { status: 'notDetermined' } }));",
                    null
                )
            }
            "requestPush" -> {
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('pb-push-status', { detail: { status: 'denied' } }));",
                    null
                )
            }
            "freeLimit", "coachName", "inputFocus", "inputBlur",
            "shareSetup", "metaEvent", "requestReview", "appleRevokeAuth" -> {
                // No-op on Android v1.0.0
            }
        }
    }

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent == null) return
        when (intent.action) {
            Intent.ACTION_SEND -> {
                if (intent.type == "text/plain") {
                    val shared = intent.getStringExtra(Intent.EXTRA_TEXT)
                    val url = shareQueue.extractUrl(shared)
                    if (!url.isNullOrBlank()) {
                        shareQueue.enqueueUrl(url)
                        if (pageLoaded) flushPendingShares()
                    }
                }
            }
            Intent.ACTION_VIEW -> {
                val uri = intent.dataString
                if (!uri.isNullOrBlank()) {
                    forwardDeepLink(uri)
                }
            }
        }
    }

    private fun forwardDeepLink(href: String) {
        pendingDeepLink = href
        if (pageLoaded) flushPendingDeepLink()
    }

    private fun flushPendingDeepLink() {
        val href = pendingDeepLink ?: return
        val quoted = JSONObject.quote(href)
        val js = """
            window.__pbPendingDeepLink = $quoted;
            window.dispatchEvent(new CustomEvent('pb-deep-link', { detail: { href: $quoted } }));
        """.trimIndent()
        webView.evaluateJavascript(js, null)
        pendingDeepLink = null
    }

    private fun flushPendingShares() {
        val itemsJson = shareQueue.getPendingJson()
        val js = """
            window.__pbPendingCategorized = $itemsJson;
            window.dispatchEvent(new CustomEvent('pb-add-categorized', { detail: { items: $itemsJson } }));
        """.trimIndent()
        webView.evaluateJavascript(js, null)
    }

    private fun injectEntitlement(
        isPro: Boolean,
        prices: Map<String, String>,
        purchaseTokensJson: String
    ) {
        val flag = if (isPro) "true" else "false"
        val proBit = if (isPro) "1" else "0"
        val pricesObj = JSONObject()
        for ((k, v) in prices) pricesObj.put(k, v)
        val js = """
            window.__pbPlayPurchaseTokens = $purchaseTokensJson;
            window.__pbPro = $flag;
            try { localStorage.setItem('playbook.isPro', '$proBit'); } catch (e) {}
            window.dispatchEvent(new CustomEvent('pb-entitlement', { detail: { isPro: $flag } }));
            window.__pbPrices = $pricesObj;
            window.dispatchEvent(new CustomEvent('pb-products', { detail: { prices: window.__pbPrices } }));
        """.trimIndent()
        webView.evaluateJavascript(js, null)
    }

    private fun postPurchaseResult(success: Boolean, plan: String) {
        val flag = if (success) "true" else "false"
        val quotedPlan = JSONObject.quote(plan)
        val js = "window.dispatchEvent(new CustomEvent('pb-purchase-result', { detail: { success: $flag, plan: $quotedPlan } }));"
        webView.evaluateJavascript(js, null)
    }

    private fun setStatusBarLight(lightTextOnDarkBg: Boolean) {
        val ctrl = WindowInsetsControllerCompat(window, window.decorView)
        ctrl.isAppearanceLightStatusBars = !lightTextOnDarkBg
        ctrl.isAppearanceLightNavigationBars = !lightTextOnDarkBg
    }

    private fun openInCustomTab(url: String) {
        try {
            val customTabs = CustomTabsIntent.Builder()
                .setShowTitle(true)
                .build()
            customTabs.launchUrl(this, Uri.parse(url))
        } catch (_: Exception) {
            try {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            } catch (_: Exception) {
            }
        }
    }

    private fun performHaptic(style: String) {
        if (style == "prepare") return
        val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (getSystemService(VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            getSystemService(VIBRATOR_SERVICE) as? Vibrator
        }
        if (vibrator != null && vibrator.hasVibrator()) {
            val effect = when (style) {
                "selection", "soft", "light" -> VibrationEffect.createOneShot(12, 60)
                "medium", "rigid" -> VibrationEffect.createOneShot(20, 120)
                "heavy" -> VibrationEffect.createOneShot(32, 200)
                "success" -> VibrationEffect.createWaveform(longArrayOf(0, 15, 45, 25), intArrayOf(0, 90, 0, 160), -1)
                "warning", "error" -> VibrationEffect.createWaveform(longArrayOf(0, 25, 40, 25), intArrayOf(0, 160, 0, 180), -1)
                else -> VibrationEffect.createOneShot(14, 80)
            }
            vibrator.vibrate(effect)
        } else {
            webView.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
        }
    }
}
