/**
 * PLA-70 — A/B/C test of WHEN the sign-up gate appears around a logged-out coach's first save.
 *
 * Flag key: playsave-signup-gate-ab (PostHog project 795982).
 * PostHog assigns a variant using a random, persistent device id. The assignment is stored on the
 * device and survives sign-in and sign-out. Coaches already signed in when the test starts are excluded.
 * A disabled flag, or a rollback payload, puts everyone back on A (the control).
 *
 *   A  gate_before_save   control: logged-out Save opens the sign-up sheet; the play auto-saves after sign-in.
 *   B  save_then_gate     logged-out Save opens the category picker and saves on this device, then the
 *                         "It's in your playbook!" confirmation, then the sign-up sheet to keep it.
 *   C  save_then_confirm  same as B, but no sign-up sheet after the confirmation; the sheet waits until
 *                         the coach opens the Playbook tab (once per session).
 *
 * QA override: ?signup_gate=A|B|C (kept for the browser session).
 */
import { POSTHOG_HOST, POSTHOG_KEY, tagExperiment, track } from "./analytics";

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
const DEVICE_KEY = "pb.signupGate.device.v1";
const ASSIGN_KEY = "pb.signupGate.assignment.v1";
const INACTIVE_KEY = "pb.signupGate.inactive.v1";

type Assignment = SignupGateVariant | "excluded";
let memAssignment: Assignment | null = null;
let memDevice: string | null = null;
let memInactive = false;
let fallbackExposed = false;
let exposed = false;
let initialized = false;
let pending: Promise<void> | null = null;

function asVariant(v: unknown): SignupGateVariant | null {
  const s = String(v ?? "").toUpperCase();
  return s === "A" || s === "B" || s === "C" ? (s as SignupGateVariant) : null;
}
function lsGet(k: string): string | null {
  try { return localStorage.getItem(k); } catch { return null; }
}
function lsSet(k: string, v: string | null) {
  try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* memory only */ }
}
function readAssignment(): Assignment | null {
  const raw = lsGet(ASSIGN_KEY);
  if (raw === "excluded") return "excluded";
  return asVariant(raw) ?? memAssignment;
}
function saveAssignment(a: Assignment) {
  memAssignment = a;
  lsSet(ASSIGN_KEY, a);
}
function isInactive(): boolean {
  try { return localStorage.getItem(INACTIVE_KEY) === "1"; } catch { return memInactive; }
}
function setInactive(v: boolean) {
  memInactive = v;
  lsSet(INACTIVE_KEY, v ? "1" : null);
}
function knownAccount(): boolean {
  return !!lsGet("sb-riwjijzjqfdsfocnzria-auth-token")
    || !!lsGet("playbook.sessionBackup.v1")
    || lsGet("playbook.hasSignedIn.v1") === "1";
}
function deviceId(): string {
  const saved = lsGet(DEVICE_KEY) ?? memDevice;
  if (saved) return saved;
  const id = "playsave-device-" + (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Date.now().toString(36) + "-" + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2));
  memDevice = id;
  lsSet(DEVICE_KEY, id);
  return id;
}
function override(): SignupGateVariant | null {
  try {
    const q = asVariant(new URLSearchParams(window.location.search).get("signup_gate"));
    if (q) { try { sessionStorage.setItem(QA_KEY, q); } catch { /* ignore */ } return q; }
    return asVariant(sessionStorage.getItem(QA_KEY));
  } catch { return null; }
}

/** Existing coaches who were signed in before enrolling stay outside the experiment. */
export function excludeSignedInCoach() {
  try {
    if (!readAssignment()) saveAssignment("excluded");
  } catch { /* ignore */ }
}

function refreshFlag(): Promise<void> {
  if (pending) return pending;
  if (!readAssignment() && knownAccount()) saveAssignment("excluded");
  if (readAssignment() === "excluded") return Promise.resolve();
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
      const flag = data?.flags?.[SIGNUP_GATE_FLAG_KEY];
      if (!flag && data?.errorsWhileComputingFlags) return;
      if (!data?.flags) return;
      let payload = flag?.metadata?.payload ?? null;
      if (typeof payload === "string") {
        try { payload = JSON.parse(payload); } catch { payload = null; }
      }
      const remote = flag?.enabled ? asVariant(flag.variant) : null;
      if (!remote || payload?.rollback === true) {
        setInactive(true);
        return;
      }
      setInactive(false);
      if (readAssignment()) return; // sticky per device
      if (knownAccount()) { saveAssignment("excluded"); return; }
      saveAssignment(remote);
    } catch {
      // Offline or blocked: keep a stored assignment; unassigned devices stay on the control.
    } finally {
      window.clearTimeout(timer);
    }
  })().finally(() => { pending = null; });
  return pending;
}

/** Called before the first render. Resolves once the initial assignment is known or the wait limit passes. */
export function initSignupGateExperiment(): Promise<void> {
  try {
    if (initialized || typeof window === "undefined") return Promise.resolve();
    initialized = true;
    if (!readAssignment() && knownAccount()) saveAssignment("excluded");
    if (override() || readAssignment() === "excluded") return Promise.resolve();
    const first = refreshFlag();
    let last = Date.now();
    const refresh = () => {
      last = Date.now();
      void refreshFlag();
    };
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && Date.now() - last > 30_000) refresh();
    });
    window.setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 120_000);
    if (readAssignment()) return Promise.resolve();
    return Promise.race([first, new Promise<void>(resolve => window.setTimeout(resolve, 1500))]);
  } catch {
    return Promise.resolve();
  }
}

function source(): "qa_override" | "posthog" | "excluded" | "default" {
  if (override()) return "qa_override";
  const a = readAssignment();
  if (a === "excluded") return "excluded";
  if (a && !isInactive() && !fallbackExposed) return "posthog";
  return "default";
}

export function getSignupGateVariant(): SignupGateVariant {
  try {
    const qa = override();
    if (qa) return qa;
    const a = readAssignment();
    if ((a === "A" || a === "B" || a === "C") && !isInactive() && !fallbackExposed) return a;
  } catch { /* ignore */ }
  return "A";
}

export function signupGateProps(extra?: Record<string, unknown>) {
  const v = getSignupGateVariant();
  const src = source();
  return {
    variant: v,
    arm: SIGNUP_GATE_ARM_NAME[v],
    flag: SIGNUP_GATE_FLAG_KEY,
    signup_gate_source: src,
    signup_gate_enrolled: src === "posthog",
    qa_override: src === "qa_override",
    ...(extra ?? {}),
  };
}

let tagged = false;
export function tagSignupGateVariant() {
  if (tagged) return;
  tagged = true;
  try { tagExperiment(SIGNUP_GATE_FLAG_KEY, getSignupGateVariant()); } catch { /* analytics optional */ }
}

export function trackSignupGate(event: string, props?: Record<string, string | number | boolean | null>) {
  try { track(event, { ...signupGateProps(), ...(props ?? {}) } as Record<string, string | number | boolean | null>); } catch { /* analytics optional */ }
}

/** First anonymous encounter with a sign-up decision, in every arm: the common starting point for the test. */
export function exposeSignupGate(trigger: string) {
  try {
    if (exposed) return;
    exposed = true;
    if (!override() && !readAssignment() && pending) fallbackExposed = true;
    const src = source();
    if (src === "excluded") return;
    if (src === "posthog") tagSignupGateVariant();
    trackSignupGate("signup_gate_exposed", { trigger });
  } catch { /* analytics optional */ }
}

/** New scoring events. Existing coaches outside the test are not recorded as participants. */
export function trackSignupGateFunnel(
  event: "gate_shown" | "gate_dismissed" | "signup_completed" | "anon_save" | "anon_saves_migrated",
  props?: Record<string, string | number | boolean | null>,
) {
  try {
    if (source() === "excluded") return;
    trackSignupGate(event, props);
  } catch { /* analytics optional */ }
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
