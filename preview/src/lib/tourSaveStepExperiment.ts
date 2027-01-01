/**
 * PLA-73 — A/B test of the first-run tour's Save step (step 2 of 5).
 *
 * Flag key: playsave-tour-save-step-ab (PostHog project 795982). STAGED: the flag is not created /
 * not enabled, so every coach stays on the control until Will approves turning it on.
 *
 *   control  the current Save step, unchanged: "Save your first play" /
 *            "Tap the glowing Save button below. It goes straight to your playbook.", glow around the
 *            real Save to Playbook button, quiet "Next" text fading in after 3.5 s.
 *   variant  same step, same real button, same flow. Adds the tap-hand + press ring the tour already
 *            uses on its speed step (TikTok / Binance gesture coach marks), names the button by its
 *            real label, and makes the delayed "Next" a visible pill so there is a clear way on.
 *
 * Assignment is sticky per device (random device id, like the signup gate test). Coaches already
 * signed in before they reach the step are excluded. A disabled/missing flag, or payload
 * {"rollback": true}, puts everyone on the control.
 * QA override: ?tour_save_step=control|variant (kept for the browser session).
 */
import { POSTHOG_HOST, POSTHOG_KEY, tagExperiment, track } from "./analytics";

export const TOUR_SAVE_STEP_FLAG_KEY = "playsave-tour-save-step-ab";
export type TourSaveStepVariant = "control" | "variant";

const QA_KEY = "pb.tourSaveStep.qa";
const DEVICE_KEY = "pb.tourSaveStep.device.v1";
const ASSIGN_KEY = "pb.tourSaveStep.assignment.v1";
const INACTIVE_KEY = "pb.tourSaveStep.inactive.v1";

type Assignment = TourSaveStepVariant | "excluded";
let memAssignment: Assignment | null = null;
let memDevice: string | null = null;
let memInactive = true; // until the flag answers, stay on the control
let pending: Promise<void> | null = null;
let started = false;
let exposed = false;

function asVariant(v: unknown): TourSaveStepVariant | null {
  const s = String(v ?? "").toLowerCase();
  if (s === "control" || s === "a") return "control";
  if (s === "variant" || s === "b") return "variant";
  return null;
}
function lsGet(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k: string, v: string | null) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* memory only */ } }
function readAssignment(): Assignment | null {
  const raw = lsGet(ASSIGN_KEY);
  if (raw === "excluded") return "excluded";
  return asVariant(raw) ?? memAssignment;
}
function saveAssignment(a: Assignment) { memAssignment = a; lsSet(ASSIGN_KEY, a); }
function isInactive(): boolean { try { const v = localStorage.getItem(INACTIVE_KEY); return v === null ? memInactive : v === "1"; } catch { return memInactive; } }
function setInactive(v: boolean) { memInactive = v; lsSet(INACTIVE_KEY, v ? "1" : null); }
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
    : Date.now().toString(36) + "-" + Math.random().toString(36).slice(2));
  memDevice = id;
  lsSet(DEVICE_KEY, id);
  return id;
}
function override(): TourSaveStepVariant | null {
  try {
    const q = asVariant(new URLSearchParams(window.location.search).get("tour_save_step"));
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
      const flag = data.flags[TOUR_SAVE_STEP_FLAG_KEY];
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

/** Starts fetching the flag early (app boot) so the answer is in before the tour's Save step. */
export function initTourSaveStepExperiment() {
  try {
    if (started || typeof window === "undefined") return;
    started = true;
    if (override()) return;
    void refreshFlag();
  } catch { /* ignore */ }
}

function source(): "qa_override" | "posthog" | "excluded" | "default" {
  if (override()) return "qa_override";
  const a = readAssignment();
  if (a === "excluded") return "excluded";
  if ((a === "control" || a === "variant") && !isInactive()) return "posthog";
  return "default";
}

export function getTourSaveStepVariant(): TourSaveStepVariant {
  try {
    const qa = override();
    if (qa) return qa;
    const a = readAssignment();
    if (a === "variant" && !isInactive()) return "variant";
  } catch { /* ignore */ }
  return "control";
}

export function tourSaveStepProps() {
  const src = source();
  return {
    variant: getTourSaveStepVariant(),
    flag: TOUR_SAVE_STEP_FLAG_KEY,
    tour_save_step_source: src,
    tour_save_step_enrolled: src === "posthog",
    qa_override: src === "qa_override",
  };
}

type Props = Record<string, string | number | boolean | null>;
function emit(event: string, props?: Props) {
  try { track(event, { ...tourSaveStepProps(), ...(props ?? {}) }); } catch { /* analytics optional */ }
}

/** Called when the tour's Save step is on screen. Marks existing signed-in coaches as excluded. */
export function exposeTourSaveStep() {
  try {
    if (exposed) return;
    exposed = true;
    if (!override() && !readAssignment() && knownAccount()) saveAssignment("excluded");
    const src = source();
    if (src === "posthog") { try { tagExperiment(TOUR_SAVE_STEP_FLAG_KEY, getTourSaveStepVariant()); } catch { /* ignore */ } }
    emit("tour_save_step_shown");
  } catch { /* ignore */ }
}

export function trackTourSaveStep(
  event: "tour_save_step_save_tapped" | "tour_save_step_continue_tapped" | "tour_save_step_skip_tapped" | "tour_save_step_left",
  props?: Props,
) { emit(event, props); }
