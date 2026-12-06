# Adding the X's-and-O's → PlaySave wordmark splash (v2) to the shipping PlaySave app

**What ships:** the WebView shell at `~/Desktop/Playbook/Playbook.xcodeproj` on Will's Mac
(bundle `com.wymas.Playbook`, 1.0 build 9, share extension `com.wymas.Playbook.PlaySave`).
Its `ContentView` is a full-bleed `WKWebView` on `https://playbook-pink.vercel.app`.
That project is **not in git**. The `ios/Playbook` SwiftUI app in this repo
(bundle `com.playbook.app`) is not what's on the App Store.

The `Playbook/` folder in that project is a *synchronized folder* (Xcode 16 / objectVersion 77),
so copying a Swift file into it adds it to the target automatically. No project edits are needed.

## Steps (about 5 minutes, on the Mac)

1. Copy `ios/ShippedShell/PlaySaveLaunchSplash.swift` into `~/Desktop/Playbook/Playbook/`.
2. In `~/Desktop/Playbook/Playbook/ContentView.swift`, make these three edits.

### a) State plus overlay in `ContentView`

```swift
struct ContentView: View {
    // ...existing webAppURL, store, shareInbox...
    @State private var webReady = false      // NEW
    @State private var showSplash = true     // NEW

    var body: some View {
        ZStack {                                                            // NEW
            WebView(url: Self.webAppURL,
                    store: store, shareInbox: shareInbox,
                    onFirstLoad: { webReady = true })                       // NEW arg
                .ignoresSafeArea()
            if showSplash {                                                 // NEW
                PlaySaveLaunchSplash(isContentReady: webReady) { showSplash = false }
                    .transition(.opacity)
                    .zIndex(1)
            }
        }
    }
}
```

### b) Pass the callback through `WebView`

```swift
struct WebView: UIViewRepresentable {
    let url: URL
    let store: StoreManager
    let shareInbox: ShareInbox
    var onFirstLoad: () -> Void = {}                                         // NEW

    func makeCoordinator() -> Coordinator { Coordinator(store: store, onFirstLoad: onFirstLoad) } // CHANGED
```

### c) Fire it once from the `Coordinator`

```swift
        let store: StoreManager
        let onFirstLoad: () -> Void                                          // NEW
        private var didSignalFirstLoad = false                               // NEW

        init(store: StoreManager, onFirstLoad: @escaping () -> Void) {       // CHANGED
            self.store = store
            self.onFirstLoad = onFirstLoad
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            injectEntitlement(isPro: store.isPro)
            injectedCategorizedJSON = ""
            flushCategorized()
            signalFirstLoad()                                                // NEW
        }

        // NEW: also release the splash if the first load fails (offline etc.)
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                     withError error: Error) { signalFirstLoad() }

        private func signalFirstLoad() {                                     // NEW
            guard !didSignalFirstLoad else { return }
            didSignalFirstLoad = true
            onFirstLoad()
        }
```

3. **Launch-screen colour (needed, prevents a black/white flash).** In Assets, add a Color Set
   named `LaunchBackground`, sRGB `#1A7338` (Any + Dark both). Then target › Info › add
   `Launch Screen` (UILaunchScreen) › `Background color` (UIColorName) = `LaunchBackground`.
   The splash's first frame is exactly that colour, so system launch screen → splash is seamless.
4. Build and run. On cold launch: field green, two X's over two O's draw in, the huddle
   breaks and morphs into the PlaySave wordmark, an orange route draws under "Save", then the
   overlay fades onto the web landing page, whose own "PlaySave" title sits on the same pixels.
   With Reduce Motion on, the finished wordmark fades in and out.

## How it behaves

- **Fast network:** animation lands at ~1.25 s, hand-off starts at 1.50 s, gone at 1.80 s.
- **Slow network:** the wordmark holds (static) until `didFinish` fires, up to 6 s, then fades anyway.
- **Offline:** `didFailProvisionalNavigation` releases it as soon as the wordmark has landed.
- **Touches:** the overlay ignores touches once it has finished. The web view is live underneath the whole time,
  so share-extension imports and entitlement injection are unaffected.
- **Matched hand-off:** the wordmark position assumes the themed web landing (`theme/field-colors`, PR #8)
  with the 64px Playfair title. On the current production landing (light theme) the hand-off is a plain fade.

CI proof: `.github/workflows/shell-splash.yml` builds this file inside a harness that copies
the shell's launch path (`ios/ShippedShell/project.yml`) and records it on a macOS runner.

## Keep the coach signed in (Keychain session backup)

The web app (shipped separately to `playbook-pink.vercel.app`) now restores the
Supabase session before it paints, and will not show Get Started to a returning
coach. The splash should therefore fade onto the feed (or a brief "PlaySave"
restore screen), not the first-run landing.

Website data is already persistent in the shipping `ContentView`:

```swift
config.websiteDataStore = .default()
```

Do **not** change that to `.nonPersistent()`. iOS can still evict a WebView's
localStorage under storage pressure, which would look like a spontaneous logout.
These steps add a Keychain backup of the supabase-js session JSON (including the
refresh token) and put it back into `localStorage` at document start, before the
web app boots.

The refresh token lives in the app Keychain only — not in the App Group used by
the Share Extension.

### Steps

1. Copy `ios/ShippedShell/SessionKeychain.swift` into `~/Desktop/Playbook/Playbook/`
   (the synchronized folder picks it up automatically).

2. In `makeUIView`, after `contentController.add(..., name: "playbook")` and
   **before** `config.userContentController = contentController`:

```swift
        contentController.addUserScript(PlaySaveSessionKeychain.startupUserScript())
```

3. In the Coordinator's `playbook` message switch, add:

```swift
            case "persistSession":
                let session = body["session"] as? String
                let hasSignedIn = body["hasSignedIn"] as? Bool ?? false
                PlaySaveSessionKeychain.save(session: session, hasSignedIn: hasSignedIn)
```

   (`syncAuthToken` is a separate App Group write for the Share Extension and
   is not a substitute for this Keychain backup.)

4. No project-file edits, and no TestFlight / App Review submission from this
   change alone. The web half ships on Vercel; this native backup only takes
   effect after a new App Store / TestFlight build that includes the file.

## Forward `playsave://` deep links into the web app

The web app at `https://playbook-pink.vercel.app` already routes `playsave://`
and legacy `playbook://` links (clip, playbook, import, liked, search, feed,
profile). The shipping WKWebView must **forward** those URLs into the page —
do not `webView.load` a custom scheme.

The shipping Info.plist already registers `playsave`. In-repo plists on this
branch now list `playsave` first, then `playbook`.

Hold a pending URL if the WebView is still loading, then inject JS from
`ContentView`'s coordinator (keep existing share-extension / Apple callback
and splash `didFinish` work):

```swift
func forwardDeepLink(_ url: URL) {
    let scheme = url.scheme?.lowercased() ?? ""
    guard scheme == "playsave" || scheme == "playbook" else { return }
    if webView.url != nil {
        injectDeepLink(url)
    } else {
        pendingDeepLink = url
    }
}

func injectDeepLink(_ url: URL) {
    let href = url.absoluteString
        .replacingOccurrences(of: "\\", with: "\\\\")
        .replacingOccurrences(of: "\"", with: "\\\"")
    let js = """
    window.__pbPendingDeepLink = "\(href)";
    window.dispatchEvent(new CustomEvent('pb-deep-link', { detail: { href: "\(href)" } }));
    """
    webView.evaluateJavaScript(js, completionHandler: nil)
}

func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    // ...existing entitlement, share flush, signalFirstLoad...
    if let pending = pendingDeepLink {
        pendingDeepLink = nil
        injectDeepLink(pending)
    }
}
```

On the SwiftUI side:

```swift
.onOpenURL { url in
    // Existing share-extension / Apple callback handling stays as-is.
    coordinator.forwardDeepLink(url)   // or call through your WebView wrapper
}
```

The in-repo `PlaybookWebViewController` implements the same hook as
`handleIncomingURL(_:)`. See also `ios/WebViewShell/INTEGRATION.md`.
This native forwarding only takes effect after a new app build; no
TestFlight / App Review submission is required from this doc change alone.
