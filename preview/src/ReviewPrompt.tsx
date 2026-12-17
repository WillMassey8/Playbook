/**
 * PLA-38 — "Enjoying PlaySave?" day-1 review prompt.
 *
 * Reverse-engineered from pushr (push-up workouts, iOS) — Mobbin capture of its
 * "are you enjoying push?" sheet: a bottom sheet with a big bold left-aligned
 * question, a grey subtitle, and one row with a white "not really" pill on the
 * left and a black "yes" pill on the right. Spec + measurements:
 * /workspace/pla38/research/spec.md. Feedback step: reason chips + optional note
 * (Vinted "Please rate" / Target feedback pattern), then a short thank-you.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { supabase } from "./lib/supabase";
import { coachLabel, getCoachName } from "./lib/coachName";
import { haptic } from "./lib/nativeBridge";
import {
  COACH_SHARED_EVENT, FREE_SAVED_EVENT, REVIEW_DELAY_MS,
  cooldownBlock, isDayOne, readReviewState, recordReviewOutcome, requestStoreReview,
  screenBlock, syncReviewStateFromAccount, trackReview, writeReviewState,
  type ReviewAction,
} from "./lib/reviewPrompt";

const C = { chalk: "#F3F8F1", ink: "#0B2414", orange: "#B84400", field: "#1A7338" };
const SANS = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif";
const IOS_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const SHEET_MS = 460;

export const FEEDBACK_REASONS = [
  "Hard to save plays",
  "Clips won't play",
  "No sound on clips",
  "Feed isn't useful",
  "Confusing to use",
  "Too expensive",
  "Something else",
];

type Step = "ask" | "feedback" | "thanks";
type SessionLike = { user?: { id?: string; created_at?: string } } | null;

function reducedMotion() {
  try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
}

export default function ReviewPrompt({ authed }: { authed: boolean }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>("ask");
  const [phase, setPhase] = useState<"enter" | "open" | "exit">("enter");
  const [coach, setCoach] = useState("Coach");
  const trigger = useRef<ReviewAction | null>(null);
  // at = when the save/share finished; clearSince = when the screen last became clear
  // (save sheet closed, toast showing). The 900 ms delay counts from the later of the two.
  const pending = useRef<{ action: ReviewAction; at: number; clearSince?: number } | null>(null);
  const timer = useRef<number | null>(null);
  const openRef = useRef(false);
  openRef.current = open;
  const sessionRef = useRef<SessionLike>(null);
  const authedRef = useRef(authed);
  authedRef.current = authed;

  // Merge the account's latest outcome (another device may have answered).
  useEffect(() => {
    if (!authed) return;
    void syncReviewStateFromAccount();
  }, [authed]);

  const tryShow = useCallback(() => {
    if (timer.current != null) { window.clearTimeout(timer.current); timer.current = null; }
    const p = pending.current;
    if (!p || openRef.current) return;
    const now = Date.now();
    // Give up on an action that has waited behind other screens for 10 minutes.
    if (now - p.at > 10 * 60 * 1000) { pending.current = null; return; }
    const retry = (ms: number) => { timer.current = window.setTimeout(() => tryShow(), ms); };
    if (now - p.at < REVIEW_DELAY_MS) { retry(REVIEW_DELAY_MS - (now - p.at)); return; }
    if (!authedRef.current) { pending.current = null; return; }
    const sess = sessionRef.current;
    if (!sess) {
      void supabase.auth.getSession().then(({ data }) => { sessionRef.current = data.session as SessionLike; if (data.session) tryShow(); else pending.current = null; });
      return;
    }
    if (!isDayOne(sess, now)) { pending.current = null; return; }
    const cd = cooldownBlock(readReviewState(), now);
    if (cd) { pending.current = null; return; }
    const block = screenBlock();
    if (block) { p.clearSince = undefined; retry(250); return; }
    if (p.clearSince == null) p.clearSince = now;
    if (now - p.clearSince < REVIEW_DELAY_MS) { retry(REVIEW_DELAY_MS - (now - p.clearSince)); return; }
    pending.current = null;
    trigger.current = p.action;
    const st = readReviewState();
    writeReviewState({ ...st, shownAt: now, pending: true, trigger: p.action });
    setCoach(coachLabel(getCoachName()));
    setStep("ask");
    setPhase("enter");
    setOpen(true);
    trackReview("review_prompt_shown", { trigger: p.action });
  }, []);

  useEffect(() => {
    const onAction = (action: ReviewAction) => () => {
      if (openRef.current) return;
      pending.current = { action, at: Date.now() };
      if (timer.current != null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => tryShow(), REVIEW_DELAY_MS);
    };
    const onSave = onAction("save");
    const onShare = onAction("share");
    window.addEventListener(FREE_SAVED_EVENT, onSave);
    window.addEventListener(COACH_SHARED_EVENT, onShare);
    return () => {
      window.removeEventListener(FREE_SAVED_EVENT, onSave);
      window.removeEventListener(COACH_SHARED_EVENT, onShare);
      if (timer.current != null) window.clearTimeout(timer.current);
    };
  }, [tryShow]);

  // Entrance: two frames so the sheet starts off-screen, then slides up.
  useEffect(() => {
    if (!open) return;
    let a = 0, b = 0;
    a = requestAnimationFrame(() => { b = requestAnimationFrame(() => setPhase("open")); });
    return () => { cancelAnimationFrame(a); cancelAnimationFrame(b); };
  }, [open]);

  const closeSheet = useCallback((after?: () => void) => {
    setPhase("exit");
    window.setTimeout(() => { setOpen(false); after?.(); }, reducedMotion() ? 0 : SHEET_MS - 140);
  }, []);

  const finish = useCallback((outcome: "yes" | "no" | "dismissed", extra?: { reasons?: string[]; comment?: string | null }) => {
    const st = readReviewState();
    writeReviewState({ ...st, outcome, outcomeAt: Date.now(), pending: false, trigger: trigger.current ?? st.trigger });
    void recordReviewOutcome({ outcome, reasons: extra?.reasons, comment: extra?.comment, trigger: trigger.current });
  }, []);

  const onYes = () => {
    haptic("success");
    finish("yes");
    trackReview("review_prompt_yes", { trigger: trigger.current });
    closeSheet(() => {
      // Let the sheet finish leaving before Apple's prompt (or the App Store) appears.
      window.setTimeout(() => {
        const path = requestStoreReview();
        trackReview("review_prompt_native_requested", { path });
      }, 180);
    });
  };

  const onNo = () => {
    haptic("light");
    setStep("feedback");
    trackReview("review_prompt_no", { trigger: trigger.current });
  };

  const onDismiss = () => {
    haptic("light");
    // Closing the feedback step still counts as "No" (they told us they're not enjoying it).
    if (step === "feedback") finish("no", { reasons: [], comment: null });
    else if (step === "ask") finish("dismissed");
    trackReview("review_prompt_dismissed", { step, trigger: trigger.current });
    closeSheet();
  };

  const onSubmitFeedback = (reasons: string[], comment: string) => {
    haptic("success");
    finish("no", { reasons, comment });
    trackReview("review_feedback_submitted", { reasons: reasons.length, has_text: !!comment.trim(), trigger: trigger.current });
    setStep("thanks");
    window.setTimeout(() => { if (openRef.current) closeSheet(); }, 1900);
  };

  // If the app is closed while the prompt is open, the "pending" flag makes the
  // next launch treat it as dismissed (7-day pause) instead of asking again right away.

  if (!open) return null;
  const host = document.getElementById("pb-sheet-host") ?? document.body;
  return createPortal(
    <Sheet step={step} phase={phase} coach={coach}
      onYes={onYes} onNo={onNo} onDismiss={onDismiss} onSubmit={onSubmitFeedback}
      onThanksDone={() => closeSheet()} />,
    host,
  );
}

function Sheet({ step, phase, coach, onYes, onNo, onDismiss, onSubmit, onThanksDone }: {
  step: Step; phase: "enter" | "open" | "exit"; coach: string;
  onYes: () => void; onNo: () => void; onDismiss: () => void;
  onSubmit: (reasons: string[], comment: string) => void; onThanksDone: () => void;
}) {
  const reduced = reducedMotion();
  const shown = phase === "open";
  const dur = reduced ? 0 : SHEET_MS;
  const sheetRef = useRef<HTMLDivElement>(null);
  const [reasons, setReasons] = useState<string[]>([]);
  const [comment, setComment] = useState("");
  const [kb, setKb] = useState(0);
  const drag = useRef<{ y0: number; id: number } | null>(null);
  const [dragY, setDragY] = useState(0);

  // Keep the note field above the keyboard.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const on = () => {
      const covered = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      setKb(covered > 80 ? covered : 0);
    };
    vv.addEventListener("resize", on);
    vv.addEventListener("scroll", on);
    return () => { vv.removeEventListener("resize", on); vv.removeEventListener("scroll", on); };
  }, []);

  useEffect(() => { sheetRef.current?.focus({ preventScroll: true }); }, [step]);

  const onPointerDown = (e: React.PointerEvent) => {
    drag.current = { y0: e.clientY, id: e.pointerId };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current || drag.current.id !== e.pointerId) return;
    setDragY(Math.max(0, e.clientY - drag.current.y0));
  };
  const onPointerUp = () => {
    if (!drag.current) return;
    const dy = dragY;
    drag.current = null;
    setDragY(0);
    if (dy > 90 && step !== "thanks") onDismiss();
  };

  const canSend = reasons.length > 0 || comment.trim().length > 0;

  return (
    <div data-testid="review-prompt" data-step={step} data-phase={phase}
      style={{ position: "absolute", inset: 0, pointerEvents: "auto", zIndex: 5, fontFamily: SANS }}>
      <div aria-hidden="true" data-testid="review-scrim" onClick={step === "thanks" ? undefined : onDismiss}
        style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.32)",
          opacity: shown ? Math.max(0, 1 - dragY / 500) : 0,
          transition: `opacity ${reduced ? 0 : 300}ms ease` }} />
      <div ref={sheetRef} role="dialog" aria-modal="true" tabIndex={-1}
        aria-labelledby="rp-title"
        style={{ position: "absolute", left: 0, right: 0, bottom: 0,
          background: C.chalk, color: C.ink,
          borderRadius: "24px 24px 0 0",
          boxShadow: "0 -8px 40px rgba(0,0,0,0.16)",
          transform: shown ? `translate3d(0, ${dragY - kb}px, 0)` : "translate3d(0, 105%, 0)",
          transition: drag.current ? "none" : `transform ${dur}ms ${IOS_EASE}`,
          paddingBottom: kb ? 16 : "calc(max(20px, var(--pb-safe-bottom, env(safe-area-inset-bottom, 0px))) + 14px)",
          outline: "none", overflow: "hidden",
          maxHeight: "92%" }}>
        {/* Grabber (drag down to close) */}
        <div onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          style={{ touchAction: "none", display: "flex", justifyContent: "center", paddingTop: 8, height: 22 }}>
          <span aria-hidden="true" style={{ width: 36, height: 5, borderRadius: 3, background: "rgba(11,36,20,0.18)" }} />
        </div>

        <div key={step} className="rp-step" style={{ animation: reduced ? "none" : "rpStepIn 260ms ease both" }}>
          {step === "ask" && (
            <div style={{ padding: "14px 24px 6px" }}>
              <img src="/playsave-icon.png" alt="" aria-hidden="true" width={56} height={56}
                style={{ width: 56, height: 56, borderRadius: 13, display: "block", marginBottom: 18,
                  boxShadow: "0 1px 3px rgba(11,36,20,0.18), 0 0 0 0.5px rgba(11,36,20,0.08)" }} />
              <h2 id="rp-title" style={{ margin: 0, fontSize: 32, lineHeight: 1.12, fontWeight: 800,
                letterSpacing: "-0.02em", color: C.ink }}>
                Enjoying<br />PlaySave?
              </h2>
              <p style={{ margin: "14px 0 0", fontSize: 17, lineHeight: 1.3, color: "#6B7A70", fontWeight: 500 }}>
                Your feedback is important to us.
              </p>
              <div style={{ display: "flex", gap: 12, marginTop: 30 }}>
                <button type="button" data-testid="review-no" data-haptic="none" onClick={onNo}
                  style={{ ...pill, flex: 1, background: "#FFFFFF", color: "#6E7A72",
                    boxShadow: "0 0 0 0.5px rgba(11,36,20,0.06)" }}>
                  Not really
                </button>
                <button type="button" data-testid="review-yes" data-haptic="none" onClick={onYes}
                  style={{ ...pill, flex: 1, background: C.ink, color: "#FFFFFF" }}>
                  Yes
                </button>
              </div>
            </div>
          )}

          {step === "feedback" && (
            <div style={{ padding: "12px 24px 4px", overflowY: "auto", maxHeight: "80vh", WebkitOverflowScrolling: "touch" }}>
              <h2 id="rp-title" style={{ margin: 0, fontSize: 28, lineHeight: 1.14, fontWeight: 800,
                letterSpacing: "-0.02em", color: C.ink }}>
                What could we do better, {coach}?
              </h2>
              <p style={{ margin: "10px 0 0", fontSize: 16, lineHeight: 1.3, color: "#6B7A70", fontWeight: 500 }}>
                Tap anything that applies. We read every note.
              </p>
              <div role="group" aria-label="Reasons" style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 18 }}>
                {FEEDBACK_REASONS.map(r => {
                  const on = reasons.includes(r);
                  return (
                    <button key={r} type="button" role="checkbox" aria-checked={on} data-testid="review-reason"
                      onClick={() => setReasons(prev => on ? prev.filter(x => x !== r) : [...prev, r])}
                      style={{ minHeight: 40, padding: "0 14px", borderRadius: 999, cursor: "pointer",
                        fontFamily: SANS, fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em",
                        border: on ? `1.5px solid ${C.field}` : "1.5px solid rgba(11,36,20,0.12)",
                        background: on ? "rgba(26,115,56,0.10)" : "#FFFFFF",
                        color: on ? C.field : C.ink,
                        transition: "background 120ms ease, border-color 120ms ease" }}>
                      {r}
                    </button>
                  );
                })}
              </div>
              <textarea data-testid="review-comment" value={comment} maxLength={1000}
                onChange={e => setComment(e.target.value)}
                placeholder="Tell us more (optional)" aria-label="Tell us more (optional)"
                rows={3}
                style={{ display: "block", width: "100%", boxSizing: "border-box", marginTop: 16,
                  minHeight: 92, resize: "none", padding: "12px 14px", borderRadius: 14,
                  border: "1.5px solid rgba(11,36,20,0.12)", background: "#FFFFFF", color: C.ink,
                  fontFamily: SANS, fontSize: 16, lineHeight: 1.35, outline: "none" }} />
              <button type="button" data-testid="review-submit" data-haptic="none" disabled={!canSend}
                onClick={() => onSubmit(reasons, comment)}
                style={{ ...pill, width: "100%", marginTop: 16, borderRadius: 16,
                  background: canSend ? C.field : "rgba(11,36,20,0.10)",
                  color: canSend ? "#FFFFFF" : "rgba(11,36,20,0.38)",
                  cursor: canSend ? "pointer" : "default" }}>
                Send feedback
              </button>
              <button type="button" data-testid="review-nothanks" onClick={onDismiss}
                style={{ display: "block", width: "100%", marginTop: 6, minHeight: 44, border: "none",
                  background: "none", color: "#6E7A72", fontFamily: SANS, fontSize: 16, fontWeight: 600, cursor: "pointer" }}>
                No thanks
              </button>
            </div>
          )}

          {step === "thanks" && (
            <div data-testid="review-thanks" style={{ padding: "18px 24px 22px", textAlign: "center" }}>
              <div aria-hidden="true" style={{ width: 60, height: 60, borderRadius: 30, margin: "0 auto 16px",
                background: C.field, display: "flex", alignItems: "center", justifyContent: "center",
                animation: reduced ? "none" : "rpPop 380ms cubic-bezier(0.34,1.4,0.64,1) both" }}>
                <svg width="30" height="30" viewBox="0 0 24 24" fill="none">
                  <path d="M5 12.5l4.2 4.2L19 7" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <h2 id="rp-title" style={{ margin: 0, fontSize: 26, lineHeight: 1.15, fontWeight: 800,
                letterSpacing: "-0.02em", color: C.ink }}>
                Thanks, {coach}!
              </h2>
              <p style={{ margin: "10px 0 0", fontSize: 16, lineHeight: 1.35, color: "#6B7A70", fontWeight: 500 }}>
                We’ll use this to make PlaySave better for coaches.
              </p>
              <button type="button" data-testid="review-done" onClick={onThanksDone}
                style={{ ...pill, width: "100%", marginTop: 22, borderRadius: 16, background: C.ink, color: "#fff" }}>
                Done
              </button>
            </div>
          )}
        </div>
        <style>{`
          @keyframes rpStepIn { from { opacity: 0; transform: translate3d(0, 8px, 0); } to { opacity: 1; transform: none; } }
          @keyframes rpPop { from { transform: scale(0.6); opacity: 0; } to { transform: scale(1); opacity: 1; } }
          [data-testid="review-prompt"] button:active { opacity: 0.82; }
        `}</style>
      </div>
    </div>
  );
}

const pill: React.CSSProperties = {
  minHeight: 58, borderRadius: 999, border: "none", cursor: "pointer",
  fontFamily: SANS, fontSize: 17, fontWeight: 700, letterSpacing: "-0.01em",
  display: "flex", alignItems: "center", justifyContent: "center",
  WebkitTapHighlightColor: "transparent",
};
