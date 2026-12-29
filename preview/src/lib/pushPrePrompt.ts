/**
 * PLA-66 — push permission pre-prompt: A/B variants, timing, gating, token save, open attribution.
 *
 * Root cause (Dec 28): the web app only ever asked iOS for notification permission from
 * Profile → Notifications → "Turn on". Nothing asked coaches on its own, so only the one
 * coach who found that row has a device token. This module decides WHEN to show a
 * Duolingo-style pre-permission screen, and only calls the iOS prompt after the coach taps Yes.
 *
 * A/B (Will, Dec 28: every feature runs as an A/B test). Flag key: "playsave-push-preprompt".
 * Assignment is a stable local hash of the coach's user id (same coach → same variant on every
 * open, works inside the WKWebView even when PostHog flags aren't loaded). If PostHog returns a
 * variant for the flag, that wins. Every event carries { variant, flag }.
 *   A  first_save      — after the coach's 1st save
 *   B  second_session  — on the coach's 2nd session (new session = 30+ min away)
 *   C  second_save     — after the coach's 2nd save
 */
import { supabase } from "./supabase";
import { NativeBridge } from "./nativeBridge";
import { track } from "./analytics";
import { FREE_SAVED_EVENT } from "./freeLimit";
import { onPushStatus, type PushStatus } from "./push";

export const PUSH_FLAG_KEY = "playsave-push-preprompt";
export type PushVariant = "A" | "B" | "C";
export const PUSH_VARIANTS: PushVariant[] = ["A", "B", "C"];
export type PushTiming = "first_save" | "second_session" | "second_save";
export const VARIANT_TIMING: Record<PushVariant, PushTiming> = { A: "first_save", B: "second_session", C: "second_save" };

/** Copy per variant (v2, Will Dec 28 1:07 PM: about coaches and plays, not the feed; no "Not now").
 *  Layout stays Duolingo's notification warm-up (ScreensDesign flow 114989, screens 374500/374501).
 *  One button only, labeled CONTINUE: Apple's HIG (Privacy > Requesting permission) says a custom
 *  screen before a permission alert should have a single button titled "Continue" or "Next", and no
 *  way to leave without seeing the system alert. Coaches who don't want alerts tap "Don't Allow"
 *  on Apple's own prompt. Evidence of the one-Continue pattern: CountIt screen 362123 (flow 112568),
 *  nomadtable screen 294371 (flow 69846), OnPhone screen 278594 (flow 71134).
 *  Wording modeled on "Get notified when ..." from CountIt 362123, nomadtable 294371 and Paired 250360. */
// v3 (Will, Dec 28): staff wording only for a coach who belongs to a staff with at least one other coach.
export const VARIANT_COPY: Record<PushVariant, { bubble: string; cta: string }> = {
  A: { bubble: "Want to know when a coach on your staff adds a play to the staff Playbook? Turn on notifications and we'll tell you.", cta: "CONTINUE" },
  B: { bubble: "Welcome back! Get notified when a coach on your staff adds a play to the staff Playbook.", cta: "CONTINUE" },
  C: { bubble: "Nice saves! Get notified when your staff adds plays to the staff Playbook.", cta: "CONTINUE" },
};

export const NO_STAFF_COPY: Record<PushVariant, { bubble: string; cta: string }> = {
  A: { bubble: "Want to keep building your Playbook? Turn on notifications for reminders to save plays.", cta: "CONTINUE" },
  B: { bubble: "Welcome back! Turn on notifications and we'll remind you to save plays to your Playbook.", cta: "CONTINUE" },
  C: { bubble: "Nice saves! Turn on notifications to get reminders to add more plays to your Playbook.", cta: "CONTINUE" },
};

export function prePromptCopy(variant: PushVariant, hasStaff: boolean) {
  return (hasStaff ? VARIANT_COPY : NO_STAFF_COPY)[variant];
}

export const PUSH_STATE_KEY = "pb.pushPre.v1";
export const PUSH_PENDING_TOKEN_KEY = "pb.pushPendingToken.v1";
export const PUSH_OPEN_KEY = "pb.pushOpen.v1";
export const SESSION_GAP_MS = 30 * 60 * 1000;
export const PREPROMPT_DELAY_MS = 1200;

export type PushPreState = {
  sessions?: number;
  lastSeenAt?: number;
  saves?: number;
  /** "yes" = tapped Continue (went on to Apple's prompt). "no" only exists on devices that tapped the old "Not now". */
  outcome?: "yes" | "no";
  outcomeAt?: number;
  shownAt?: number;
  variant?: PushVariant;
};

function readJSON<T>(key: string): T | null {
  try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : null; } catch { return null; }
}
function writeJSON(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ }
}
export function readPushState(): PushPreState { return readJSON<PushPreState>(PUSH_STATE_KEY) ?? {}; }
export function writePushState(s: PushPreState) { writeJSON(PUSH_STATE_KEY, s); }

/** FNV-1a 32-bit → stable bucket. */
export function stableBucket(id: string, buckets: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h % buckets;
}

let flagVariant: PushVariant | null = null;
function asVariant(v: unknown): PushVariant | null {
  const s = String(v ?? "").toUpperCase();
  return s === "A" || s === "B" || s === "C" ? (s as PushVariant) : null;
}
/** QA override: ?pushVariant=A|B|C (testing only). */
export function readForcedVariant(): PushVariant | null {
  try { return asVariant(new URLSearchParams(window.location.search).get("pushVariant")); } catch { return null; }
}
export function setFlagVariant(v: unknown) { flagVariant = asVariant(v); }

export function assignVariant(userId: string | null | undefined): PushVariant {
  const forced = readForcedVariant();
  if (forced) return forced;
  if (flagVariant) return flagVariant;
  let id = userId || "";
  if (!id) {
    try {
      id = localStorage.getItem("pb.pushDeviceId.v1") || "";
      if (!id) { id = crypto.randomUUID(); localStorage.setItem("pb.pushDeviceId.v1", id); }
    } catch { id = "anon"; }
  }
  return PUSH_VARIANTS[stableBucket(PUSH_FLAG_KEY + ":" + id, PUSH_VARIANTS.length)];
}

export function trackPush(event: string, variant: string | undefined, props?: Record<string, unknown>) {
  const staff = event.startsWith("push_preprompt") ? { has_staff: props?.has_staff === true } : {};
  track(event, { variant: variant ?? "unknown", flag: PUSH_FLAG_KEY, ...(props ?? {}), ...staff });
}

/** Count this app open as a session when the coach was away 30+ minutes (or first ever open). */
export function noteSession(now = Date.now()): PushPreState {
  const s = readPushState();
  if (!s.lastSeenAt || now - s.lastSeenAt >= SESSION_GAP_MS) s.sessions = (s.sessions ?? 0) + 1;
  s.lastSeenAt = now;
  writePushState(s);
  return s;
}
/** Tell the server the coach opened the app, so return reminders stop once they come back. No-op until the draft migration adds touch_last_active. */
let lastTouchSent = 0;
export function reportActive(now = Date.now()) {
  if (now - lastTouchSent < 10 * 60 * 1000) return;
  lastTouchSent = now;
  void supabase.auth.getSession().then(({ data }) => {
    if (!data.session) return;
    return supabase.rpc("touch_last_active").then(() => {}, () => {});
  }).catch(() => {});
}

export function touchSeen(now = Date.now()) {
  const s = readPushState(); s.lastSeenAt = now; writePushState(s);
}
export function noteSave(): PushPreState {
  const s = readPushState(); s.saves = (s.saves ?? 0) + 1; writePushState(s); return s;
}

export function timingReached(variant: PushVariant, s: PushPreState): boolean {
  const t = VARIANT_TIMING[variant];
  if (t === "first_save") return (s.saves ?? 0) >= 1;
  if (t === "second_save") return (s.saves ?? 0) >= 2;
  return (s.sessions ?? 0) >= 2;
}

/** Surfaces the pre-prompt must never cover: tour, paywall, sign-in, school/level step, review prompt, sheets. */
export const PUSH_BLOCKING_SELECTOR = [
  '[data-testid="onboarding"]',
  '[data-testid^="qs-"]',
  '[data-testid="limit-paywall"]',
  '[data-testid="upgrade-sheet"]',
  '[data-testid="welcome-aboard"]',
  '[data-testid="first-run-tour"]',
  '[data-testid^="tour-"]',
  '[data-testid="post-tour-school-onboarding"]',
  '[data-testid="post-tour-level-screen"]',
  '[data-testid^="school-"]',
  '[data-testid="review-prompt"]',
  '[data-testid="picker-row"]',
  '[data-testid="share-sheet"]',
  '[data-testid="clip-share-sheet"]',
  '[data-testid="auth-sheet"]',
  '[data-testid="auth-landing"]',
  '[data-testid="signin-sheet"]',
  '[data-testid="signup-gate"]',
  '[data-testid="toast"]',
  '[role="dialog"][aria-modal="true"]',
  '[role="alertdialog"]',
].join(", ");

function visible(el: Element): boolean {
  const r = (el as HTMLElement).getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const cs = getComputedStyle(el as HTMLElement);
  return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity || "1") > 0.05;
}

export function pushScreenBlock(): string | null {
  if (typeof document === "undefined") return "no_document";
  if (document.visibilityState === "hidden") return "hidden";
  const ae = document.activeElement as HTMLElement | null;
  if (ae && (ae.tagName === "TEXTAREA" || ae.tagName === "INPUT" || ae.isContentEditable)) return "typing";
  for (const el of Array.from(document.querySelectorAll(PUSH_BLOCKING_SELECTOR))) {
    if (el.closest('[data-testid="push-preprompt"]')) continue;
    if (visible(el)) return "blocked:" + (el.getAttribute("data-testid") ?? el.getAttribute("role") ?? "?");
  }
  const host = document.getElementById("pb-sheet-host");
  if (host && Array.from(host.children).some(visible)) return "blocked:sheet";
  return null;
}

/** Why the pre-prompt can't show (null = ok). */
export function eligibility(variant: PushVariant, status: PushStatus, signedIn: boolean): string | null {
  const s = readPushState();
  if (!signedIn) return "signed_out";
  if (status === "unavailable") return "no_native_push";
  if (status === "authorized" || status === "provisional") return "already_authorized";
  if (status === "denied") return "already_denied";
  if (s.outcome) return "answered_" + s.outcome;
  if (!timingReached(variant, s)) return "timing_not_reached";
  return pushScreenBlock();
}

export function requestOsPermission() {
  if (NativeBridge.available) NativeBridge.requestPush();
}

// ─── Token save (with signed-out stash) ──────────────────────────────────────

let lastSavedToken: string | null = null;
export async function saveDeviceToken(token: string, environment: string, source = "native"): Promise<boolean> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) {
    // Old code dropped the token here. Keep it and register right after sign-in.
    writeJSON(PUSH_PENDING_TOKEN_KEY, { token, environment });
    return false;
  }
  const { error } = await supabase.rpc("register_device_token", { p_token: token, p_environment: environment });
  const variant = readPushState().variant ?? assignVariant(data.session.user?.id);
  if (error) { trackPush("token_save_failed", variant, { source, reason: String(error.message ?? "").slice(0, 80) }); return false; }
  try { localStorage.removeItem(PUSH_PENDING_TOKEN_KEY); } catch { /* ignore */ }
  if (lastSavedToken !== token) {
    lastSavedToken = token;
    trackPush("token_saved", variant, { source, environment });
  }
  return true;
}

export async function flushPendingToken() {
  const p = readJSON<{ token: string; environment: string }>(PUSH_PENDING_TOKEN_KEY);
  if (p?.token) await saveDeviceToken(p.token, p.environment ?? "production", "pending_after_signin");
}

// ─── OS permission result tracking ───────────────────────────────────────────

let awaitingOs = false;
export function markAwaitingOs() { awaitingOs = true; }
export function installOsResultTracking() {
  return onPushStatus((status) => {
    if (!awaitingOs) return;
    const variant = readPushState().variant;
    if (status === "authorized" || status === "provisional") { awaitingOs = false; trackPush("os_permission_granted", variant, { status }); }
    else if (status === "denied") { awaitingOs = false; trackPush("os_permission_denied", variant, { status }); }
  });
}

// ─── Push opens ──────────────────────────────────────────────────────────────

type PushOpen = { kind?: string; variant?: string; day?: string; has_staff?: boolean; at: number; savedTracked?: boolean };

/** Pull push attribution out of a playsave:// or https link: ?pk=<kind>&pv=<variant>&pd=<day>. */
export function parsePushOpen(href: string | null | undefined): Omit<PushOpen, "at"> | null {
  if (!href) return null;
  try {
    const q = href.includes("?") ? href.slice(href.indexOf("?") + 1) : "";
    const p = new URLSearchParams(q);
    const kind = p.get("pk") ?? p.get("push_kind");
    if (!kind && !p.get("pv")) return null;
    const hs = p.get("phs");
    return { kind: kind ?? undefined, variant: p.get("pv") ?? undefined, day: p.get("pd") ?? undefined,
      ...(hs === "1" || hs === "0" ? { has_staff: hs === "1" } : {}) };
  } catch { return null; }
}

export function recordPushOpen(info: Omit<PushOpen, "at">, via: string) {
  if (info.kind === "highlight") return; // lib/playHighlight.ts records highlight opens with the clip id
  const variant = info.variant ?? readPushState().variant;
  writeJSON(PUSH_OPEN_KEY, { ...info, variant, at: Date.now() } satisfies PushOpen);
  trackPush("push_opened", variant, { kind: info.kind ?? "unknown", day: info.day ?? null, via,
    ...(typeof info.has_staff === "boolean" ? { has_staff: info.has_staff } : {}) });
}

export function noteSaveAfterPushOpen() {
  const o = readJSON<PushOpen>(PUSH_OPEN_KEY);
  if (!o || o.savedTracked) return;
  if (Date.now() - o.at > 24 * 60 * 60 * 1000) return;
  o.savedTracked = true;
  writeJSON(PUSH_OPEN_KEY, o);
  trackPush("save_after_push_open", o.variant, { kind: o.kind ?? "unknown", day: o.day ?? null, minutes_since_open: Math.round((Date.now() - o.at) / 60000),
    ...(typeof o.has_staff === "boolean" ? { has_staff: o.has_staff } : {}) });
}

export function installPushOpenTracking() {
  const check = (href: string | undefined, via: string) => { const p = parsePushOpen(href); if (p) recordPushOpen(p, via); };
  try {
    const w = window as unknown as { __pbPendingDeepLink?: string };
    check(w.__pbPendingDeepLink, "pending_deep_link");
    check(window.location.href, "url");
  } catch { /* ignore */ }
  window.addEventListener("pb-deep-link", (e) => check((e as CustomEvent).detail?.href, "deep_link"));
  // Native patch PLA-66 forwards the tapped notification's payload as pb-push-opened.
  window.addEventListener("pb-push-opened", (e) => {
    const d = (e as CustomEvent).detail ?? {};
    const hs = typeof d.has_staff === "boolean" ? d.has_staff : d.phs === "1" || d.phs === "0" ? d.phs === "1" : undefined;
    recordPushOpen({ kind: d.kind ?? d.pk, variant: d.variant ?? d.pv, day: d.day != null ? String(d.day) : d.pd,
      ...(hs !== undefined ? { has_staff: hs } : {}) }, "native_event");
  });
}

export { FREE_SAVED_EVENT };
