# Drop-in WebView shell for `com.wymas.Playbook`

Copy these files into the Desktop / Xcode WebView app that loads
`https://playbook-pink.vercel.app`.

1. Add App Group (**must match Share Extension exactly** — see `APP_GROUP.md`)
2. Enable Sign in with Apple on the App ID
3. Register `WKScriptMessageHandler` name **`playbook`**
4. Point `WKWebView` at production (or the PR preview URL while testing)
5. Add **`PrivacyInfo.xcprivacy`** to the app target (required for App Store)
6. Add Share Extension `PrivacyInfo.xcprivacy` too (App Group UserDefaults)
7. Merge keys from `Info.plist.sample` (`ITSAppUsesNonExemptEncryption`, URL schemes, LSApplicationQueriesSchemes)

Also copy `Playbook.entitlements.sample` → your target entitlements (Sign in with Apple + App Group).

See also `/NATIVE_BRIDGE.md` and `/SHARE_EXTENSION_NOTES.md`.

## Embed playback

`PlaybookWebViewController` allows iframe loads for X / TikTok / Instagram / Facebook
CDN hosts and opens unexpected top-level navigations in Safari.

## Session persistence

`PlaybookWebBridge.makeConfiguration` uses `WKWebsiteDataStore.default()` (persistent)
and injects `PlaySaveSessionKeychain.startupUserScript()` at document start. The web
app posts `{ type: "persistSession", session, hasSignedIn }` to mirror the supabase-js
session JSON into the Keychain. See `ios/ShippedShell/INTEGRATION.md` for wiring this
into the shipping Desktop Xcode project (which is not in this repo).

