# Native WebView bridge — `com.wymas.Playbook`

Ship path: native WKWebView shell loads `https://playbook-pink.vercel.app` + Share Extension.

Web implementation: `preview/src/lib/nativeBridge.ts`.

**Drop-in Swift:** `ios/WebViewShell/` (`PlaybookWebBridge.swift`, `PlaybookWebViewController.swift`, `SharedURLStore.swift`).

## Message handler

Register `WKUserContentController` handler named **`playbook`**.

```swift
config.userContentController.add(self, name: "playbook")
```

## Web → native

| `type` | Payload | Native action |
|--------|---------|---------------|
| `signInWithApple` | — | Run `ASAuthorizationAppleIDProvider`. On success dispatch `pb-apple-session` with `{ idToken, nonce }`. On cancel/fail dispatch `{ error }`. |
| `requestPendingShares` | — | Peek App Group queue → inject (do not clear until `categorizedIngested`). |
| `syncAuthToken` | `token: string \| null` | Save/clear JWT in App Group (`pendingUserToken`) for Share Extension. |
| `openURL` | `url: string` | Open http(s) in Safari (`UIApplication.shared.open`). |
| `categorizedIngested` | `urls: string[]` | Remove those URLs from the App Group queue. |
| `purchase` / `restore` | `plan?` | StoreKit (optional for v1 free). |
| `persistSession` | `session: string \| null`, `hasSignedIn: boolean` | Write/clear the supabase-js session JSON in the Keychain (not the App Group). On the next launch, a `WKUserScript` at document start writes it back to `localStorage` if the WebView store was evicted. After Sign Out, `session` is null but `hasSignedIn` stays true so the coach sees Welcome back, not Get Started. Delete Account clears both. |

The website data store on the WKWebView **must** be `WKWebsiteDataStore.default()` (persistent). Do not use `.nonPersistent()`. See `ios/ShippedShell/INTEGRATION.md` on the splash / shell branch (PR #6) for the Keychain helper and ContentView wiring.


## Native → web

Inject JS (main frame) after load **and** whenever shares arrive:

### Apple session

```javascript
window.dispatchEvent(new CustomEvent('pb-apple-session', {
  detail: { idToken: '...', nonce: '...' }
}));
```

Web calls `supabase.auth.signInWithIdToken({ provider: 'apple', token: idToken, nonce })`.
Do **not** send a Supabase access token from native — identity token + nonce only.

### Pending shares (inbox → full-screen categorize)

```javascript
window.__pbPendingCategorized = [{ url: 'https://x.com/...' }];
window.dispatchEvent(new CustomEvent('pb-add-categorized', {
  detail: { items: window.__pbPendingCategorized }
}));
```

Bare `{ url }` (no `categoryId`) opens the full-screen categorize overlay.

## App Group (Share Extension)

Must match the Share Extension entitlements exactly:

- Default in this repo’s native targets: `group.com.playbook.app`
- If the WebView shell uses `com.wymas.Playbook`, create/use a matching group
  (e.g. `group.com.wymas.Playbook`) on **both** the shell and the Share Extension.

Keys:

| Key | Purpose |
|-----|---------|
| `pendingShareURLQueue` | `[String]` queue of shared URLs |
| `pendingShareURL` | legacy single URL |
| `pendingUserToken` | Supabase access JWT from `syncAuthToken` |

Share Extension behavior (already in `ios/PlaybookShareExtension`): enqueue URL → show **Saved to Playbook ✓** → dismiss. No categorize UI in the sheet.

## Minimal handler sketch

```swift
func userContentController(_ ucc: WKUserContentController,
                           didReceive message: WKScriptMessage) {
    guard message.name == "playbook",
          let body = message.body as? [String: Any],
          let type = body["type"] as? String else { return }

    switch type {
    case "signInWithApple":
        startAppleSignIn() // dispatch pb-apple-session when done
    case "requestPendingShares":
        let urls = SharedURLStore.consumePendingURLs()
        injectPendingShares(urls)
    case "syncAuthToken":
        if let token = body["token"] as? String, !token.isEmpty {
            SharedURLStore.saveUserToken(token)
        } else {
            SharedURLStore.clearUserToken()
        }
    case "categorizedIngested":
        if let urls = body["urls"] as? [String] { SharedURLStore.removeURLs(urls) }
    case "openURL":
        if let raw = body["url"] as? String, let url = URL(string: raw) {
            UIApplication.shared.open(url)
        }
    default:
        break
    }
}

func injectPendingShares(_ urls: [URL]) {
    let items = urls.map { ["url": $0.absoluteString] }
    guard let data = try? JSONSerialization.data(withJSONObject: items),
          let json = String(data: data, encoding: .utf8) else { return }
    let js = """
    window.__pbPendingCategorized = \(json);
    window.dispatchEvent(new CustomEvent('pb-add-categorized', {
      detail: { items: window.__pbPendingCategorized }
    }));
    """
    webView.evaluateJavaScript(js, completionHandler: nil)
}
```

## QA

1. Production HTML must not reference purged hashes (confirm View Source).
2. `?shareTest=1` on the web origin simulates intake without the extension.
3. After Sign in with Apple / email, confirm Share Extension can read JWT (optional server ingest) and always shows **Saved to Playbook ✓**.
