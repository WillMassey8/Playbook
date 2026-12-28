/**
 * PLA-38 — day-1 "Enjoying PlaySave?" review prompt: trigger rules + prompt state.
 *
 * Trigger: on the coach's first day (within 24 h of the account being created),
 * ~900 ms after a real action finishes — saving a play to the Playbook
 * (pb-free-saved, fired by ingestPlayToAccount) or sharing a play
 * (pb-coach-shared, fired by recordFreeShare) — and never while onboarding, a
 * paywall, the "You're in" pop-up, the 5-step welcome tour, a save/share sheet,
 * or the keyboard is open.
 *
 * Re-ask: answered Yes or No → not again for 90 days. Closed without answering
 * → not again for 7 days. State lives in localStorage (instant) and is mirrored
 * to public.app_review_feedback so it follows the coach to another device.
 */
import { supabase } from "./supabase";
import { FREE_SAVED_EVENT, recordFreeShare as recordShareBase } from "./freeLimit";
import { NativeBridge, shellCan } from "./nativeBridge";
import { track } from "./analytics";

export const REVIEW_STATE_KEY = "pb.reviewPrompt.v1";
export const REVIEW_FIRST_USE_KEY = "pb.reviewFirstUse.v1";
export const COACH_SHARED_EVENT = "pb-coach-shared";
export const REVIEW_DELAY_MS = 900;
export const DAY_ONE_MS = 24 * 60 * 60 * 1000;
/** PLA-38b: the prompt may appear within 7 days of the coach's first open. */
export const REVIEW_WINDOW_MS = 7 * DAY_ONE_MS;
export const ANSWERED_COOLDOWN_MS = 90 * DAY_ONE_MS;
export const DISMISSED_COOLDOWN_MS = 7 * DAY_ONE_MS;
export const APP_STORE_ID = "6787467307";

export type ReviewOutcome = "yes" | "no" | "dismissed";
export type ReviewAction = "save" | "share";
export type ReviewState = {
  /** When the prompt was last on screen. */
  shownAt?: number;
  outcome?: ReviewOutcome;
  outcomeAt?: number;
  /** Set when the prompt was on screen and the app closed before an answer. */
  pending?: boolean;
  trigger?: ReviewAction;
};

type SessionLike = { user?: { id?: string; created_at?: string } } | null | undefined;

function readJSON<T>(key: string): T | null {
  try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : null; } catch { return null; }
}
function writeJSON(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ }
}

export function readReviewState(): ReviewState {
  return readJSON<ReviewState>(REVIEW_STATE_KEY) ?? {};
}
export function writeReviewState(s: ReviewState) { writeJSON(REVIEW_STATE_KEY, s); }

/**
 * A share of a clip completed. Same as freeLimit.recordFreeShare, plus the
 * review-prompt signal (only when the share really went out).
 */
export async function recordFreeShare(sourceUrl: string) {
  const r = await recordShareBase(sourceUrl);
  try { window.dispatchEvent(new CustomEvent(COACH_SHARED_EVENT, { detail: { sourceUrl } })); } catch { /* ignore */ }
  return r;
}
export { FREE_SAVED_EVENT };

/** Start of the coach's "day 1": account creation, else the first time this device saw them signed in. */
export function dayOneStart(session: SessionLike, now = Date.now()): number {
  const created = session?.user?.created_at ? Date.parse(session.user.created_at) : NaN;
  if (Number.isFinite(created)) return created;
  const uid = session?.user?.id ?? "anon";
  const map = readJSON<Record<string, number>>(REVIEW_FIRST_USE_KEY) ?? {};
  if (typeof map[uid] === "number") return map[uid];
  map[uid] = now;
  writeJSON(REVIEW_FIRST_USE_KEY, map);
  return now;
}

export function isDayOne(session: SessionLike, now = Date.now()): boolean {
  const start = dayOneStart(session, now);
  return now - start < DAY_ONE_MS && now >= start - 5 * 60 * 1000;
}

/** PLA-38b: within 7 days of first open (account creation, else first seen on this device). */
export function isWithinReviewWindow(session: SessionLike, now = Date.now()): boolean {
  const start = dayOneStart(session, now);
  return now - start < REVIEW_WINDOW_MS && now >= start - 5 * 60 * 1000;
}

/** Cooldown check. Returns null when the prompt may be shown, else why not. */
export function cooldownBlock(state: ReviewState, now = Date.now()): string | null {
  if (!state.outcomeAt || !state.outcome) {
    // Shown but never answered (app closed / reloaded with the prompt open) → treat as dismissed.
    if (state.pending && state.shownAt && now - state.shownAt < DISMISSED_COOLDOWN_MS) return "pending_dismissed";
    return null;
  }
  const wait = state.outcome === "dismissed" ? DISMISSED_COOLDOWN_MS : ANSWERED_COOLDOWN_MS;
  return now - state.outcomeAt < wait ? `cooldown_${state.outcome}` : null;
}

/** Surfaces the prompt must never cover or compete with. */
export const BLOCKING_SELECTOR = [
  '[data-testid="onboarding"]',
  '[data-testid^="qs-"]',
  '[data-testid="qs-paywall"]',
  '[data-testid="limit-paywall"]',
  '[data-testid="upgrade-sheet"]',
  '[data-testid="welcome-aboard"]',
  '[data-testid="first-run-tour"]',
  '[data-testid="picker-row"]',
  '[data-testid="picker-close"]',
  '[data-testid="share-sheet"]',
  '[data-testid="clip-share-sheet"]',
  '[data-testid="auth-sheet"]',
  // "Saved to … · Undo" toast stays up to 5 s; wait for it so it never covers the buttons.
  '[data-testid="toast"]',
  // PLA-38b: post-tour school step, sign-in gate and the save prompt.
  '[data-testid="post-tour-school-onboarding"]',
  '[data-testid="signup-gate"]',
  '[data-testid="save-nudge"]',
  '[role="dialog"][aria-modal="true"]',
  '[role="alertdialog"]',
].join(", ");

function visible(el: Element): boolean {
  const r = (el as HTMLElement).getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const cs = getComputedStyle(el as HTMLElement);
  return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity || "1") > 0.05;
}

/** Why the prompt can't appear right now (null = clear). */
export function screenBlock(): string | null {
  if (typeof document === "undefined") return "no_document";
  if (document.visibilityState === "hidden") return "hidden";
  const ae = document.activeElement as HTMLElement | null;
  if (ae && (ae.tagName === "TEXTAREA" || ae.tagName === "INPUT" || ae.isContentEditable)) return "typing";
  for (const el of Array.from(document.querySelectorAll(BLOCKING_SELECTOR))) {
    if (el.closest('[data-testid="review-prompt"]')) continue;
    if (visible(el)) return `blocked:${el.getAttribute("data-testid") ?? el.getAttribute("role") ?? "?"}`;
  }
  // Any open bottom sheet (save picker, share sheet, …) sits in the sheet host.
  const host = document.getElementById("pb-sheet-host");
  if (host && Array.from(host.children).some(visible)) return "blocked:sheet";
  return null;
}

// ─── Database mirror ─────────────────────────────────────────────────────────

export async function recordReviewOutcome(row: {
  outcome: ReviewOutcome; reasons?: string[]; comment?: string | null; trigger?: ReviewAction | null;
}): Promise<boolean> {
  try {
    const { data } = await supabase.auth.getSession();
    const uid = data.session?.user?.id;
    if (!uid) return false;
    const comment = row.comment?.trim() ? row.comment.trim().slice(0, 1000) : null;
    const { error } = await supabase.from("app_review_feedback").insert({
      user_id: uid,
      outcome: row.outcome,
      reasons: (row.reasons ?? []).slice(0, 12),
      comment,
      trigger_action: row.trigger ?? null,
    });
    return !error;
  } catch { return false; }
}

/** Pull the coach's latest outcome from the account and merge it into local state. */
export async function syncReviewStateFromAccount(): Promise<void> {
  try {
    const { data } = await supabase.auth.getSession();
    if (!data.session) return;
    const { data: rows, error } = await supabase
      .from("app_review_feedback")
      .select("outcome, created_at")
      .order("created_at", { ascending: false })
      .limit(1);
    if (error || !rows?.length) return;
    const remote = rows[0] as { outcome: ReviewOutcome; created_at: string };
    const at = Date.parse(remote.created_at);
    if (!Number.isFinite(at)) return;
    const local = readReviewState();
    if (!local.outcomeAt || at > local.outcomeAt) {
      writeReviewState({ ...local, outcome: remote.outcome, outcomeAt: at, pending: false });
    }
  } catch { /* offline */ }
}

// ─── Apple's review prompt ───────────────────────────────────────────────────

export type ReviewRequestPath = "native_handler" | "native_bridge" | "store_url" | "none";

function isIOS(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

/**
 * Ask iOS for the App Store review prompt.
 *  - Next native build (cap "requestReview"): { type: "requestReview" } on the
 *    "playbook" handler → SKStoreReviewController / AppStore.requestReview in-app.
 *  - A dedicated "requestReview" handler, if a shell ever registers one.
 *  - Live 1.0.1 / 1.0.2 shells have neither: open the App Store write-review page
 *    (itms-apps:// on iPhone, https:// elsewhere).
 */
export function requestStoreReview(): ReviewRequestPath {
  const w = window as unknown as {
    webkit?: { messageHandlers?: Record<string, { postMessage: (m: unknown) => void } | undefined> };
  };
  try {
    if (NativeBridge.available && shellCan("requestReview")) {
      NativeBridge.post({ type: "requestReview" });
      return "native_bridge";
    }
    const direct = w.webkit?.messageHandlers?.requestReview;
    if (direct) { direct.postMessage({}); return "native_handler"; }
  } catch { /* fall through to the store link */ }
  const inShell = NativeBridge.available || isIOS();
  const url = inShell
    ? `itms-apps://itunes.apple.com/app/id${APP_STORE_ID}?action=write-review`
    : `https://apps.apple.com/app/id${APP_STORE_ID}?action=write-review`;
  try {
    if (NativeBridge.available) {
      // The shell opens http(s) links itself; itms-apps goes to the App Store app.
      window.location.href = url;
    } else {
      window.open(url, "_blank", "noopener");
    }
    return "store_url";
  } catch { return "none"; }
}

export function trackReview(event: string, props?: Record<string, string | number | boolean | null>) {
  try { track(event, props); } catch { /* analytics optional */ }
}
