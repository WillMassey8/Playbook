/**
 * PLA-66 — push pre-permission screen, copied from Duolingo's notification warm-up
 * (ScreensDesign: Duolingo "Notification Warmup" flow 114989, screens 374500 / 374501,
 * https://screensdesign.com/apps/duolingo-language-lessons/?av=4243&flow=114989&ts=121.000).
 * Duolingo layout: app character top-left with a speech bubble beside it, lots of open space,
 * one big full-width rounded button pinned to the bottom ("REMIND ME TO PRACTICE").
 * PlaySave swaps Duo for the PlaySave icon and uses the chalk / forest palette.
 * A quiet "Not now" sits under the button so a coach who isn't ready doesn't burn the
 * one-time iOS prompt (the iOS alert only appears after "Yes").
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { supabase } from "./lib/supabase";
import { coachLabel } from "./lib/coachName";
import { onPushStatus, type PushStatus } from "./lib/push";
import {
  FREE_SAVED_EVENT, PREPROMPT_DELAY_MS, VARIANT_COPY, VARIANT_TIMING,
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
      if (!why) { setOpen(true); return; }
      if (why.startsWith("blocked") || why === "typing" || why === "hidden") timer = window.setTimeout(check, 700);
    };
    timer = window.setTimeout(check, 400);
    return () => window.clearTimeout(timer);
  }, [variant, status, authed, tick, open]);

  useEffect(() => {
    if (open && variant && !shownTracked.current) {
      shownTracked.current = true;
      const s = readPushState(); s.shownAt = Date.now(); writePushState(s);
      trackPush("push_preprompt_shown", variant, { timing: VARIANT_TIMING[variant], saves: s.saves ?? 0, sessions: s.sessions ?? 0 });
    }
  }, [open, variant]);

  const answer = useCallback((yes: boolean) => {
    if (!variant) return;
    const s = readPushState(); s.outcome = yes ? "yes" : "no"; s.outcomeAt = Date.now(); writePushState(s);
    trackPush(yes ? "push_preprompt_yes" : "push_preprompt_no", variant, { timing: VARIANT_TIMING[variant] });
    if (yes) { markAwaitingOs(); requestOsPermission(); }
    setOpen(false);
  }, [variant]);

  if (!open || !variant) return null;
  const copy = VARIANT_COPY[variant];
  const host = document.getElementById("pb-sheet-host") ?? document.body;
  const node = (
    <div data-testid="push-preprompt" data-variant={variant} role="dialog" aria-modal="true" aria-labelledby="push-pre-bubble"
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
        <button type="button" data-testid="push-pre-yes" data-haptic="medium" onClick={() => answer(true)}
          style={{ width: "100%", height: 54, borderRadius: 16, border: "none", cursor: "pointer",
            background: C.field, boxShadow: "0 4px 0 #115226", color: "#FFFFFF", fontFamily: SANS,
            fontSize: 17, fontWeight: 800, letterSpacing: "0.04em" }}>
          {copy.cta}
        </button>
        <button type="button" data-testid="push-pre-no" data-haptic="light" onClick={() => answer(false)}
          style={{ display: "block", width: "100%", minHeight: 46, marginTop: 6, border: "none", background: "none", cursor: "pointer",
            color: "rgba(11,36,20,0.55)", fontFamily: SANS, fontSize: 16, fontWeight: 700 }}>
          {copy.later}
        </button>
        <div style={{ textAlign: "center", fontSize: 13, color: "rgba(11,36,20,0.45)", marginTop: 2 }}>{coachLabel()}, you can change this anytime in Settings.</div>
      </div>
    </div>
  );
  return createPortal(node, host);
}
