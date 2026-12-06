# Forwarding `playsave://` deep links into the web app

The web app at `https://playbook-pink.vercel.app` already routes `playsave://`
and legacy `playbook://` links (see the Deep links section in `NATIVE_BRIDGE.md`).
The shipping WKWebView shell must **forward** those URLs — it should not try
to load a custom scheme as a page.

The shipping project at `~/Desktop/Playbook` is not in git. Register the
scheme and add the forwarding hook below, then ship a new app build
(TestFlight / App Store). The in-repo `PlaybookWebViewController` already
implements the same hook as `handleIncomingURL(_:)`.

## 1. Info.plist

Under `CFBundleURLTypes` › `CFBundleURLSchemes`, list **`playsave` first**,
and keep `playbook` as a compatibility alias:

```xml
<key>CFBundleURLSchemes</key>
<array>
    <string>playsave</string>
    <string>playbook</string>
</array>
```

The shipping app already registers `playsave`. In-repo plists that still
said only `playbook` have been updated to match.

## 2. `ContentView` (shipping shell)

Hold a pending URL if the WebView is still loading, then inject JS:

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
    // ...existing share / entitlement work...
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

## 3. Routes the web app will open

| Link | Screen |
| --- | --- |
| `playsave://playbook` | Playbook |
| `playsave://clip/<id>` | Clip player |
| `playsave://import?url=<encoded>` | Import sheet (5-free-save paywall still applies) |
| `playsave://liked` | Liked Plays |
| `playsave://search?q=…` | Search |
| `playsave://feed` | For You |
| `playsave://profile` | Profile |

This web routing is live on production after the web PR ships. The native
forwarding lands on the next app build; it is also documented on the
splash/Keychain branch (`ios/ShippedShell/INTEGRATION.md`).
