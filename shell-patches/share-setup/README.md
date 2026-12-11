# Share Setup (PLA-29) — native shell patch for PlaySave 1.0.2

The shipping Xcode project lives on the Mac at `~/Desktop/Playbook` (not in git).
`shell.patch` is a unified diff against that project as of build 15 (1.0.1);
the new/rewritten files are also copied here for review.

## What it does
- **First-share trigger.** The share extension records the coach's first save in the
  App Group (`shareSetup.json`). If it came from a social app (Instagram, TikTok, Facebook,
  X, YouTube, Threads, Hudl) and PlaySave isn't pinned yet, it sets `promptPending`.
  The app shows the "Pin PlaySave to your share bar" prompt on its next foreground
  (`ShareSetupCenter.checkOnForeground`, 1.2 s after foreground so the splash and any
  `playsave://import` land first). Not on first launch.
- **Prompt (native SwiftUI sheet).** A looping, muted screen recording of the real iOS share
  sheet (`ShareSetupWalkthrough.mp4`, recorded on the simulator with `simctl io recordVideo`)
  in a phone frame, with the 6 steps beside it. The highlighted step follows the video
  (`ShareSetupWalkthrough.json` = measured start time of each step).
  - **Take me there** opens a real `UIActivityViewController` from PlaySave (iOS has no
    URL for share-sheet Favorites), then asks "Is PlaySave up front now?".
  - **I already did it / Yes, it's pinned** marks it done.
  - Also opens from the Profile › Get started checklist and `playsave://share-setup`.
- **Checklist state.** `pinned` is set only when the coach confirms. iOS gives apps no way
  to read share-sheet Favorites. `firstShare` is set automatically by the extension. Native
  pushes `window.__pbShareSetup` and the `pb-share-setup` event, and the web shows a
  "Get started" group in Profile (cap `shareSetup`).
- **Share extension.** A small compose card modelled on Apple's own share template
  (SLComposeServiceViewController): preview at the top (the image the host attached, or the
  link's own preview via LinkPresentation), an optional tag, and Cancel / Save in the bar.
  After Save it shows "Saved, Coach {Name}" for about 0.9 s and closes (2.4 s the first time,
  with the pin tip).
  - **Signed out** (shared keychain has no session): it still saves and says it'll be
    waiting after sign-in.
  - **Offline** (NWPathMonitor): it still saves and syncs when back online.
  - **Unsupported** (no http(s) link): Save is disabled and the card explains what to share.
  - **Duplicate** (`savedHistory.json` or the pending queue): "Already in your playbook" +
    Open PlaySave.
  - **Free limit**: unchanged (queued + "Open PlaySave to Upgrade").
- **Images** are downsampled with ImageIO from the file (never fully decoded) and written to
  `AppGroup/ShareMedia/<id>.jpg` (≤1600 px) and `<id>-thumb.jpg` (320 px). The queue item
  gets `image` / `thumb`. The app deletes them once the web confirms ingest. They are
  previews on the device only. Nothing is uploaded and no IG/FB video is re-hosted.
- **Shared keychain.** The app mirrors the Supabase session into the access group
  `QDC2GGJ44D.com.wymas.Playbook.shared`. The extension only checks that it exists and
  never refreshes tokens, which would rotate the refresh token out from under the web app.
- **Tag** → the web files the clip straight into that folder (created if new), with no picker.
- **Extension deployment target 16.6.** Builds ≤15 inherited the project's 26.5, so the
  extension's MinimumOSVersion was 26.5. On any iPhone below iOS 26.5, PlaySave never
  appeared in the share sheet at all.

## Activation rule
`NSExtensionActivationSupportsWebURLWithMaxCount = 1` was already present (plus
`NSExtensionActivationSupportsText`). There was no image/video support to keep. Raw
photos and videos aren't added on purpose: PlaySave saves plays by link and never
re-hosts IG/FB video. If they were added, PlaySave would appear in Photos with nothing
useful to do.

## Apply
```
cp -R ~/Desktop/Playbook ~/Desktop/Playbook-backup-before-pla29-$(date +%Y%m%d-%H%M)
cd ~/Desktop && patch -p1 -d Playbook < shell.patch   # or copy the files
```
