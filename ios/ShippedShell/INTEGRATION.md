# Adding the X's-and-O's splash to the shipping PlaySave app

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

3. Optional: set the launch-screen background to field green so the system launch screen
   matches the splash's first frame. Use build setting
   `INFOPLIST_KEY_UILaunchScreen_Generation = YES` and add `UILaunchScreen › UIColorName`
   pointing to a `LaunchBackground` color set at `#1A7338` (the splash field top).
4. Build and run. On cold launch you get a field with X's and O's, then the route, then the logo.
   The logo holds until the page has loaded (6 s cap), then squishes and zooms through to the web app.
   With Reduce Motion on, you get a short fade.

## How it behaves

- **Fast network:** the full animation is about 2.4 s.
- **Slow network:** the logo holds on clean turf until `didFinish` fires, up to 6 s, then the splash reveals anyway.
- **Offline:** `didFailProvisionalNavigation` releases it right away after the logo settles.
- **Touches:** the overlay ignores touches once it has finished. The web view is live underneath the whole time,
  so share-extension imports and entitlement injection are unaffected.

CI proof: `.github/workflows/shell-splash.yml` builds this file inside a harness that copies
the shell's launch path (`ios/ShippedShell/project.yml`) and records it on a macOS runner.
