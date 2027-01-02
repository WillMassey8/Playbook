/**
 * PLA-79 — A/B test: a "send PlaySave to the coaches you work with" step at the end of the
 * post-tour onboarding (after "What level do you coach?" and the school step).
 *
 * Flag key: playsave-staff-invite-step-ab (PostHog project 795982). STAGED: the flag is not created /
 * not enabled, so every coach stays on the control until Will approves turning it on.
 *
 *   control  no step: the post-tour level/school onboarding ends exactly as it does today.
 *   variant  one more screen, copied from Slack's onboarding invite step ("Who else is on the … team?",
 *            "Share a Link", "Skip"): headline, one "Share invite" button that opens the native share
 *            sheet prefilled with the invite, and Skip. The share sheet is NOT opened automatically:
 *            iOS/WebKit only opens it from a direct tap, and popping it unasked reads as spam.
 *
 * Assignment is sticky per device (random device id, like the signup gate and tour Save step tests).
 * A disabled/missing flag, or payload {"rollback": true}, puts everyone on the control.
 * QA override: ?staff_invite=control|variant (kept for the browser session).
 */
import { POSTHOG_HOST, POSTHOG_KEY, tagExperiment, track } from "./analytics";

export const STAFF_INVITE_FLAG_KEY = "playsave-staff-invite-step-ab";
export type StaffInviteVariant = "control" | "variant";

const QA_KEY = "pb.staffInvite.qa";
const DEVICE_KEY = "pb.staffInvite.device.v1";
const ASSIGN_KEY = "pb.staffInvite.assignment.v1";
const INACTIVE_KEY = "pb.staffInvite.inactive.v1";

let memAssignment: StaffInviteVariant | null = null;
let memDevice: string | null = null;
let memInactive = true; // until the flag answers, stay on the control
let pending: Promise<void> | null = null;
let started = false;
let exposed = false;

function asVariant(v: unknown): StaffInviteVariant | null {
  const s = String(v ?? "").toLowerCase();
  if (s === "control" || s === "a") return "control";
  if (s === "variant" || s === "b") return "variant";
  return null;
}
function lsGet(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k: string, v: string | null) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* memory only */ } }
function readAssignment(): StaffInviteVariant | null {
  return asVariant(lsGet(ASSIGN_KEY)) ?? memAssignment;
}
function saveAssignment(a: StaffInviteVariant) { memAssignment = a; lsSet(ASSIGN_KEY, a); }
function isInactive(): boolean { try { const v = localStorage.getItem(INACTIVE_KEY); return v === null ? memInactive : v === "1"; } catch { return memInactive; } }
function setInactive(v: boolean) { memInactive = v; lsSet(INACTIVE_KEY, v ? "1" : null); }
function deviceId(): string {
  const saved = lsGet(DEVICE_KEY) ?? memDevice;
  if (saved) return saved;
  const id = "playsave-device-" + (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Date.now().toString(36) + "-" + Math.random().toString(36).slice(2));
  memDevice = id;
  lsSet(DEVICE_KEY, id);
  return id;
}
function override(): StaffInviteVariant | null {
  try {
    const q = asVariant(new URLSearchParams(window.location.search).get("staff_invite"));
    if (q) { try { sessionStorage.setItem(QA_KEY, q); } catch { /* ignore */ } return q; }
    return asVariant(sessionStorage.getItem(QA_KEY));
  } catch { return null; }
}

function refreshFlag(): Promise<void> {
  if (pending) return pending;
  pending = (async () => {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetch(`${POSTHOG_HOST}/flags/?v=2`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "omit",
        cache: "no-store",
        signal: ctrl.signal,
        body: JSON.stringify({ api_key: POSTHOG_KEY, distinct_id: deviceId(), geoip_disable: true }),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (!data?.flags) return;
      const flag = data.flags[STAFF_INVITE_FLAG_KEY];
      if (!flag && data.errorsWhileComputingFlags) return;
      let payload = flag?.metadata?.payload ?? null;
      if (typeof payload === "string") { try { payload = JSON.parse(payload); } catch { payload = null; } }
      const remote = flag?.enabled ? asVariant(flag.variant) : null;
      if (!remote || payload?.rollback === true) { setInactive(true); return; }
      setInactive(false);
      if (readAssignment()) return; // sticky per device
      saveAssignment(remote);
    } catch {
      // Offline or blocked: keep any stored assignment; otherwise the control.
    } finally {
      window.clearTimeout(timer);
    }
  })().finally(() => { pending = null; });
  return pending;
}

/** Starts fetching the flag at app boot so the answer is in before the post-tour onboarding ends. */
export function initStaffInviteExperiment() {
  try {
    if (started || typeof window === "undefined") return;
    started = true;
    if (override()) return;
    void refreshFlag();
  } catch { /* ignore */ }
}

function source(): "qa_override" | "posthog" | "default" {
  if (override()) return "qa_override";
  const a = readAssignment();
  if ((a === "control" || a === "variant") && !isInactive()) return "posthog";
  return "default";
}

export function getStaffInviteVariant(): StaffInviteVariant {
  try {
    const qa = override();
    if (qa) return qa;
    const a = readAssignment();
    if (a === "variant" && !isInactive()) return "variant";
  } catch { /* ignore */ }
  return "control";
}

export function staffInviteProps() {
  const src = source();
  return {
    variant: getStaffInviteVariant(),
    flag: STAFF_INVITE_FLAG_KEY,
    staff_invite_source: src,
    staff_invite_enrolled: src === "posthog",
    qa_override: src === "qa_override",
  };
}

type Props = Record<string, string | number | boolean | null>;
function emit(event: string, props?: Props) {
  try { track(event, { ...staffInviteProps(), ...(props ?? {}) }); } catch { /* analytics optional */ }
}

/**
 * Called for BOTH arms when a new coach finishes the post-tour level/school onboarding, i.e. the
 * point where the invite step would appear. This is the common starting point of the test, so the
 * control arm is counted too. Fires once per page load.
 */
export function exposeStaffInviteStep(props?: Props) {
  try {
    if (exposed) return;
    exposed = true;
    if (source() === "posthog") { try { tagExperiment(STAFF_INVITE_FLAG_KEY, getStaffInviteVariant()); } catch { /* ignore */ } }
    emit("staff_invite_step_shown", props);
  } catch { /* ignore */ }
}

export function trackStaffInvite(
  event: "staff_invite_share_tapped" | "staff_invite_share_completed" | "staff_invite_share_cancelled" | "staff_invite_skipped" | "staff_invite_continued",
  props?: Props,
) { emit(event, props); }

// ── The invite itself ─────────────────────────────────────────────────────────
export const STAFF_INVITE_APP_STORE = "https://apps.apple.com/app/id6787467307";
export const STAFF_INVITE_PLAY_STORE = "https://play.google.com/store/apps/details?id=com.wymas.playbook";
export const STAFF_INVITE_TEXT =
  "I'm using PlaySave to save football plays and keep them in one playbook. Get it here:\n" +
  "iPhone: " + STAFF_INVITE_APP_STORE + "\n" +
  "Android: " + STAFF_INVITE_PLAY_STORE;

type ShellWindow = Window & {
  webkit?: { messageHandlers?: { playbook?: { postMessage: (m: Record<string, unknown>) => void } } };
};

/**
 * Opens the native share sheet with the invite text (both store links inside the text).
 * 1. navigator.share({ text }) — works in the iOS WKWebView shell and mobile browsers, and carries text.
 * 2. Fallback, native bridge { type: "share" } (the app's existing share path): Android puts the title
 *    in the shared text; the iOS shell shares the URL only, so the App Store link goes out.
 * Must be called straight from a tap (user activation).
 */
export async function shareStaffInvite(): Promise<{ result: "shared" | "cancelled" | "unavailable"; via: string }> {
  const w = window as ShellWindow;
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share({ text: STAFF_INVITE_TEXT });
      return { result: "shared", via: "navigator.share" };
    } catch (e) {
      if ((e as DOMException)?.name === "AbortError") return { result: "cancelled", via: "navigator.share" };
      // NotAllowedError or unsupported data: fall through to the bridge.
    }
  }
  if (w.webkit?.messageHandlers?.playbook) {
    return await new Promise(resolve => {
      let done = false;
      const finish = (r: "shared" | "cancelled") => {
        if (done) return;
        done = true;
        window.removeEventListener("pb-share-result", onResult as EventListener);
        window.clearTimeout(timer);
        resolve({ result: r, via: "native_bridge" });
      };
      const onResult = (e: Event) =>
        finish((e as CustomEvent<{ completed?: boolean }>).detail?.completed ? "shared" : "cancelled");
      const timer = window.setTimeout(() => finish("cancelled"), 10 * 60 * 1000);
      window.addEventListener("pb-share-result", onResult as EventListener);
      w.webkit!.messageHandlers!.playbook!.postMessage({ type: "share", url: STAFF_INVITE_APP_STORE, title: STAFF_INVITE_TEXT });
    });
  }
  return { result: "unavailable", via: "none" };
}
