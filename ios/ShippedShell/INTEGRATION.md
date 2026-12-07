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

## Build 11 — native feel (no web-page tells)

Shipped in **1.0.1 (11)** (TestFlight, Dec 6 2026). Applied to `~/Desktop/Playbook` on the Mac
(backup: `~/Desktop/Playbook-backup-before-build11`). The files here are exact copies of the
shipping ones:

| File | Where it goes in the Desktop project |
|------|--------------------------------------|
| `ContentView.swift` | replaces `Playbook/ContentView.swift` (full shipping copy) |
| `PlaySaveNativeFeel.swift` | new file in `Playbook/` (the folder is a synchronized group, so dropping it in is enough) |
| `UITests/NativeFeelTests.swift` | QA only — copy into `PlaybookUITests/` of a **throwaway copy** of the project, never the shipping one |

Then set `CURRENT_PROJECT_VERSION = 11` for the app **and** the PlaySave share extension
(`MARKETING_VERSION` stays `1.0.1`).

What changed in the shell:

- **WKWebView config**: `allowsLinkPreview = false` (no long-press link previews), `allowsBackForwardNavigationGestures = false`
  (the web app does its own left-edge swipe-back), `dataDetectorTypes = []`, no PiP, `isOpaque = false` with the chalk-green
  page colour (`#F3F8F1`) behind the page and the scroll view, no page scroll indicators, pinch disabled.
- **`window.__pbShell`** is injected at document start: `{ version, build, env, caps: [haptic, share, statusBar, theme, openURL, offline, confirm] }`. `env` (cap `analyticsEnv`, next build after 11) is `simulator`, `debug`, `testflight` (receipt = `sandboxReceipt`, which App Review also gets) or `appstore`; the web app's PostHog analytics tags simulator/debug/testflight as `is_internal=true`, `environment=test`.
  The web gates the new behaviour on these caps, so build 10 keeps its old fallbacks.
- **New bridge messages** (`playbook` handler): `haptic {style: success|selection|light|medium|warning|error}` →
  `UIFeedbackGenerator`; `share {url, title}` → `UIActivityViewController` (fires `pb-share-result`);
  `statusBar {style: light|dark}` → `.preferredColorScheme` on the root view (light text over the feed / clip player);
  `theme {background, dark}` → web-view background colour.
- **Links** (`openURL`, `target=_blank`, off-host navigations): X / Instagram / TikTok / Facebook / YouTube open their native app via
  universal link (`.universalLinksOnly`), otherwise an in-app `SFSafariViewController` (field-green tint, Done). Terms / Privacy /
  Support also open in the in-app Safari sheet instead of jumping to the Safari app. App Store links still go to the App Store.
- **Dialogs**: `confirm()` and `prompt()` now get native `UIAlertController`s (alert() already did).
- **Offline / errors**: a native "You're offline · Try Again" screen (chalk green) when the page can't load, instead of a blank page;
  `webViewWebContentProcessDidTerminate` reloads instead of leaving a white page.
- **Keyboard**: the "‹ › Done" form accessory bar is removed (same technique as Cordova/Capacitor's HideKeyboardFormAccessoryBar);
  the page offset is reset to 0 when the keyboard hides, so the layout is never left shifted up.

Matching web changes: PR #13 and #14 (`preview/qa/native-feel.mjs`).

## Build 12 — free limit (5 saves or shares)

Web half: PR "Free limit: 5 free saves or shares" (feat/free-actions-limit).

- `ContentView.swift`: bridge message `{ type: "freeLimit", blocked, used, limit }`
  writes `freeLimit.json` to the App Group (`group.com.wymas.Playbook`).
- `PlaySaveNativeFeel.swift`: adds the `freeLimit` capability to `window.__pbShell.caps`
  so the web only posts it to builds that handle it.
- `ShareExtension/ShareViewController.swift` (the shipped `PlaySave` extension target,
  now tracked here): when `freeLimit.json` says blocked it still queues the clip but
  shows "Free saves used up — You've used your 5 free saves or shares. Open PlaySave to
  upgrade — this clip will be waiting." with "Open PlaySave to Upgrade" / "Done".
  Opening the app shows the limit paywall; the queued clip lands after upgrading.

Server-side enforcement (ingest-shared-url 402) works for every build; build 12 only
changes what the extension says.
