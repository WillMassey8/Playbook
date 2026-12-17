# PlaySave Meta iOS SDK (FBSDKCoreKit) + SKAdNetwork + ATT

Adds Meta's official `facebook-ios-sdk` (`FBSDKCoreKit`), `SKAdNetworkItems`, polite post-onboarding ATT authorization, and conversion events to PlaySave (`com.wymas.Playbook`, App Store ID `6787467307`).

## What's Included
- **`MetaAnalytics.swift`**:
  - Initializes `FBSDKCoreKit` in `AppDelegate` (`ApplicationDelegate.shared.application(_:didFinishLaunchingWithOptions:)`) with `Settings.shared.isAutoLogAppEventsEnabled = true` (automatic `fb_mobile_activate_app`).
  - Handles `fb$(FACEBOOK_APP_ID)` URL callbacks in both `PlaybookApp.onOpenURL` and `AppDelegate`.
  - Requests iOS App Tracking Transparency (`ATTrackingManager.requestTrackingAuthorization`) politely *after* onboarding completes (never on cold splash) and syncs `Settings.shared.isAdvertiserTrackingEnabled` + `isAdvertiserIDCollectionEnabled`.
  - Handles web bridge `{ type: "metaEvent", event, ... }`:
    - `CompletedRegistration` -> `AppEvents.Name.completedRegistration`
    - `InitiatedCheckout` -> `AppEvents.Name.initiatedCheckout` (`$4.99` weekly / `$49.99` annual USD; never fired for Free)
  - Logs `Subscribe` (`AppEvents.Name.subscribe`, `$4.99` weekly or `$49.99` annual USD) directly from `StoreManager.purchase(plan:)` on verified StoreKit 2 purchase confirmation (never on restore).
- **`MetaConfig.xcconfig.example`**: Template for gitignored `MetaConfig.xcconfig` (`FACEBOOK_APP_ID`, `FACEBOOK_CLIENT_TOKEN`). Real Client Token is NEVER committed to `WillMassey8/Playbook` (public repo).
- **`Info.plist` updates (via `apply_pla44.py`)**:
  - `FacebookAppID` = `$(FACEBOOK_APP_ID)`
  - `FacebookClientToken` = `$(FACEBOOK_CLIENT_TOKEN)`
  - `FacebookDisplayName` = `PlaySave`
  - `FacebookAutoLogAppEventsEnabled` = `true`
  - `FacebookAdvertiserIDCollectionEnabled` = `false` (enabled dynamically after ATT authorization)
  - `CFBundleURLTypes` adds `fb$(FACEBOOK_APP_ID)` (preserving `playsave`)
  - `SKAdNetworkItems`: `v9wttpbfk9.skadnetwork`, `n38lu8286q.skadnetwork`
  - `NSUserTrackingUsageDescription`
- **`apply_pla44.py`**: Idempotent installer for `~/Desktop/Playbook` on Mac.

## Applying on Mac (once online)
```bash
# 1. Back up first
cp -a ~/Desktop/Playbook ~/Desktop/Playbook-backup-before-b21-$(date +%Y%m%d-%H%M)

# 2. Apply Meta SDK (+ optionally staged share-setup & review-prompt)
python3 apply_pla44.py ~/Desktop/Playbook \
  --meta-config /path/to/meta-app-config.json \
  --with-staged /path/to/native-patches

# 3. Resolve SPM packages and verify compile
xcodebuild -project ~/Desktop/Playbook/Playbook.xcodeproj -scheme Playbook \
  -destination 'generic/platform=iOS' -resolvePackageDependencies
xcodebuild -project ~/Desktop/Playbook/Playbook.xcodeproj -scheme Playbook \
  -destination 'generic/platform=iOS' -configuration Release CODE_SIGNING_ALLOWED=NO build
```

> **Important:** NEVER upload a TestFlight build while placeholder values are in `MetaConfig.xcconfig`, and NEVER submit to App Review without updating App Store Connect **App Privacy** disclosures (Advertising Data / Usage Data / Tracking) and getting explicit approval.
