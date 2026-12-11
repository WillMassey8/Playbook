import SwiftUI
import WebKit
import StoreKit
import AuthenticationServices
import CryptoKit

struct ContentView: View {
    /// Production web app. Debug builds can point at a local dev server for QA
    /// with the PB_WEB_URL launch environment variable (ignored in Release).
    static var webAppURL: URL {
        #if DEBUG
        if let s = ProcessInfo.processInfo.environment["PB_WEB_URL"], let u = URL(string: s) { return u }
        #endif
        return URL(string: "https://playbook-pink.vercel.app")!
    }

    @StateObject private var store = StoreManager()
    @StateObject private var shareInbox = ShareInbox.shared
    @StateObject private var shell = PlaySaveShellState.shared
    @State private var webReady = false
    @State private var showSplash = true
    @State private var handoffStarted = false

    var body: some View {
        ZStack {
            // Page colour behind the web view, so nothing white ever shows
            // (first paint, rotation, keyboard, sheets).
            shell.pageColor.ignoresSafeArea()
            WebView(url: Self.webAppURL,
                    store: store, shareInbox: shareInbox,
                    // didFinish only means "page loaded"; the web posts {type:"webReady"} once its
                    // first screen has painted. The timer is the fallback for a page that never does.
                    onFirstLoad: {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { webReady = true }
                    },
                    onWebReady: { webReady = true })
                // Full-bleed. The web app handles safe areas itself via CSS
                // env(safe-area-inset-*) (its <meta> uses viewport-fit=cover), so we
                // let it draw edge to edge rather than letterboxing it natively.
                // The keyboard region is NOT ignored (build 19): the web view shrinks above the keyboard, so a pinned
                // Continue button rides on top of it and WebKit never has to scroll/zoom the page to reveal a field.
                .ignoresSafeArea(.container)
            if shell.loadFailed {
                PlaySaveOfflineView { shell.retry() }
                    .transition(.opacity)
                    .zIndex(0.5)
            }
            if showSplash {
                PlaySaveLaunchSplash(isContentReady: webReady, onHandoff: {
                    // The iris starts opening: flip the status bar for the chalk page and let the web
                    // fade its welcome content in (hidden until now, see preview/src/lib/splash.ts).
                    handoffStarted = true
                    PlaySaveShellState.shared.webView?.evaluateJavaScript(
                        "window.__pbSplashRelease && window.__pbSplashRelease();", completionHandler: nil)
                }) { showSplash = false }
                    .transition(.opacity)
                    .zIndex(1)
            }
        }
        .animation(.easeInOut(duration: 0.2), value: shell.loadFailed)
        // Offline / failed first load: never hold the splash for a page that is not coming.
        .onChange(of: shell.loadFailed) { failed in if failed { webReady = true } }
        // Status-bar text follows the screen the web app is showing
        // (white over the black feed / clip player, dark over the chalk page).
        .preferredColorScheme((showSplash && !handoffStarted) || shell.lightStatusBar ? .dark : .light)
    }
}

struct WebView: UIViewRepresentable {
    let url: URL
    let store: StoreManager
    let shareInbox: ShareInbox
    var onFirstLoad: () -> Void = {}
    var onWebReady: () -> Void = {}

    func makeCoordinator() -> Coordinator { Coordinator(store: store, onFirstLoad: onFirstLoad, onWebReady: onWebReady) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = false
        config.dataDetectorTypes = []              // no blue phone/date/address links
        config.mediaTypesRequiringUserActionForPlayback = []
        // Persistent store so the user's login/session and saved state survive
        // across app launches.
        config.websiteDataStore = .default()

        // Bridge: the web paywall posts purchase/restore requests to "playbook".
        let contentController = WKUserContentController()
        contentController.add(context.coordinator, name: "playbook")
        contentController.add(context.coordinator, name: "pbdiag")
        contentController.addUserScript(PlaySaveShellInfo.userScript)
        contentController.addUserScript(EmbedAutoplay.userScript)
        contentController.addUserScript(PlaySaveSessionKeychain.startupUserScript())
        config.userContentController = contentController

        let webView = WKWebView(frame: .zero, configuration: config)
        // Native-feel: no long-press link previews, no swipe "back" into web
        // history (the web app does its own edge swipe-back), chalk-green
        // behind the page instead of white, no scroll indicators on the page.
        webView.allowsLinkPreview = false
        webView.allowsBackForwardNavigationGestures = false
        webView.isOpaque = false
        webView.backgroundColor = PlaySaveTheme.fogUI
        webView.scrollView.backgroundColor = PlaySaveTheme.fogUI
        webView.scrollView.showsVerticalScrollIndicator = false
        webView.scrollView.showsHorizontalScrollIndicator = false
        webView.scrollView.pinchGestureRecognizer?.isEnabled = false
        webView.playsaveHideInputAccessoryBar()
        // Prevent the rubber-band/overscroll effect that exposes the background
        // when the page is grabbed and pulled while scrolling.
        webView.scrollView.bounces = false
        webView.scrollView.alwaysBounceVertical = false
        // We manage safe-area insets at the SwiftUI level, so stop the scroll
        // view from adding its own inset adjustments on top of that.
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        context.coordinator.webView = webView
        PlaySaveAutoplayKick.shared.attach(webView)
        PlaySaveTextSize.shared.attach(webView)
        PlaySaveShellState.shared.webView = webView
        context.coordinator.observeKeyboard()
        PlaySaveDeepLinkBus.shared.attach(context.coordinator)
        PushManager.shared.webView = webView
        ShareSetupCenter.shared.webView = webView

        webView.load(URLRequest(url: url))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        // Push the latest entitlement whenever SwiftUI re-renders (e.g. isPro changed).
        context.coordinator.injectEntitlement(isPro: store.isPro)
        // Push clips that were categorized in the Share Extension.
        context.coordinator.injectCategorized(shareInbox.pending)
    }

    @MainActor
    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate,
                             ASAuthorizationControllerDelegate,
                             ASAuthorizationControllerPresentationContextProviding {
        let store: StoreManager
        let onFirstLoad: () -> Void
        let onWebReady: () -> Void
        weak var webView: WKWebView?
        private var currentCategorizedJSON = "[]"
        private var injectedCategorizedJSON = ""
        private var currentNonce: String?
        private var didSignalFirstLoad = false
        private var pendingDeepLink: URL?

        init(store: StoreManager, onFirstLoad: @escaping () -> Void, onWebReady: @escaping () -> Void) {
            self.store = store
            self.onFirstLoad = onFirstLoad
            self.onWebReady = onWebReady
        }

        // Re-inject entitlement + categorized clips once the page has (re)loaded.
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            PlaySaveShellState.shared.loadFailed = false
            webView.scrollView.pinchGestureRecognizer?.isEnabled = false
            injectEntitlement(isPro: store.isPro)
            injectedCategorizedJSON = ""      // page reset — force re-injection
            flushCategorized()
            signalFirstLoad()
            ShareSetupCenter.shared.injectState()
            if let pending = pendingDeepLink {
                pendingDeepLink = nil
                injectDeepLink(pending)
            }
        }

        // Release the splash if the first load fails (offline etc.) and show
        // the native offline screen instead of a blank page.
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                     withError error: Error) {
            if Self.isRealLoadFailure(error) { PlaySaveShellState.shared.loadFailed = true }
            signalFirstLoad()
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if Self.isRealLoadFailure(error), webView.url == nil { PlaySaveShellState.shared.loadFailed = true }
        }

        private static func isRealLoadFailure(_ error: Error) -> Bool {
            let ns = error as NSError
            if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return false }
            if ns.domain == "WebKitErrorDomain" && (ns.code == 102 || ns.code == 204) { return false } // policy change / plugin
            return true
        }

        // WebKit's content process can be killed in the background; reload
        // instead of leaving a blank white page.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            webView.reload()
        }

        // MARK: keyboard — never leave the page shifted up after the keyboard closes, and never shift it while a
        // field that stays visible above the keyboard is focused (the web posts inputFocus with the field's bottom edge).
        private var keyboardObserver: NSObjectProtocol?
        private var keyboardShowObserver: NSObjectProtocol?
        private var offsetObserver: NSKeyValueObservation?
        private var keyboardHeight: CGFloat = 0
        private var lockPage = false
        func observeKeyboard() {
            guard keyboardObserver == nil else { return }
            keyboardObserver = NotificationCenter.default.addObserver(
                forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    guard let sv = self?.webView?.scrollView else { return }
                    self?.keyboardHeight = 0
                    if sv.contentOffset != .zero { sv.setContentOffset(.zero, animated: true) }
                }
            }
            keyboardShowObserver = NotificationCenter.default.addObserver(
                forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { [weak self] n in
                if let f = (n.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue { self?.keyboardHeight = f.height }
            }
            offsetObserver = webView?.scrollView.observe(\.contentOffset, options: [.new]) { [weak self] sv, _ in
                guard let self, self.lockPage, sv.contentOffset != .zero else { return }
                sv.setContentOffset(.zero, animated: false)
            }
        }
        /// bottom = focused field's bottom edge in CSS px (== points); nil = blurred.
        func setInputFocus(bottom: Double?) {
            guard let wv = webView, let bottom else { lockPage = false; return }
            let full = wv.window?.bounds.height ?? wv.bounds.height
            let kb = keyboardHeight > 0 ? keyboardHeight : full * 0.42
            lockPage = CGFloat(bottom) <= full - kb - 12
            if lockPage, wv.scrollView.contentOffset != .zero { wv.scrollView.setContentOffset(.zero, animated: false) }
        }

        private func signalFirstLoad() {
            guard !didSignalFirstLoad else { return }
            didSignalFirstLoad = true
            onFirstLoad()
        }

        func forwardDeepLink(_ url: URL) {
            let scheme = url.scheme?.lowercased() ?? ""
            guard scheme == "playsave" || scheme == "playbook" else { return }
            if webView?.url != nil {
                injectDeepLink(url)
            } else {
                pendingDeepLink = url
            }
        }

        func injectDeepLink(_ url: URL) {
            guard let webView else {
                pendingDeepLink = url
                return
            }
            let href = url.absoluteString
                .replacingOccurrences(of: "\\", with: "\\\\")
                .replacingOccurrences(of: "\"", with: "\\\"")
            let js = """
            window.__pbPendingDeepLink = "\(href)";
            window.dispatchEvent(new CustomEvent('pb-deep-link', { detail: { href: "\(href)" } }));
            """
            webView.evaluateJavaScript(js, completionHandler: nil)
        }

        /// Push clips that were categorized in the Share Extension to the web app.
        func injectCategorized(_ items: [[String: String]]) {
            currentCategorizedJSON = Self.jsonString(items)
            flushCategorized()
        }

        private func flushCategorized() {
            guard let webView, !webView.isLoading else { return }
            guard currentCategorizedJSON != injectedCategorizedJSON else { return }
            injectedCategorizedJSON = currentCategorizedJSON
            // Set a global (read on web mount, race-proof) AND fire an event
            // (for live updates while the app is open).
            let js = """
            window.__pbPendingCategorized = \(currentCategorizedJSON);
            window.dispatchEvent(new CustomEvent('pb-add-categorized', { detail: { items: \(currentCategorizedJSON) } }));
            """
            webView.evaluateJavaScript(js, completionHandler: nil)
        }

        private static func jsonString(_ items: [[String: String]]) -> String {
            guard let data = try? JSONSerialization.data(withJSONObject: items),
                  let json = String(data: data, encoding: .utf8) else { return "[]" }
            return json
        }

        /// Sets window.__pbPro / localStorage and fires a `pb-entitlement` event
        /// so the web app can unlock unlimited saves.
        func injectEntitlement(isPro: Bool) {
            let flag = isPro ? "true" : "false"
            let pricesJSON = (try? JSONSerialization.data(withJSONObject: store.displayPrices))
                .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
            // Apple-signed transactions for server-side verification (verify-subscription).
            // Left unset until StoreKit has answered, so the web app never sends a premature [].
            let jwsJS = store.entitlementJWS
                .flatMap { try? JSONSerialization.data(withJSONObject: $0) }
                .flatMap { String(data: $0, encoding: .utf8) }
                .map { "window.__pbStoreKitJWS = \($0);" } ?? ""
            let js = """
            \(jwsJS)
            window.__pbPro = \(flag);
            try { localStorage.setItem('playbook.isPro', '\(isPro ? "1" : "0")'); } catch (e) {}
            window.dispatchEvent(new CustomEvent('pb-entitlement', { detail: { isPro: \(flag) } }));
            window.__pbPrices = \(pricesJSON);
            window.dispatchEvent(new CustomEvent('pb-products', { detail: { prices: window.__pbPrices } }));
            """
            webView?.evaluateJavaScript(js, completionHandler: nil)
        }

        private func postPurchaseResult(success: Bool, plan: String) {
            let js = "window.dispatchEvent(new CustomEvent('pb-purchase-result', { detail: { success: \(success ? "true" : "false"), plan: '\(plan)' } }));"
            webView?.evaluateJavaScript(js, completionHandler: nil)
        }

        // Messages from the web: { type: "purchase", plan } and { type: "restore" }.
        func userContentController(_ userContentController: WKUserContentController,
                                   didReceive message: WKScriptMessage) {
            if message.name == "pbdiag" {
                PlaySaveAutoplayKick.shared.note(message.frameInfo)
                #if DEBUG
                let line = "\(Date().timeIntervalSince1970) frameMain=\(message.frameInfo.isMainFrame) \(message.body)\n"
                NSLog("PBDIAG %@", line)
                if let path = ProcessInfo.processInfo.environment["PB_DIAG_LOG"],
                   let h = FileHandle(forWritingAtPath: path) ?? { FileManager.default.createFile(atPath: path, contents: nil); return FileHandle(forWritingAtPath: path) }() {
                    h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); h.closeFile()
                }
                #endif
                return
            }
            guard let body = message.body as? [String: Any],
                  let type = body["type"] as? String else { return }
            switch type {
            case "purchase":
                let plan = body["plan"] as? String ?? ""
                Task {
                    let ok = await store.purchase(plan: plan)
                    injectEntitlement(isPro: store.isPro)
                    postPurchaseResult(success: ok, plan: plan)
                }
            case "restore":
                Task {
                    await store.restore()
                    injectEntitlement(isPro: store.isPro)
                    postPurchaseResult(success: store.isPro, plan: "restore")
                }
            case "categorizedIngested":
                // Web confirmed it added these clips — drop them from the App Group.
                if let urls = body["urls"] as? [String] {
                    ShareInbox.shared.markIngested(urls)
                }
            case "requestPendingShares":
                // Web is asking for any queued shares (e.g. after login) — flush them.
                ShareInbox.shared.refresh()
                injectedCategorizedJSON = ""   // force re-injection
                injectCategorized(ShareInbox.shared.pending)
            case "signInWithApple":
                startSignInWithApple()
            case "manageSubscriptions":
                Task { @MainActor in
                    if let scene = webView?.window?.windowScene {
                        do { try await AppStore.showManageSubscriptions(in: scene) }
                        catch { await UIApplication.shared.open(URL(string: "https://apps.apple.com/account/subscriptions")!) }
                    }
                    await store.refreshEntitlements()
                    injectEntitlement(isPro: store.isPro)
                }
            case "pushStatus":
                PushManager.shared.reportStatus()
            case "requestPush":
                PushManager.shared.requestPermission()
            case "openSettings":
                PushManager.shared.openSettings()
            case "openURL":
                // Terms / Privacy / Support / "View on X" links from the web app:
                // native app (X, Instagram, TikTok…) or an in-app Safari sheet.
                if let s = body["url"] as? String, let url = URL(string: s),
                   ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                    PlaySavePresenter.open(url, from: webView)
                }
            case "haptic":
                PlaySaveHaptics.play(body["style"] as? String ?? "selection")
            case "inputFocus":
                setInputFocus(bottom: body["bottom"] as? Double)
            case "inputBlur":
                setInputFocus(bottom: nil)
            case "share":
                if let s = body["url"] as? String, let url = URL(string: s) {
                    PlaySavePresenter.share(url: url, title: body["title"] as? String, from: webView) { done in
                        Task { @MainActor [weak self] in
                        self?.webView?.evaluateJavaScript(
                            "window.dispatchEvent(new CustomEvent('pb-share-result', { detail: { completed: \(done ? "true" : "false") } }));",
                            completionHandler: nil)
                        }
                    }
                }
            case "statusBar":
                PlaySaveShellState.shared.lightStatusBar = (body["style"] as? String) == "light"
            case "theme":
                if let hex = body["background"] as? String, let c = PlaySaveTheme.uiColor(hex: hex) {
                    webView?.backgroundColor = c
                    webView?.scrollView.backgroundColor = c
                    PlaySaveShellState.shared.pageColor = Color(uiColor: c)
                }
            case "freeLimit":
                // Free limit (5 saves or shares) for the Share Extension, which
                // can't reach the web app: it reads this from the App Group.
                let state: [String: Any] = [
                    "blocked": body["blocked"] as? Bool ?? false,
                    "used": body["used"] as? Int ?? 0,
                    "limit": body["limit"] as? Int ?? 5,
                ]
                if let dir = FileManager.default.containerURL(
                        forSecurityApplicationGroupIdentifier: ShareInbox.appGroupID),
                   let data = try? JSONSerialization.data(withJSONObject: state) {
                    try? data.write(to: dir.appendingPathComponent("freeLimit.json"), options: .atomic)
                }
            case "shareSetup":
                // PLA-29 Share Setup checklist: { action: "open" | "pinned" | "state", firstName? }
                let center = ShareSetupCenter.shared
                center.setCoachName(body["firstName"] as? String)
                switch body["action"] as? String {
                case "open": center.present(source: "checklist")
                case "pinned": center.markPinned()
                default: center.injectState()
                }
            case "webReady":
                // The web's first real screen (welcome or app) has painted: the splash may hand off.
                onWebReady()
            case "coachName":
                ShareSetupCenter.shared.setCoachName(body["name"] as? String, allowClear: true)
            case "accountCleared":
                // Sign Out / Delete Account finished (PLA-30): drop the old coach's queued shares,
                // previews, saved-link history and free-limit state.
                PlaySaveAccountReset.run()
                injectedCategorizedJSON = ""
                currentCategorizedJSON = "[]"
            case "persistSession":
                let session = body["session"] as? String
                let hasSignedIn = body["hasSignedIn"] as? Bool ?? false
                PlaySaveSessionKeychain.save(session: session, hasSignedIn: hasSignedIn)
            default:
                break
            }
        }

        // target="_blank" links / window.open → open in Safari instead of doing nothing.
        func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
            guard frame.isMainFrame, let vc = webView.window?.rootViewController else { completionHandler(); return }
            let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
            (PlaySavePresenter.top(from: webView) ?? vc).present(a, animated: true)
        }

        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
            guard frame.isMainFrame, let top = PlaySavePresenter.top(from: webView) else { completionHandler(false); return }
            let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
            a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
            top.present(a, animated: true)
        }

        func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                     defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping (String?) -> Void) {
            guard frame.isMainFrame, let top = PlaySavePresenter.top(from: webView) else { completionHandler(nil); return }
            let a = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
            a.addTextField { $0.text = defaultText }
            a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
            a.addAction(UIAlertAction(title: "OK", style: .default) { [weak a] _ in completionHandler(a?.textFields?.first?.text) })
            top.present(a, animated: true)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction,
                     windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = navigationAction.request.url,
               ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                PlaySavePresenter.open(url, from: webView)
            }
            return nil
        }

        // Keep the app on its own host; top-level navigations elsewhere open in Safari.
        // Sub-frames (TikTok / Instagram / Facebook embeds) are always allowed.
        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = navigationAction.request.url,
                  navigationAction.targetFrame?.isMainFrame == true,
                  let host = url.host?.lowercased(),
                  ["http", "https"].contains(url.scheme?.lowercased() ?? "") else {
                decisionHandler(.allow); return
            }
            let appHost = webView.url?.host?.lowercased() ?? "playbook-pink.vercel.app"
            if host == appHost || host == "playbook-pink.vercel.app"
                || host.hasSuffix(".supabase.co") || host == "appleid.apple.com" {
                decisionHandler(.allow)
            } else {
                PlaySavePresenter.open(url, from: webView)
                decisionHandler(.cancel)
            }
        }

        // MARK: - Sign in with Apple (native) → web via `pb-apple-session`

        func startSignInWithApple() {
            let nonce = Self.randomNonceString()
            currentNonce = nonce
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.fullName, .email]
            request.nonce = Self.sha256(nonce)
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            controller.performRequests()
        }

        func authorizationController(controller: ASAuthorizationController,
                                     didCompleteWithAuthorization authorization: ASAuthorization) {
            guard let cred = authorization.credential as? ASAuthorizationAppleIDCredential,
                  let tokenData = cred.identityToken,
                  let idToken = String(data: tokenData, encoding: .utf8),
                  let nonce = currentNonce else {
                postAppleSession(["success": false, "error": "Missing identity token"])
                return
            }
            let fullName = [cred.fullName?.givenName, cred.fullName?.familyName]
                .compactMap { $0 }.joined(separator: " ")
            // Web completes the login with supabase.auth.signInWithIdToken(apple, token, nonce).
            postAppleSession([
                "success": true,
                "idToken": idToken,
                "nonce": nonce,
                "email": cred.email ?? "",
                "fullName": fullName,
            ])
        }

        func authorizationController(controller: ASAuthorizationController,
                                     didCompleteWithError error: Error) {
            postAppleSession(["success": false, "error": error.localizedDescription])
        }

        func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
            webView?.window ?? ASPresentationAnchor()
        }

        private func postAppleSession(_ detail: [String: Any]) {
            let json = (try? JSONSerialization.data(withJSONObject: detail))
                .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
            webView?.evaluateJavaScript(
                "window.dispatchEvent(new CustomEvent('pb-apple-session', { detail: \(json) }));",
                completionHandler: nil)
        }

        private static func randomNonceString(length: Int = 32) -> String {
            let charset: [Character] =
                Array("0123456789ABCDEFGHIJKLMNOPQRSTUVXYZabcdefghijklmnopqrstuvwxyz-._")
            var result = ""
            var remaining = length
            while remaining > 0 {
                var randoms = [UInt8](repeating: 0, count: 16)
                _ = SecRandomCopyBytes(kSecRandomDefault, randoms.count, &randoms)
                for random in randoms where remaining > 0 {
                    if Int(random) < charset.count {
                        result.append(charset[Int(random)])
                        remaining -= 1
                    }
                }
            }
            return result
        }

        private static func sha256(_ input: String) -> String {
            SHA256.hash(data: Data(input.utf8)).map { String(format: "%02x", $0) }.joined()
        }
    }
}

#Preview {
    ContentView()
}
