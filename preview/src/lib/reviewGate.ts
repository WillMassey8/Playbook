/**
 * PLA-38b — engagement gate for the "Loving PlaySave?" review prompt.
 *
 * Why: on Dec 27 a new coach finished the tour and got the review prompt 1 s
 * later, in their first session, after a single save.
 *
 * New rules (all must pass, on top of the existing cooldowns / screen checks):
 *  - Never in the same app session in which the tour was finished or skipped,
 *    and never within 10 minutes of the tour finishing.
 *  - Never in the coach's first app session.
 *  - Eligible: session 2+ with at least 2 saves in total, OR 4+ saves in total
 *    while in a session other than the tour session.
 *  - Only within 7 days of the coach's first open (replaces the 24 h window).
 *
 * App session: counted in localStorage. A new session starts on every cold
 * open (fresh page / app launch) and when the app comes back after 30+ minutes
 * in the background.
 *
 * Saves: counted locally on every successful save (pb-free-saved), and raised
 * to the server's free-tier save count (get_free_usage → saves, the same
 * unique-save count the free tier uses) whenever that is higher.
 */
import { FREE_SAVED_EVENT, FREE_USAGE_EVENT, fetchFreeUsage, type FreeUsage } from "./freeLimit";

export const REVIEW_GATE_KEY = "pb.reviewGate.v1";
export const TOUR_DONE_KEY = "playbook.tourDone.v1";
export const SESSION_GAP_MS = 30 * 60 * 1000;
export const TOUR_QUIET_MS = 10 * 60 * 1000;
export const REVIEW_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const MIN_SAVES_SESSION_2 = 2;
export const MIN_SAVES_ANY_SESSION = 4;

export type ReviewGateState = {
  /** App sessions so far on this device (1 = first session). */
  sessions: number;
  /** Last time the app was open / active. */
  lastSeenAt: number;
  /** When the app went to the background (null while in the foreground). */
  hiddenAt?: number | null;
  /** First time this device opened the app with this code (first open). */
  firstOpenAt: number;
  /** Successful saves seen on this device. */
  saves: number;
  /** Highest save count reported by the free-tier usage counter. */
  serverSaves?: number;
  /** When the tour was finished or skipped (observed on this device). */
  tourDoneAt?: number;
  /** Session number in which the tour was finished or skipped. */
  tourSession?: number;
};

function read(): ReviewGateState | null {
  try { const raw = localStorage.getItem(REVIEW_GATE_KEY); return raw ? (JSON.parse(raw) as ReviewGateState) : null; } catch { return null; }
}
function write(s: ReviewGateState) {
  try { localStorage.setItem(REVIEW_GATE_KEY, JSON.stringify(s)); } catch { /* private mode */ }
}
function tourDoneNow(): boolean {
  try { return localStorage.getItem(TOUR_DONE_KEY) === "1"; } catch { return false; }
}

let booted = false;
let tourDoneSeen = false;

function noteTourDone(s: ReviewGateState, now: number) {
  if (s.tourDoneAt == null) { s.tourDoneAt = now; s.tourSession = s.sessions; }
}

/** Cold open: runs once per page load. */
export function bootReviewGate(now = Date.now()): ReviewGateState {
  const prev = read();
  let s: ReviewGateState;
  if (!prev || typeof prev.sessions !== "number") {
    s = { sessions: 1, lastSeenAt: now, hiddenAt: null, firstOpenAt: now, saves: 0 };
    // Upgrading coaches who already finished the tour before this code existed:
    // we don't know when, so treat it as long ago (never as "this session").
    if (tourDoneNow()) { s.tourDoneAt = 0; s.tourSession = 0; }
  } else {
    s = { ...prev, sessions: prev.sessions + 1, lastSeenAt: now, hiddenAt: null };
    if (typeof s.firstOpenAt !== "number") s.firstOpenAt = now;
    if (typeof s.saves !== "number") s.saves = 0;
  }
  tourDoneSeen = tourDoneNow();
  write(s);
  booted = true;
  return s;
}

function ensure(): ReviewGateState {
  if (!booted) return bootReviewGate();
  return read() ?? bootReviewGate();
}

export function readReviewGate(): ReviewGateState { return ensure(); }

/** Tour finished/skipped check, also catches the flag being set without an event. */
function syncTour(s: ReviewGateState, now: number) {
  const done = tourDoneNow();
  if (done && !tourDoneSeen) { tourDoneSeen = true; noteTourDone(s, now); }
  if (!done) tourDoneSeen = false;
}

export function noteSave(now = Date.now()) {
  const s = ensure();
  syncTour(s, now);
  s.saves = (s.saves ?? 0) + 1;
  s.lastSeenAt = now;
  write(s);
}

export function noteServerSaves(n: number) {
  if (!Number.isFinite(n) || n < 0) return;
  const s = ensure();
  if ((s.serverSaves ?? 0) < n) { s.serverSaves = n; write(s); }
}

export function totalSaves(s: ReviewGateState = ensure()): number {
  return Math.max(s.saves ?? 0, s.serverSaves ?? 0);
}

function onHidden(now = Date.now()) {
  const s = ensure();
  s.hiddenAt = now;
  s.lastSeenAt = now;
  write(s);
}
function onVisible(now = Date.now()) {
  const s = ensure();
  const away = s.hiddenAt ?? null;
  if (away != null && now - away >= SESSION_GAP_MS) s.sessions += 1;
  s.hiddenAt = null;
  s.lastSeenAt = now;
  syncTour(s, now);
  write(s);
}

let installed = false;
/** Start session tracking + save counting. Safe to call more than once. */
export function installReviewGate() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  bootReviewGate();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") onHidden(); else onVisible();
  });
  window.addEventListener("pagehide", () => onHidden());
  window.addEventListener("pageshow", (e) => { if ((e as PageTransitionEvent).persisted) onVisible(); });
  window.addEventListener(FREE_SAVED_EVENT, () => noteSave());
  window.addEventListener(FREE_USAGE_EVENT, (e) => {
    const u = (e as CustomEvent<FreeUsage>).detail;
    if (u && typeof u.saves === "number") noteServerSaves(u.saves);
  });
  // Tour finished / skipped in this session.
  window.setInterval(() => {
    const s = read();
    if (!s) return;
    const before = s.tourDoneAt;
    syncTour(s, Date.now());
    if (s.tourDoneAt !== before) write(s);
  }, 500);
}

export type ReviewGateResult = {
  ok: boolean;
  /** Why it was allowed / blocked, with session number and save count. */
  reason: string;
  session: number;
  saves: number;
};

/**
 * Engagement check. `accountCreatedAt` (ms) is used as the first open when it is
 * earlier than this device's first open, so an older account never gets a fresh window.
 */
export function evaluateReviewGate(accountCreatedAt?: number | null, now = Date.now(), minSaves = MIN_SAVES_SESSION_2): ReviewGateResult {
  const s = ensure();
  syncTour(s, now);
  write(s);
  const session = s.sessions;
  const saves = totalSaves(s);
  const tag = `session=${session};saves=${saves}`;
  const res = (ok: boolean, why: string): ReviewGateResult => ({ ok, reason: `${why};${tag}`, session, saves });

  let firstOpen = s.firstOpenAt;
  if (accountCreatedAt != null && Number.isFinite(accountCreatedAt) && accountCreatedAt < firstOpen) firstOpen = accountCreatedAt;
  if (now - firstOpen >= REVIEW_WINDOW_MS) return res(false, "outside_7_day_window");

  if (s.tourSession != null && s.tourSession === session) return res(false, "tour_session");
  if (s.tourDoneAt != null && s.tourDoneAt > 0 && now - s.tourDoneAt < TOUR_QUIET_MS) return res(false, "within_10_min_of_tour");
  if (session < 2) return res(false, "first_session");

  // PLA-38c: the A/B variant may require 3 saves instead of 2.
  const need = Math.max(MIN_SAVES_SESSION_2, minSaves);
  if (session >= 2 && saves >= need) return res(true, need === MIN_SAVES_SESSION_2 ? "session2_plus_2_saves" : `session2_plus_${need}_saves`);
  if (saves >= MIN_SAVES_ANY_SESSION) return res(true, "4_saves_outside_tour_session");
  return res(false, "not_enough_saves");
}

/** Refresh the server save count before deciding (best effort, short timeout). */
export async function refreshServerSaves(timeoutMs = 1500): Promise<void> {
  try {
    const u = await Promise.race([
      fetchFreeUsage(),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (u && typeof u.saves === "number") noteServerSaves(u.saves);
  } catch { /* offline: local count is used */ }
}
