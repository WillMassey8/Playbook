# Build 19 (1.0.2) native shell changes

Applied on the Mac to ~/Desktop/Playbook (backup: ~/Desktop/Playbook-backup-before-build19-20261211-1148),
in order: apply_b19.py, apply_b19b.py, apply_b19c.py, then PLA-30's apply_pla30.py (native-patches/PLA-30).
Full files after the change: ContentView.swift, PlaySaveNativeFeel.swift, PlaySaveLaunchSplash.swift; *.diff = unified diffs vs build 18.

- Splash hand-off (cap `splashHandoff`): native wordmark holds until the web posts `webReady` (fallback 3 s),
  then irises out to the welcome screen (no white flash). Web: preview/src/lib/splash.ts.
- Haptics (cap `haptics2`): retained + prepared UIImpact/Selection/Notification generators on the main thread,
  styles selection/light/medium/rigid/heavy/success/warning/error/celebrate, `prepare` on touch-down; os_log category "haptic".
- Inputs never zoom/shift the page (cap `pageLock`): web view `.ignoresSafeArea(.container)` so it shrinks above the
  keyboard; contentOffset lock while a focused field stays visible (`inputFocus`/`inputBlur` from preview/src/lib/inputGuard.ts).
- PLA-30: PlaySaveAccountReset.swift + `case "accountCleared"` (clears App Group share leftovers on Sign Out / Delete).
- Build number 19 (CURRENT_PROJECT_VERSION).
- PlaySaveB19QA.swift: XCUITest used on the simulator (sign up, logout -> welcome, sign in from welcome, delete -> welcome).
  It was a temporary file in PlaybookUITests and is not part of the shipped app.
