# Shell patch: guarantee autoplay in Low Power Mode (TestFlight build, not yet uploaded)

Apply to the iOS shell (`Playbook/` folder of the Xcode project):

- add `PlaySaveAutoplayKick.swift`
- replace `EmbedAutoplay.swift` with the one here (adds `window.__pbKickEmbed`, re-fills on every `playing`)
- `ContentView.swift`: two one-line additions, see `shell.patch`
  (`PlaySaveAutoplayKick.shared.attach(webView)` after `context.coordinator.webView = webView`, and
  `PlaySaveAutoplayKick.shared.note(message.frameInfo)` at the top of the `pbdiag` branch).

Why it works: WebKit rejects `play()` on a video without a user gesture while Low Power Mode is on
(HTMLMediaElement.cpp `initializeMediaSession` → `RequireUserGestureForVideoDueToLowPowerMode`;
MediaElementSession.cpp `playbackStateChangeAllowed` → "Video low power mode restriction"), and
`mediaTypesRequiringUserActionForPlayback = []` does not change that. `WKWebView.evaluateJavaScript`
(and the `in: frame` variant) runs scripts with `forceUserGesture:YES` (WKWebView.mm), so a `play()`
issued from native is a user gesture to WebKit.
The helper only runs while Low Power Mode / serious thermal state is on, once a second, and only drives
the players the page already has. Nothing is downloaded or stored.
