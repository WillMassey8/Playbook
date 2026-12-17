# Share Setup (PLA-29) — native shell patch for PlaySave 1.0.2

The shipping Xcode project lives on the Mac at `~/Desktop/Playbook` (not in git).
`shell.patch` is a unified diff against that project as of **build 16 (1.0.1)**, the build
where PLA-27 set the extension's deployment target to 16.6. It bumps the project to
**MARKETING_VERSION 1.0.2 / CURRENT_PROJECT_VERSION 17**. Every changed or new file is also
copied here (`Playbook/`, `PlaySave/`). The binary `ShareSetupWalkthrough.mp4` isn't in the
patch, so copy it from `Playbook/`. It's already applied to `~/Desktop/Playbook`
(backup: `~/Desktop/Playbook-backup-before-pla29-20261210-1831`).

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
  appeared in the share sheet at all. Build 16 (PLA-27) fixed it, and this patch keeps it.
- **Duplicate key.** `PlaySaveLinks.key()` makes the link https, drops `www.`/`m.`/`vm.`/`vt.`,
  drops the query (YouTube keeps `v`) and the trailing slash. It keeps path case because
  IG/TikTok IDs are case-sensitive.
- **Result cards** (Saved / Limit) hide the nav bar entirely, with no empty band.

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

## Walkthrough video (evidence, not an animation)
`ShareSetupWalkthrough.mp4` (420×914, 16.8 s, muted, H.264) is cut from a real
`xcrun simctl io recordVideo` capture of iOS 26.5 Safari on an iPhone 17 Pro simulator.
An XCUITest drove it: share, swipe the app row to the end, More, Edit, green + on
PlaySave, drag to the top, Done. The raw 58 s recording was converted to CFR and cut at
measured scene changes. `ShareSetupWalkthrough.json` holds each step's start time in the
cut. The step frames are in `qa-evidence/walk-*.jpg`.

## Registration
`pluginkit -m -i com.wymas.Playbook.PlaySave` lists the extension right after
`simctl install`, before the first launch. Nothing extra is needed. The prompt's
"Take me there" sheet shows PlaySave once the app has been opened.

## DEBUG-only QA hooks (compiled out of Release)
- `PB_QA_SHARED_SESSION=1` writes a fake shared-keychain session ("signed in").
- `PB_QA_WEB_SESSION` overrides the web session JSON.
- `PB_QA_SHARE_TEXT` opens a text share sheet from the app (unsupported state).
- An App Group flag file `qaForceOffline` forces the extension's offline state.

## QA
`PlaybookUITests/PlaySaveShareSetupQA.swift` is the XCUITest used for the screenshots in
`qa-evidence/`. It runs through a temporary user scheme with a test action, because the
shared Playbook scheme has none. It isn't added to the shipping project.
Covered: the prompt after the first Instagram share, video and step sync, Take me there
(real sheet, PlaySave first), confirm → done, the Profile checklist Done/Done, the
extension's compose / tag / saved / duplicate / offline / free-limit / signed-out /
unsupported states, and the tag → folder flow. URL shares were tested from Safari with
instagram.com / tiktok.com links (the same public.url attachment the IG/TikTok apps send).
Instagram itself can't be installed on the simulator.

## PLA-42 (Dec 17, 2026): pin guide + social share visual
`Playbook/PlaySaveShareSetup.swift`: everything from `// MARK: - Prompt` down was rewritten.
- Copy says "social media" instead of "Instagram and TikTok".
- Intro: header, a PinGuideView animated loop (swipe the row, More, Edit, + PlaySave), a step
  list, "Take me there", and "I already did it" (which opens the social step).
- Guiding: while the iOS share sheet covers the bottom ~55%, a compact, top-anchored guide
  ("Step N of 4") sits in the top ~42%. It is driven by TimelineView and synced to when guiding
  started. It no longer plays ShareSetupWalkthrough.mp4, so it is not a mini phone stuck on the
  splash screen.
- Confirm ("Yes, it's pinned") then social: SocialShareDemoView shows a play on social media,
  the share sheet, PlaySave first in the pinned row and glowing, "Saved to PlaySave", "Got it".
- Accessibility ids kept: shareSetup.takeMeThere, shareSetup.yesPinned; new: shareSetup.gotIt.
- PlaybookUITests/PlaySaveShareSetupQA.swift test5 now screenshots the guide steps and the social step.
- iOS 16.6-safe (TimelineView, overlay(alignment:)); no phaseAnimator / UnevenRoundedRectangle.
- Not compiled here (no Swift toolchain on the build box). Build it in Xcode before TestFlight.
- shell.patch was not regenerated; apply PlaySaveShareSetup.swift directly.
