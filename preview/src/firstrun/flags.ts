/** One-time flags for PLA-32 (welcome pop-up + first-run tour). */
const TOUR_DONE = "playbook.tourDone.v1";
const TOUR_PENDING = "playbook.tourPending.v1";

function get(k: string) { try { return localStorage.getItem(k); } catch { return null; } }
function set(k: string, v: string | null) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private mode */ } }

/** True when ?tour=1 is in the URL (QA / support can replay the tour). */
function forced(): boolean {
  try { return new URLSearchParams(window.location.search).get("tour") === "1"; } catch { return false; }
}
export function tourDone(): boolean { return !forced() && get(TOUR_DONE) === "1"; }
/** The tour is for coaches who just finished onboarding (new accounts), not
 *  coaches who already use the app. Set when Quick start finishes. */
/** Called when a coach finishes Quick start (any exit: Pro purchase/restore, promo
 *  redemption, or the free-plan X on the onboarding paywall). This is a fresh
 *  onboarding, so the first-run tour is armed even if an earlier tour on this
 *  device was already finished or skipped (tourDone is per device and survives
 *  sign-out / delete account / reinstall-from-TestFlight storage). */
export function markTourPending() { set(TOUR_DONE, null); set(TOUR_PENDING, "1"); }
export function tourPending(): boolean { return forced() || (get(TOUR_PENDING) === "1" && get(TOUR_DONE) !== "1"); }
export function markTourDone() { set(TOUR_DONE, "1"); set(TOUR_PENDING, null); }

const SCHOOL_ONB_DONE = "playbook.schoolOnboardingDone.v1";
const COACH_LEVEL_KEY = "playbook.coachLevel.v1";

export function schoolOnboardingDone(): boolean { return get(SCHOOL_ONB_DONE) === "1"; }
export function markSchoolOnboardingDone() { set(SCHOOL_ONB_DONE, "1"); }
export function getSavedCoachLevel(): string | null { return get(COACH_LEVEL_KEY); }
export function saveCoachLevel(level: string) { set(COACH_LEVEL_KEY, level); }
