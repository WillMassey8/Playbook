/**
 * Bridge contract between the WebView web app (preview/) and the native
 * com.wymas.Playbook shell.
 *
 * Web → native  (window.webkit.messageHandlers.playbook.postMessage)
 *   { type: "signInWithApple" }
 *   { type: "requestPendingShares" }
 *   { type: "syncAuthToken", token: string | null }
 *     Write/clear JWT in App Group so the Share Extension can best-effort ingest.
 *   { type: "persistSession", session: string | null, hasSignedIn: boolean }
 *     Mirror the supabase-js session JSON (and the "has signed in before" flag)
 *     into the iOS Keychain. session=null clears the tokens; hasSignedIn is
 *     kept after Sign Out so a wiped WebView still skips Get Started.
 *     On launch the shell injects the backup into localStorage at document start.
 *   { type: "accountCleared", reason: "signOut" | "deleteAccount" }  (PLA-30; newer shells only)
 *     The coach signed out or deleted their account: clear queued shares, saved-link
 *     history, ShareMedia previews and the shared-keychain session mirror.
 *   { type: "openURL", url: string }
 *     Open in Safari / SFSafariViewController (privacy, terms, source posts).
 *   { type: "purchase", plan }
 *   { type: "restore" }
 *   { type: "categorizedIngested", urls: string[] }
 *   { type: "pushStatus" }        → native replies with pb-push-status (+ pb-push-token if registered)
 *   { type: "requestPush" }       → shows the iOS permission prompt, then pb-push-status
 *   { type: "openSettings" }      → opens PlaySave in iOS Settings (to re-enable notifications)
 *   { type: "shareSetup", action: "open" | "pinned" | "state", firstName? }  (1.0.2+, cap "shareSetup")
 *     Share-bar setup: "open" shows the native "Pin PlaySave" prompt; native replies with
 *     window.__pbShareSetup + CustomEvent "pb-share-setup" { pinned, firstShare, shareCount }.
 *   { type: "metaEvent", event: "CompletedRegistration" | "InitiatedCheckout", plan?, value?, currency?, method? }  (build 21+, cap "metaEvents")
 *     Forwards conversion events to native Facebook iOS SDK (FBSDKCoreKit). Subscribe is logged
 *     natively in StoreManager on verified StoreKit 2 purchase.
 *   { type: "freeLimit", blocked, used, limit }  (build 12+, cap "freeLimit")
 *     Free limit state (5 saves or shares) for the Share Extension: when blocked it
 *     shows "open PlaySave to upgrade" and still queues the clip for later.
 *
 * Native → web
 *   CustomEvent "pb-apple-session"
 *     detail: { idToken: string, nonce: string, authorizationCode?: string } | { token: string, nonce: string }
 *             | { error: string }
 *     authorizationCode (build 20+): one-time code; the web hands it to the apple-token edge
 *     function so delete-account can revoke the Apple token later (Guideline 5.1.1(v)).
 *
 *   { type: "appleRevokeAuth" }  (build 20+, cap "appleRevoke")
 *     Re-runs Sign in with Apple just to get a fresh authorizationCode for account deletion.
 *     Native replies with CustomEvent "pb-apple-revoke-auth"
 *       detail: { authorizationCode: string } | { error: string, cancelled: boolean }
 *     Web then calls:
 *       supabase.auth.signInWithIdToken({ provider: "apple", token: idToken, nonce })
 *
 *   CustomEvent "pb-add-categorized"
 *     detail: { items: Array<{ url: string, categoryId?: string, categoryName?: string }> }
 *     Bare urls (no categoryId) = inbox / full-screen categorize.
 *
 *   window.__pbPendingCategorized
 *     Same shape as detail.items — race-proof stash before the listener mounts.
 *
 *   CustomEvent "pb-push-status"  detail: { status: "authorized"|"denied"|"notDetermined"|"provisional" }
 *   CustomEvent "pb-push-token"   detail: { token: string, environment: "production"|"sandbox" }
 *
 * Full shell reference: /NATIVE_BRIDGE.md
 */

import { trackPurchaseStarted, trackRestoreTapped, rememberPurchasePlan } from "./analytics";

export type PendingShareItem = {
  url: string;
  categoryId?: string;
  categoryName?: string;
  /** Optional tag typed in the share extension (1.0.2+) → saved into that folder. */
  tag?: string;
  /** App Group file names of a preview image (1.0.2+); native-only, ignored here. */
  thumb?: string;
  image?: string;
  sharedAt?: string;
};

export type AppleSessionDetail =
  | { idToken: string; nonce: string; authorizationCode?: string; error?: undefined }
  | { token: string; nonce: string; error?: undefined }
  | { error: string; idToken?: undefined; token?: undefined; nonce?: undefined };

declare global {
  interface Window {
    __pbPendingCategorized?: PendingShareItem[];
    __pbPro?: boolean;
    /** Build 24+ (cap "videoCache"): map of raw video URL → playsave-cache://clip/<key>.mp4 */
    __pbVideoCacheReady?: Record<string, string>;
    webkit?: {
      messageHandlers?: {
        playbook?: { postMessage: (msg: Record<string, unknown>) => void };
      };
    };
  }
}

export const NativeBridge = {
  get available(): boolean {
    return typeof window !== "undefined" && !!window.webkit?.messageHandlers?.playbook;
  },
  post(msg: Record<string, unknown>) {
    window.webkit?.messageHandlers?.playbook?.postMessage(msg);
  },
  purchase(plan: string) {
    rememberPurchasePlan(plan);
    trackPurchaseStarted(plan);
    const value = plan === "weekly" ? 4.99 : plan === "annual" ? 49.99 : undefined;
    if (value !== undefined) {
      this.metaEvent("InitiatedCheckout", {
        plan: plan as "weekly" | "annual",
        value,
        currency: "USD",
      });
    }
    this.post({ type: "purchase", plan });
  },
  restore() {
    trackRestoreTapped();
    this.post({ type: "restore" });
  },
  signInWithApple() {
    this.post({ type: "signInWithApple" });
  },
  requestPendingShares() {
    this.post({ type: "requestPendingShares" });
  },
  /** Persist (or clear) the Supabase access token in the App Group for Share Extension. */
  syncAuthToken(token: string | null) {
    this.post({ type: "syncAuthToken", token });
  },
  /**
   * Mirror (or clear) the supabase-js session JSON in the iOS Keychain.
   * No-op in the browser; the shipped shell handles this on the PR #6 branch.
   */
  persistSession(opts: { session: string | null; hasSignedIn: boolean }) {
    this.post({
      type: "persistSession",
      session: opts.session,
      hasSignedIn: opts.hasSignedIn,
    });
  },
  /**
   * Sign Out / Delete Account finished: ask newer shells to drop this coach's
   * leftovers (queued shares, saved-link history, share previews, shared
   * keychain mirror). Older shells ignore unknown message types.
   */
  accountCleared(reason: "signOut" | "deleteAccount") {
    this.post({ type: "accountCleared", reason });
  },
  pushStatus() { this.post({ type: "pushStatus" }); },
  requestPush() { this.post({ type: "requestPush" }); },
  openSettings() { this.post({ type: "openSettings" }); },
  categorizedIngested(urls: string[]) {
    this.post({ type: "categorizedIngested", urls });
  },
  /** Apple's manage-subscriptions sheet (change plan / cancel). */
  manageSubscriptions() {
    this.post({ type: "manageSubscriptions" });
  },
  /** Open an http(s) URL in the system browser (WKWebView-safe). */
  openURL(url: string) {
    this.post({ type: "openURL", url });
  },
  /**
   * Build 21+ (cap "metaEvents"): forward conversion events to the native
   * Facebook iOS SDK (FBSDKCoreKit). Guarded by shellCan("metaEvents") so
   * older shells safely ignore it without extra bridge traffic.
   */
  metaEvent(
    event: "CompletedRegistration" | "InitiatedCheckout",
    params?: { plan?: "weekly" | "annual"; value?: number; currency?: string; method?: string }
  ) {
    if (!this.available || !shellCan("metaEvents")) return;
    this.post({ type: "metaEvent", event, ...(params ?? {}) });
  },
};

export type AppleRevokeAuth =
  | { ok: true; authorizationCode: string }
  | { ok: false; cancelled: boolean; error: string };

/**
 * Build 20+ (cap "appleRevoke"): ask the shell for a fresh Sign in with Apple authorization
 * code so delete-account can revoke the coach's Apple token. Resolves null on older shells.
 */
export function appleRevokeAuth(timeoutMs = 120_000): Promise<AppleRevokeAuth | null> {
  if (typeof window === "undefined" || !NativeBridge.available || !shellCan("appleRevoke")) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: AppleRevokeAuth | null) => {
      if (done) return;
      done = true;
      window.removeEventListener("pb-apple-revoke-auth", onEvt as EventListener);
      clearTimeout(timer);
      resolve(v);
    };
    const onEvt = (e: CustomEvent<{ authorizationCode?: string; error?: string; cancelled?: boolean }>) => {
      const d = e.detail ?? {};
      if (d.authorizationCode) finish({ ok: true, authorizationCode: d.authorizationCode });
      else finish({ ok: false, cancelled: !!d.cancelled, error: d.error ?? "Apple sign-in failed" });
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    window.addEventListener("pb-apple-revoke-auth", onEvt as EventListener);
    NativeBridge.post({ type: "appleRevokeAuth" });
  });
}

/** What the native shell build supports (window.__pbShell is injected at
 *  document start by build 11+; older builds have no capabilities list). */
export type ShellInfo = { version?: string; build?: string; env?: string; platform?: "ios" | "android"; caps?: string[] };
export function isAndroidShell(): boolean {
  return shellInfo()?.platform === "android";
}
export function shellInfo(): ShellInfo | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { __pbShell?: ShellInfo }).__pbShell ?? null;
}
export function shellCan(cap: string): boolean {
  return !!shellInfo()?.caps?.includes(cap);
}

/**
 * Haptic styles, weakest → strongest. The shell (build 19+, cap "haptics2") plays each with a
 * retained, prepared UIFeedbackGenerator on the main thread:
 *   selection = chip / toggle / row, light = secondary button, soft = quiet confirm,
 *   medium = primary button (Continue), rigid / heavy = big moments,
 *   success / warning / error = notification haptics, celebrate = success + a short tap burst.
 * Older shells only know success / warning / light / medium / selection, so the rest degrade.
 */
export type HapticStyle = "selection" | "light" | "soft" | "medium" | "rigid" | "heavy" | "success" | "warning" | "error" | "celebrate";
const OLD_SHELL_STYLE: Record<HapticStyle, string> = {
  selection: "selection", light: "light", soft: "light", medium: "medium", rigid: "medium", heavy: "medium",
  success: "success", warning: "warning", error: "warning", celebrate: "success",
};
let lastHapticAt = 0;
/** ms timestamp of the last haptic the app asked for (the global tap layer uses it to avoid doubling up). */
export function lastHaptic(): number { return lastHapticAt; }
export function haptic(style: HapticStyle) {
  lastHapticAt = Date.now();
  try {
    if (!NativeBridge.available) return;
    NativeBridge.post({ type: "haptic", style: shellCan("haptics2") ? style : OLD_SHELL_STYLE[style] });
  } catch { /* not bridged */ }
}
let lastTypeAt = 0;
/**
 * PLA-42: a light tick per keystroke in onboarding fields (name, email, password, promo code).
 * Throttled to one per 40 ms so fast typing and autofill don't buzz continuously.
 */
export function typingHaptic() {
  const now = Date.now();
  if (now - lastTypeAt < 40) return;
  lastTypeAt = now;
  haptic("selection");
}

/** App Store Connect app id of PlaySave (Apple offer codes are redeemed against it). */
export const APP_STORE_APP_ID = "6787467307";
/**
 * Apple's official offer-code redemption page (Guideline 3.1.1-safe: Apple redeems the code and
 * StoreKit grants the entitlement; the app never unlocks anything from a typed code itself).
 */
export function offerCodeRedeemUrl(code: string): string {
  return "https://apps.apple.com/redeem?ctx=offercodes&id=" + APP_STORE_APP_ID + "&code=" + encodeURIComponent(code.trim().toUpperCase());
}

/** Touch-down: wake the Taptic Engine so the tap that follows fires with no latency (shell build 19+). */
export function hapticPrepare() {
  try { if (NativeBridge.available && shellCan("haptics2")) NativeBridge.post({ type: "haptic", style: "prepare" }); } catch { /* not bridged */ }
}

/** Hand a link to the native iOS share sheet. Returns false when there is no
 *  native share (desktop web), so callers can fall back to their own UI. */
export async function shareNative(url: string, title?: string): Promise<"shared" | "cancelled" | false> {
  if (shellCan("share")) {
    // Build 11+ reports whether the share actually went out (pb-share-result),
    // so opening the iOS sheet and dismissing it isn't counted as a share.
    return await new Promise<"shared" | "cancelled">(resolve => {
      let done = false;
      const finish = (r: "shared" | "cancelled") => {
        if (done) return;
        done = true;
        window.removeEventListener("pb-share-result", onResult as EventListener);
        window.clearTimeout(timer);
        resolve(r);
      };
      const onResult = (e: Event) =>
        finish((e as CustomEvent<{ completed?: boolean }>).detail?.completed ? "shared" : "cancelled");
      const timer = window.setTimeout(() => finish("cancelled"), 10 * 60 * 1000);
      window.addEventListener("pb-share-result", onResult as EventListener);
      NativeBridge.post({ type: "share", url, title: title ?? "" });
    });
  }
  const coarse = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
  if ((NativeBridge.available || coarse) && typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try { await navigator.share({ title, url }); return "shared"; }
    catch (e) { if ((e as DOMException)?.name === "AbortError") return "cancelled"; }
  }
  return false;
}

/** Open a URL via native Safari when bridged; otherwise window.open / navigate. */
export function openExternal(url: string) {
  if (!url) return;
  const absolute = /^https?:\/\//i.test(url)
    ? url
    : new URL(url, window.location.origin).href;
  if (NativeBridge.available) {
    NativeBridge.openURL(absolute);
    return;
  }
  const opened = window.open(absolute, "_blank", "noopener,noreferrer");
  if (!opened) {
    // Popup blocked (common in embedded previews) — same-tab fallback.
    window.location.assign(absolute);
  }
}

/** Apply a native Apple identity token to the Supabase session. */
export async function applyAppleSession(
  detail: AppleSessionDetail,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if ("error" in detail && detail.error) {
    return { ok: false, error: detail.error };
  }
  const token =
    "idToken" in detail && detail.idToken
      ? detail.idToken
      : "token" in detail
        ? detail.token
        : undefined;
  const nonce = "nonce" in detail ? detail.nonce : undefined;
  if (!token || !nonce) {
    return { ok: false, error: "Apple Sign In missing idToken/nonce from native." };
  }

  const { supabase } = await import("./supabase");
  // Dynamic import keeps this module usable from unit tests without a window;
  // App.tsx also imports supabase statically (single chunk in production).
  const { error } = await supabase.auth.signInWithIdToken({
    provider: "apple",
    token,
    nonce,
  });
  if (error) return { ok: false, error: error.message };
  // Build 20+: keep Apple's refresh token server-side so Delete Account can revoke it.
  const code = "authorizationCode" in detail ? detail.authorizationCode : undefined;
  if (code) {
    void supabase.functions
      .invoke("apple-token", { method: "POST", body: { authorizationCode: code } })
      .catch(() => { /* best effort; delete-account can also ask for a fresh code */ });
  }
  return { ok: true };
}
