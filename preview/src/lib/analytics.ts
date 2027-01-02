/**
 * PlaySave product analytics (PostHog, project 795982 "PlaySave", US Cloud).
 *
 * Everything analytics lives in this one module; App.tsx only has one-line
 * call sites (track(...), trackScreen(...)). Nothing here may throw into the
 * app: every entry point is wrapped, and posthog-js is lazy-loaded (it is
 * never even downloaded on dev / preview / automated runs).
 *
 * PRIVACY RULES
 *  - Never send clip URLs, titles, search text or free-text names (custom
 *    category names are collapsed to "custom"). Only the Supabase user id (and
 *    the email as a *person* property, set once at identify) identifies a coach.
 *  - $current_url / $referrer are stripped to origin + screen name (no query,
 *    no hash), so deep-link payloads can never leak.
 *  - Autocapture, surveys, heatmaps and remote scripts are off.
 *  - Session replay (PLA-27) records ONLY real production App Store / web
 *    sessions (never dev, previews, QA, TestFlight, simulator, internal
 *    accounts). All inputs are masked, console + network capture are off
 *    (also off in the project settings), IPs are discarded server-side, and
 *    anything tagged .ph-no-capture / [data-ph-mask] is masked or blocked.
 *
 * WHERE EVENTS COME FROM
 *  - Auth: initAnalytics(supabase) subscribes to onAuthStateChange →
 *    identify / sign_up_completed / signed_in. signed_out + account_deleted +
 *    reset() are called from lib/account.ts.
 *  - Purchases: NativeBridge.purchase()/restore() (lib/nativeBridge.ts) and the
 *    shell's "pb-purchase-result" event → purchase_* / restore_*.
 *  - Everything else: small track() calls in App.tsx.
 */
import type { PostHog } from "posthog-js";
import { purchaseFailure, type PurchaseResultDetail } from "./storeProducts";

export const POSTHOG_KEY =
  (import.meta.env?.VITE_POSTHOG_KEY as string | undefined) || "phc_sV4c4RE8hgk5mSfPevgBZnNRyuqBet4PJHxYPDyBn3RA";
export const POSTHOG_HOST = (import.meta.env?.VITE_POSTHOG_HOST as string | undefined) || "https://us.i.posthog.com";

/** Hostname of the real site. Other *.vercel.app hosts are preview deployments. */
export const PRODUCTION_HOST = "playbook-pink.vercel.app";

// ─── Environment / internal-traffic classification (pure, unit-testable) ─────

export type AnalyticsEnvironment = "production" | "preview" | "development" | "test";
export type ShellEnv = "appstore" | "testflight" | "simulator" | "debug" | undefined;

export interface RuntimeInfo {
  hostname: string;
  search: string;
  /** import.meta.env.DEV */
  dev: boolean;
  /** VERCEL_ENV captured at build time ("production" | "preview" | "development" | ""). */
  buildEnv: string;
  webdriver: boolean;
  userAgent: string;
  /** sessionStorage flag set by an earlier ?qa=1 in this session. */
  qaSticky: boolean;
  shell: { version?: string; build?: string; env?: string } | null;
  shellBridge: boolean;
}

export interface Classification {
  /** false → posthog-js is never loaded and nothing is sent. */
  enabled: boolean;
  environment: AnalyticsEnvironment;
  isInternal: boolean;
  platform: "ios_app" | "web";
  appVersion: string;
  /** Why capture is off / flagged (for tests and debugging). */
  reason: string;
}

const QA_PARAMS = ["qa", "skip", "qaLogin", "shareTest"];

function isLocalHost(h: string): boolean {
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1" || h.endsWith(".local")
    || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
}

/** Session replay runs only for real production sessions (see header). The
 *  `ph_replay=1` flag exists for the QA harness and is honoured only together
 *  with the forced-test mode (automated browser / localhost). */
export function replayAllowed(c: Classification, search = ""): boolean {
  if (c.reason === "forced-test") return new URLSearchParams(search).get("ph_replay") === "1";
  return c.enabled && c.environment === "production" && !c.isInternal;
}

export function classifyRuntime(r: RuntimeInfo, gitSha: string): Classification {
  const params = new URLSearchParams(r.search);
  const automated = r.webdriver || /HeadlessChrome|PlaywrightTest/i.test(r.userAgent)
    || r.qaSticky || QA_PARAMS.some(k => params.has(k));
  const shellEnv = (r.shell?.env as ShellEnv) ?? undefined;
  const inShell = r.shellBridge || !!r.shell;
  const platform = inShell ? "ios_app" : "web";
  const appVersion = r.shell?.version
    ? `${r.shell.version}${r.shell.build ? ` (${r.shell.build})` : ""}`
    : `web+${gitSha || "dev"}`;
  const base = { platform, appVersion } as const;

  // Test-only escape hatch: lets the QA harness exercise the pipeline against
  // intercepted requests. Only honoured for automated browsers / localhost, and
  // it can only ever produce internal, environment=test events.
  if (params.get("ph_force") === "1" && (r.webdriver || isLocalHost(r.hostname))) {
    return { ...base, enabled: true, environment: "test", isInternal: true, reason: "forced-test" };
  }
  if (r.dev || isLocalHost(r.hostname)) {
    return { ...base, enabled: false, environment: "development", isInternal: true, reason: "development" };
  }
  const vercelHost = r.hostname.endsWith(".vercel.app");
  if (r.buildEnv === "preview" || (r.buildEnv !== "production" && vercelHost && r.hostname !== PRODUCTION_HOST)) {
    return { ...base, enabled: false, environment: "preview", isInternal: true, reason: "preview-deploy" };
  }
  if (automated) {
    return { ...base, enabled: false, environment: "test", isInternal: true, reason: "automated-run" };
  }
  if (shellEnv === "simulator" || shellEnv === "testflight" || shellEnv === "debug") {
    return { ...base, enabled: true, environment: "test", isInternal: true, reason: `shell-${shellEnv}` };
  }
  return { ...base, enabled: true, environment: "production", isInternal: false, reason: "production" };
}

/** Known test / reviewer accounts (matched on email at identify). Extend with
 *  VITE_POSTHOG_INTERNAL_EMAILS="a@x.com,b@y.com" (build-time, comma separated). */
const INTERNAL_EMAIL_PATTERNS: RegExp[] = [
  /@local\.test$/i,        // qa/*.mjs fake sessions (qa@local.test)
  /@example\.(com|org)$/i, // docs / throwaway
  /^qa[+.].*@/i,           // qa+anything@…
];
function internalEmails(): string[] {
  const raw = (import.meta.env?.VITE_POSTHOG_INTERNAL_EMAILS as string | undefined) ?? "";
  return raw.split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
}
export function isInternalEmail(email?: string | null): boolean {
  if (!email) return false;
  const e = email.trim().toLowerCase();
  return internalEmails().includes(e) || INTERNAL_EMAIL_PATTERNS.some(p => p.test(e));
}

// ─── Runtime plumbing ────────────────────────────────────────────────────────

type Props = Record<string, string | number | boolean | null | undefined>;

let cls: Classification | null = null;
let ph: PostHog | null = null;
let queue: Array<(p: PostHog) => void> = [];
let identifiedId: string | null = null;
let lastScreen: string | null = null;
let started = false;

function runtimeInfo(): RuntimeInfo {
  const w = window as unknown as {
    __pbShell?: { version?: string; build?: string; env?: string };
    webkit?: { messageHandlers?: { playbook?: unknown } };
  };
  let qaSticky = false;
  try {
    const hasQa = QA_PARAMS.some(k => new URLSearchParams(location.search).has(k));
    if (hasQa) sessionStorage.setItem("pb_qa", "1");
    qaSticky = sessionStorage.getItem("pb_qa") === "1";
  } catch { /* storage blocked */ }
  return {
    hostname: location.hostname,
    search: location.search,
    dev: !!import.meta.env?.DEV,
    buildEnv: (import.meta.env?.VITE_VERCEL_ENV as string | undefined) ?? "",
    webdriver: !!navigator.webdriver,
    userAgent: navigator.userAgent,
    qaSticky,
    shell: w.__pbShell ?? null,
    shellBridge: !!w.webkit?.messageHandlers?.playbook,
  };
}

/** Current classification (null before initAnalytics). Exposed for tests/UI. */
export function analyticsStatus(): Classification | null { return cls; }

function stripUrl(v: unknown): unknown {
  if (typeof v !== "string") return v;
  try { const u = new URL(v); return u.origin + u.pathname; } catch { return v; }
}

function run(fn: (p: PostHog) => void) {
  if (!cls?.enabled) return;
  try {
    if (ph) fn(ph); else queue.push(fn);
  } catch { /* analytics must never break the app */ }
}

/** Call once at startup (main.tsx). Safe to call more than once. */
export function initAnalytics(supabaseClient?: {
  auth: { onAuthStateChange: (cb: (event: string, session: AuthSession | null) => void) => unknown };
}) {
  if (started || typeof window === "undefined") return;
  started = true;
  try {
    cls = classifyRuntime(runtimeInfo(), (import.meta.env?.VITE_GIT_SHA as string | undefined) ?? "");
    if (!cls.enabled) return;
    const c = cls;
    const replay = replayAllowed(c, location.search);
    // The recorder is bundled (no CDN script load) and only downloaded when replay is allowed.
    const loadPostHog = (): Promise<{ default: PostHog }> => replay
      ? import("posthog-js/dist/module.full.no-external") as unknown as Promise<{ default: PostHog }>
      : import("posthog-js");
    void loadPostHog().then(({ default: posthog }) => {
      posthog.init(POSTHOG_KEY, {
        api_host: POSTHOG_HOST,
        person_profiles: "identified_only",
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: false,
        capture_dead_clicks: false,
        capture_heatmaps: false,
        disable_session_recording: !replay,
        enable_recording_console_log: false,
        capture_performance: false,
        session_recording: {
          maskAllInputs: true,
          maskTextSelector: "[data-ph-mask], .ph-mask",
          blockSelector: ".ph-no-capture, [data-ph-block]",
          recordCrossOriginIframes: false,
          maskCapturedNetworkRequestFn: () => null,
        },
        disable_surveys: true,
        disable_web_experiments: true,
        disable_external_dependency_loading: true,
        // Replay needs PostHog's remote config (the project's recording on/off + endpoint), which
        // comes back on the /flags request. No feature flags are defined or evaluated by the app.
        advanced_disable_flags: !replay,
        persistence: "localStorage",
        // posthog-js drops events from automation by itself; the QA-only forced
        // mode (?ph_force=1) needs them so the pipeline can be asserted.
        opt_out_useragent_filter: c.reason === "forced-test",
        save_campaign_params: false,
        save_referrer: false,
        sanitize_properties: (props) => {
          const out = { ...props };
          for (const k of ["$current_url", "$referrer", "$initial_referrer", "$referring_domain"]) {
            if (k in out) out[k] = stripUrl(out[k]);
          }
          return out;
        },
        loaded: (p) => {
          p.register({
            app_version: c.appVersion,
            platform: c.platform,
            environment: c.environment,
            is_internal: c.isInternal,
            web_version: (import.meta.env?.VITE_GIT_SHA as string | undefined) || "dev",
            ...(c.platform === "ios_app" ? { shell_env: (window as unknown as { __pbShell?: { env?: string } }).__pbShell?.env ?? "unknown" } : {}),
          });
        },
      });
      ph = posthog;
      const q = queue; queue = [];
      for (const fn of q) { try { fn(posthog); } catch { /* ignore */ } }
    }).catch(() => { queue = []; });

    window.addEventListener("pb-purchase-result", onPurchaseResult as EventListener);
    supabaseClient?.auth.onAuthStateChange((event, session) => { onAuth(event, session); });
  } catch { /* never block startup */ }
}

// ─── Auth → identify / sign-in events ────────────────────────────────────────

export interface AuthSession {
  user: { id: string; email?: string | null; created_at?: string; last_sign_in_at?: string; app_metadata?: { provider?: string } };
}

function onAuth(event: string, session: AuthSession | null) {
  try {
    if (session?.user) {
      const u = session.user;
      if (identifiedId === u.id) return;           // token refresh / tab refocus
      identifiedId = u.id;
      const internal = isInternalEmail(u.email);
      run(p => {
        p.identify(u.id, { ...(u.email ? { email: u.email } : {}), ...(internal ? { is_internal: true } : {}) });
        if (internal) { p.register({ is_internal: true }); p.stopSessionRecording?.(); }
      });
      // A real sign-in happened now. supabase-js can also emit SIGNED_IN when it
      // restores a stored session at launch, so require a recent last_sign_in_at.
      const lastMs = u.last_sign_in_at ? Date.parse(u.last_sign_in_at) : NaN;
      const recent = !Number.isFinite(lastMs) || Date.now() - lastMs < 120_000;
      if (event === "SIGNED_IN" && recent) {
        const method = u.app_metadata?.provider === "apple" ? "apple" : "email";
        const createdMs = u.created_at ? Date.parse(u.created_at) : NaN;
        const isNew = Number.isFinite(createdMs) && Date.now() - createdMs < 60_000;
        track(isNew ? "sign_up_completed" : "signed_in", { method });
      }
    } else if (event === "SIGNED_OUT") {
      identifiedId = null;
    }
  } catch { /* ignore */ }
}

/** Sign-out (explicit, from Profile): capture, then forget the person. */
export function trackSignedOut() {
  track("signed_out");
  resetAnalytics();
}

/** Account deleted: capture, then forget the person. */
export function trackAccountDeleted() {
  track("account_deleted");
  resetAnalytics();
}

export function resetAnalytics() {
  identifiedId = null;
  lastScreen = null;
  run(p => {
    p.reset();
    // reset() clears super properties; put the runtime ones back.
    if (cls) {
      p.register({
        app_version: cls.appVersion, platform: cls.platform, environment: cls.environment, is_internal: cls.isInternal,
        web_version: (import.meta.env?.VITE_GIT_SHA as string | undefined) || "dev",
      });
    }
  });
}

// ─── Events ──────────────────────────────────────────────────────────────────

/** Capture a custom event. Properties must stay minimal and non-PII. */
export function track(event: string, props?: Props) {
  // Mirror every event on window so QA can confirm events fire even where capture is off (headless).
  try { if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("pb-track", { detail: { event, props } })); } catch { /* ignore */ }
  run(p => { p.capture(event, props); });
}

/** Screen change (we are a single-page app with internal screen state). */
export function trackScreen(name: string) {
  if (!name || name === lastScreen) return;
  lastScreen = name;
  let origin = "";
  try { origin = location.origin; } catch { /* ignore */ }
  run(p => {
    p.capture("$pageview", {
      screen_name: name,
      $screen_name: name,
      $current_url: `${origin}/${name}`,
      $pathname: `/${name}`,
    });
  });
}

export type CategoryLike = { name?: string; custom?: boolean } | string | null | undefined;

/** Built-in category names are fine to send; coach-typed ones become "custom". */
export function categoryLabel(cat: CategoryLike): string {
  if (!cat) return "uncategorized";
  if (typeof cat === "string") return "unknown";
  if (cat.custom) return "custom";
  return (cat.name ?? "unknown").slice(0, 40);
}

export type SaveSource = "feed" | "share_extension" | "paste_link";
export function trackClipSaved(source: SaveSource, cat: CategoryLike) {
  track("clip_saved", { source, category: categoryLabel(cat) });
}

export type ShareMethod = "share_sheet" | "card" | "copy_link";
export function trackClipShared(method: ShareMethod) { track("clip_shared", { method }); }

export function trackCategoryCreated(isSubcategory: boolean) {
  track("category_created", { is_subcategory: isSubcategory });
}

export type PaywallTrigger = "onboarding" | "limit" | "profile";
export function trackPaywallViewed(trigger: PaywallTrigger) { track("paywall_viewed", { trigger }); }
export function trackPlanSelected(plan: string, trigger?: PaywallTrigger) {
  track("plan_selected", { plan, ...(trigger ? { trigger } : {}) });
}

/** The free limit (5 saves + shares) was just used up. */
export function trackLimitReached(used?: number, limit?: number) {
  track("limit_reached", { used, limit });
}
/** A save was refused because the free limit is used up. */
export function trackSaveBlockedByLimit(source: string) {
  track("save_blocked_by_limit", { source });
}

// feed_clip_viewed: counted once the clip has been on screen for DWELL_MS, and
// at most one event per THROTTLE_MS so fast scrolling doesn't flood PostHog.
const DWELL_MS = 1500;
const THROTTLE_MS = 3000;
let lastFeedView = 0;
/** Use as a React effect body: returns the cleanup that cancels the dwell timer. */
export function trackFeedClipViewed(platform?: string): () => void {
  const t = window.setTimeout(() => {
    const now = Date.now();
    if (now - lastFeedView < THROTTLE_MS) return;
    lastFeedView = now;
    track("feed_clip_viewed", { clip_platform: platform || "unknown" });
  }, DWELL_MS);
  return () => window.clearTimeout(t);
}

// ─── Purchases (called by NativeBridge + the shell's result event) ───────────

export function trackPurchaseStarted(plan: string) { track("purchase_started", { plan }); }
export function trackRestoreTapped() { track("restore_tapped"); }

let lastPurchasePlan = "unknown";
export function rememberPurchasePlan(plan: string) { lastPurchasePlan = plan; }

function onPurchaseResult(e: Event) {
  const d = (e as CustomEvent<PurchaseResultDetail>).detail ?? {};
  if (d.plan === "restore") {
    // PLA-80: newer shells add why a restore found nothing (older shells send only success).
    track("restore_completed", { success: !!d.success, ...(d.success ? {} : { reason: purchaseFailure(d).reason }) });
    return;
  }
  const p = d.plan || lastPurchasePlan;
  if (d.success) { track("purchase_completed", { plan: p }); return; }
  // PLA-80: keep the StoreKit reason / error code / message when the shell sends them.
  const f = purchaseFailure(d);
  track("purchase_failed", {
    plan: p,
    reason: f.reason,
    cancelled: f.cancelled,
    products_loaded: f.products_loaded,
    ...(f.error_code !== undefined ? { error_code: f.error_code } : {}),
    ...(f.error_message !== undefined ? { error_message: f.error_message } : {}),
  });
}

/** EXP-01: tag a coach who saw the save nudge (super property on every later event + person property). */
export function tagExperiment(key: string, value: string) {
  try { if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("pb-track", { detail: { event: "$experiment_tag", props: { [key]: value } } })); } catch { /* ignore */ }
  run(p => {
    p.register({ [key]: value });
    p.setPersonProperties?.({ [key]: value });
  });
}
