# Shell patch: send Apple-signed StoreKit transactions to the server (PLA-26)

For the next combined TestFlight / App Store build. Apply to the iOS shell
(`Playbook/` folder of the Xcode project, `com.wymas.Playbook`):

- `StoreManager.swift`: replace with the one here, or apply its hunk of `shell.patch`.
  Adds `entitlementJWS: [String]?` = `VerificationResult.jwsRepresentation` of each
  current, non-revoked subscription entitlement (nil until the first check finishes).
- `ContentView.swift`: one hunk in `injectEntitlement(isPro:)` (see `shell.patch`) that sets
  `window.__pbStoreKitJWS = [...]` right before the existing `pb-entitlement` event.

    cd ~/Desktop/Playbook && patch -p1 --dry-run < shell.patch && patch -p1 < shell.patch

No new capability, entitlement, Info.plist key, privacy-manifest entry or SDK. Nothing
else in the shell changes: purchase / restore / manage flows are identical.

## What the web app does with it (already on main, harmless on older shells)

`preview/src/lib/freeLimit.ts` → `syncEntitlement()`: if `window.__pbStoreKitJWS` is an
array it POSTs `{ signedTransactions, storekitIsPro }` to the `verify-subscription` edge
function, which checks each JWS against the pinned Apple Root CA - G3 chain, bundle id
and product ids, and records it in `public.app_store_subscriptions`. If that call fails,
or on older shells (no `__pbStoreKitJWS`), it uses the legacy `sync_entitlement(bool)`.

## Tested

- Applies cleanly to the Mac's current `~/Desktop/Playbook/Playbook` (Dec 10, 2026);
  `swiftc -typecheck` for iOS 17 simulator (Xcode SDK 26.5): 0 errors before and after.
- Web QA `preview/qa/paywall-limit.mjs` "Newer shell…" test: forged JWS stays blocked,
  Apple-signed JWS unlocks, the legacy RPC is not called.

Check on device (TestFlight = Sandbox): buy or Restore → Supabase table
`app_store_subscriptions` gets a row for that coach with environment `Sandbox`.
Local `.storekit` (Xcode StoreKit Testing) transactions are signed by Xcode, not Apple,
and are rejected by design; use TestFlight/Sandbox to check.
