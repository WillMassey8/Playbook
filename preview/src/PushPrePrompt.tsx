/**
 * PLA-66 — push pre-permission screen, copied from Duolingo's notification warm-up
 * (ScreensDesign: Duolingo "Notification Warmup" flow 114989, screens 374500 / 374501,
 * https://screensdesign.com/apps/duolingo-language-lessons/?av=4243&flow=114989&ts=121.000).
 * Duolingo layout: app character top-left with a speech bubble beside it, lots of open space,
 * one big full-width rounded button pinned to the bottom ("REMIND ME TO PRACTICE").
 * PlaySave swaps Duo for the PlaySave icon and uses the chalk / forest palette.
 * v2 (Will, Dec 28): the copy is about coaches sending or adding plays, and "Not now" is gone.
 * One button, "CONTINUE", which opens Apple's prompt; a coach who doesn't want alerts taps
 * "Don't Allow" there. This matches Apple's HIG for screens shown before a permission alert.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { supabase } from "./lib/supabase";
import { coachLabel } from "./lib/coachName";
import { hasStaffWithOthers, useStaff } from "./lib/staff";
import { onPushStatus, recordHighlightConsent, type PushStatus } from "./lib/push";
import {
  FREE_SAVED_EVENT, PREPROMPT_DELAY_MS, prePromptCopy, VARIANT_TIMING,
  assignVariant, eligibility, installOsResultTracking, installPushOpenTracking, markAwaitingOs,
  noteSave, noteSaveAfterPushOpen, noteSession, reportActive, readPushState, requestOsPermission, touchSeen,
  trackPush, writePushState, type PushVariant,
} from "./lib/pushPrePrompt";

const C = { chalk: "#F3F8F1", ink: "#0B2414", orange: "#B84400", field: "#1A7338" };
const SANS = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif";

export default function PushPrePrompt({ authed }: { authed: boolean }) {
  const [variant, setVariant] = useState<PushVariant | null>(null);
  const [status, setStatus] = useState<PushStatus>("unavailable");
  const [open, setOpen] = useState(false);
  const [tick, setTick] = useState(0);
  const shownTracked = useRef(false);
  const staff = useStaff();
  const knownHasStaff = authed && hasStaffWithOthers(staff.currentUserId, staff.staffs, staff.allStaffMemberships ?? []);
  const knownHasStaffRef = useRef(false);
  useLayoutEffect(() => { knownHasStaffRef.current = knownHasStaff; }, [knownHasStaff]);
  const [shownHasStaff, setShownHasStaff] = useState(false);
  // If the coach loses their staff while the prompt is open, fall back to personal wording.
  // If it opened before staff data loaded, keep the personal wording so the text doesn't jump.
  const hasStaff = shownHasStaff && knownHasStaff;
  const authedRef = useRef(authed);
  useEffect(() => { authedRef.current = authed; }, [authed]);

  useEffect(() => onPushStatus(setStatus), []);
  useEffect(() => {
    noteSession();
    reportActive();
    installPushOpenTracking();
    const off = installOsResultTracking();
    const onVis = () => { if (document.visibilityState === "visible") { noteSession(); reportActive(); setTick(t => t + 1); } else touchSeen(); };
    document.addEventListener("visibilitychange", onVis);
    const onSave = () => {
      noteSave();
      noteSaveAfterPushOpen();
      window.setTimeout(() => setTick(t => t + 1), PREPROMPT_DELAY_MS);
    };
    window.addEventListener(FREE_SAVED_EVENT, onSave);
    return () => { off(); document.removeEventListener("visibilitychange", onVis); window.removeEventListener(FREE_SAVED_EVENT, onSave); };
  }, []);

  // Assign the variant once we know who the coach is.
  useEffect(() => {
    let cancelled = false;
    if (!authed) { queueMicrotask(() => { if (!cancelled) setVariant(null); }); return () => { cancelled = true; }; }
    void supabase.auth.getSession().then(({ data }) => {
      if (cancelled) return;
      const v = assignVariant(data.session?.user?.id);
      const s = readPushState(); s.variant = v; writePushState(s);
      setVariant(v);
    });
    return () => { cancelled = true; };
  }, [authed]);

  // Re-check on every tick, and poll lightly while waiting for a blocking screen to close.
  useEffect(() => {
    if (!variant || open) return;
    let timer = 0;
    const check = async () => {
      // Real session check: ?skip=1 in dev marks the app "authed" without a session, and a token
      // can't be saved without one.
      const { data } = await supabase.auth.getSession();
      const why = eligibility(variant, status, authedRef.current && !!data.session);
      if (!why) {
        // Use what is already loaded; never delay the prompt. Unknown means no staff.
        setShownHasStaff(authedRef.current && knownHasStaffRef.current);
        setOpen(true);
        return;
      }
      if (why.startsWith("blocked") || why === "typing" || why === "hidden") timer = window.setTimeout(check, 700);
    };
    timer = window.setTimeout(check, 400);
    return () => window.clearTimeout(timer);
  }, [variant, status, authed, tick, open]);

  useEffect(() => {
    if (open && variant && !shownTracked.current) {
      shownTracked.current = true;
      const s = readPushState(); s.shownAt = Date.now(); writePushState(s);
      trackPush("push_preprompt_shown", variant, { timing: VARIANT_TIMING[variant], saves: s.saves ?? 0, sessions: s.sessions ?? 0, has_staff: hasStaff });
    }
  }, [open, variant, hasStaff]);

  const answer = useCallback(() => {
    if (!variant) return;
    const s = readPushState(); s.outcome = "yes"; s.outcomeAt = Date.now(); writePushState(s);
    trackPush("push_preprompt_yes", variant, { timing: VARIANT_TIMING[variant], cta: "continue", has_staff: hasStaff });
    void recordHighlightConsent(); markAwaitingOs(); requestOsPermission();
    setOpen(false);
  }, [variant, hasStaff]);

  if (!open || !variant) return null;
  const copy = prePromptCopy(variant, hasStaff);
  const host = document.getElementById("pb-sheet-host") ?? document.body;
  const node = (
    <div data-testid="push-preprompt" data-variant={variant} data-has-staff={String(hasStaff)} role="dialog" aria-modal="true" aria-labelledby="push-pre-bubble"
      style={{ position: "absolute", inset: 0, zIndex: 6, background: C.chalk, color: C.ink, fontFamily: SANS,
        display: "flex", flexDirection: "column", pointerEvents: "auto" }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "calc(env(safe-area-inset-top, 0px) + 72px) 20px 0" }}>
        <img src="/playsave-icon.png" alt="" aria-hidden="true" data-testid="push-pre-icon"
          style={{ width: 84, height: 84, borderRadius: 20, flexShrink: 0, display: "block" }} />
        <div id="push-pre-bubble" data-testid="push-pre-bubble"
          style={{ position: "relative", marginTop: 6, padding: "16px 18px", borderRadius: 16, background: "#FFFFFF",
            border: "2px solid rgba(11,36,20,0.12)", fontSize: 19, lineHeight: 1.3, fontWeight: 500, color: C.ink }}>
          <span aria-hidden="true" style={{ position: "absolute", left: -9, top: 22, width: 14, height: 14, background: "#FFFFFF",
            borderLeft: "2px solid rgba(11,36,20,0.12)", borderBottom: "2px solid rgba(11,36,20,0.12)", transform: "rotate(45deg)" }} />
          {copy.bubble}
        </div>
      </div>
      <div style={{ flex: 1 }} />
      <div style={{ padding: "0 16px calc(env(safe-area-inset-bottom, 0px) + 14px)" }}>
        <div data-testid="push-pre-highlight-consent" style={{ textAlign: "center", fontSize: 14, lineHeight: 1.4, color: C.ink, marginBottom: 12 }}>
          By tapping CONTINUE, you agree that PlaySave can also send you up to 3 play highlights a day: featured plays from the feed. You can turn Play highlights off anytime in Profile.
        </div>
        <button type="button" data-testid="push-pre-yes" data-haptic="medium" onClick={answer}
          style={{ width: "100%", height: 54, borderRadius: 16, border: "none", cursor: "pointer",
            background: C.field, boxShadow: "0 4px 0 #115226", color: "#FFFFFF", fontFamily: SANS,
            fontSize: 17, fontWeight: 800, letterSpacing: "0.04em" }}>
          {copy.cta}
        </button>
        <div style={{ textAlign: "center", fontSize: 13, color: "rgba(11,36,20,0.45)", marginTop: 10 }}>{coachLabel()}, you can change this anytime in Settings.</div>
      </div>
    </div>
  );
  return createPortal(node, host);
}
