/**
 * PLA-70 — staged A/B/C test of WHEN the sign-up gate appears around a logged-out coach's first save.
 *
 * Root cause this test targets (PostHog, Dec 26–30, 2026, production):
 *  - The sign-up sheet sits in front of the first save. Of the coaches who opened it on Save,
 *    several closed it within 1–3 s (Auckland twice, Johnston once, Wylie once) and left with 0 saves.
 *  - Wylie (Dec 26) signed in with Apple from the tour Save step but no clip_saved followed.
 *  - The sheet promises "this play saves straight to your playbook", but the coach never sees the
 *    play land before being asked for an account.
 *
 * Flag key: playsave-signup-gate-ab (PostHog project 795982). STAGED: the flag is created with a
 * 0% rollout and the app does NOT split traffic locally. Every coach gets arm A (today's flow)
 * unless a QA override is present, so shipping this branch changes nothing for real coaches.
 *
 *   A  gate_before_save   control: logged-out Save opens the sign-up sheet; the play auto-saves after sign-in.
 *   B  save_then_gate     logged-out Save opens the category picker and saves on this device, then the
 *                         "It's in your playbook!" confirmation, then the sign-up sheet to keep it.
 *   C  save_then_confirm  same as B, but no sign-up sheet after the confirmation; the sheet waits until
 *                         the coach opens the Playbook tab (once per session).
 *
 * QA override: ?signup_gate=A|B|C (kept for the browser session).
 */
import { tagExperiment, track } from "./analytics";

export const SIGNUP_GATE_FLAG_KEY = "playsave-signup-gate-ab";
export type SignupGateVariant = "A" | "B" | "C";
export const SIGNUP_GATE_VARIANTS: SignupGateVariant[] = ["A", "B", "C"];
export const SIGNUP_GATE_ARM_NAME: Record<SignupGateVariant, string> = {
  A: "gate_before_save",
  B: "save_then_gate",
  C: "save_then_confirm",
};

const QA_KEY = "pb.signupGateVariant.qa";
const GUEST_SAVES_KEY = "pb.signupGate.guestSaves.v1";
const PLAYBOOK_ASKED_KEY = "pb.signupGate.playbookAsked.v1";

function asVariant(v: unknown): SignupGateVariant | null {
  const s = String(v ?? "").toUpperCase();
  return s === "A" || s === "B" || s === "C" ? (s as SignupGateVariant) : null;
}

export function getSignupGateVariant(): SignupGateVariant {
  try {
    const q = asVariant(new URLSearchParams(window.location.search).get("signup_gate"));
    if (q) { try { sessionStorage.setItem(QA_KEY, q); } catch { /* ignore */ } return q; }
    const qa = asVariant(sessionStorage.getItem(QA_KEY));
    if (qa) return qa;
  } catch { /* ignore */ }
  // Staged at 0%: no local split. Everyone stays on the control arm.
  return "A";
}

export function signupGateProps(extra?: Record<string, unknown>) {
  const v = getSignupGateVariant();
  return { variant: v, arm: SIGNUP_GATE_ARM_NAME[v], flag: SIGNUP_GATE_FLAG_KEY, ...(extra ?? {}) };
}

let tagged = false;
export function tagSignupGateVariant() {
  if (tagged) return;
  tagged = true;
  try { tagExperiment(SIGNUP_GATE_FLAG_KEY, getSignupGateVariant()); } catch { /* analytics optional */ }
}

export function trackSignupGate(event: string, props?: Record<string, unknown>) {
  try { track(event, signupGateProps(props)); } catch { /* analytics optional */ }
}

// ── Guest saves (arms B and C): plays saved on this device before sign-in ──
type GuestSave = { sourceUrl: string; title: string | null; categoryName: string | null };

function readGuest(): GuestSave[] {
  try { const raw = localStorage.getItem(GUEST_SAVES_KEY); return raw ? (JSON.parse(raw) as GuestSave[]) : []; } catch { return []; }
}
function writeGuest(list: GuestSave[]) {
  try { if (list.length) localStorage.setItem(GUEST_SAVES_KEY, JSON.stringify(list)); else localStorage.removeItem(GUEST_SAVES_KEY); } catch { /* ignore */ }
}
export function noteGuestSave(s: GuestSave) {
  const list = readGuest().filter(x => x.sourceUrl !== s.sourceUrl);
  list.push(s);
  writeGuest(list);
}
export function forgetGuestSave(sourceUrl: string) { writeGuest(readGuest().filter(x => x.sourceUrl !== sourceUrl)); }
export function guestSaves(): GuestSave[] { return readGuest(); }
export function guestSaveCount(): number { return readGuest().length; }

/** Arm C: ask for sign-up at most once per session when the coach opens the Playbook. */
export function playbookAskDone(): boolean {
  try { return sessionStorage.getItem(PLAYBOOK_ASKED_KEY) === "1"; } catch { return false; }
}
export function markPlaybookAskDone() {
  try { sessionStorage.setItem(PLAYBOOK_ASKED_KEY, "1"); } catch { /* ignore */ }
}
