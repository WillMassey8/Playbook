/**
 * PLA-38 — "Enjoying PlaySave?" day-1 review prompt.
 *
 * v2 (Will: "just do it like duo lingo"): sleek centered dark bottom sheet from the
 * approved Duolingo-style spec /workspace/faceoff/previews/review_prompt/SPEC.md
 * (Duolingo stars + hero, Headway stars row), in PlaySave's forest ink palette:
 * icon + 5 gold stars, "Loving PlaySave?", "YES, I LOVE IT!", "Not really".
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { supabase } from "./lib/supabase";
import { coachLabel, getCoachName } from "./lib/coachName";
import { haptic } from "./lib/nativeBridge";
import {
  COACH_SHARED_EVENT, FREE_SAVED_EVENT, REVIEW_DELAY_MS,
  cooldownBlock, readReviewState, recordReviewOutcome, requestStoreReview,
  isWithinReviewWindow, screenBlock, syncReviewStateFromAccount, trackReview, writeReviewState,
  type ReviewAction,
} from "./lib/reviewPrompt";
import { evaluateReviewGate, installReviewGate, refreshServerSaves } from "./lib/reviewGate";
import { getReviewVariant, tagReviewVariant, REVIEW_VARIANT_COPY, type ReviewVariant } from "./lib/reviewExperiment";

// PLA-38b: count app sessions from this cold open.
installReviewGate();
getReviewVariant(); // PLA-38c: assign + store the variant on first open

const C = { chalk: "#F3F8F1", ink: "#0B2414", orange: "#B84400", field: "#1A7338" };
const GOLD = "#F5B700";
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
  const gateChecking = useRef(false);
  const gateReason = useRef<{ reason: string; session: number; saves: number } | null>(null);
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
    if (!isWithinReviewWindow(sess, now)) { pending.current = null; return; }
    const cd = cooldownBlock(readReviewState(), now);
    if (cd) { pending.current = null; return; }
    // PLA-38b: real-engagement gate (not the tour session, not within 10 min of
    // the tour, not the first session, enough saves, within 7 days of first open).
    if (gateChecking.current) return;
    gateChecking.current = true;
    const created = sess.user?.created_at ? Date.parse(sess.user.created_at) : NaN;
    void refreshServerSaves().then(() => {
      gateChecking.current = false;
      if (pending.current !== p || openRef.current) return;
      const gate = evaluateReviewGate(Number.isFinite(created) ? created : null, Date.now(), REVIEW_VARIANT_COPY[getReviewVariant()].minSaves);
      if (!gate.ok) { pending.current = null; return; }
      gateReason.current = gate;
      showWhenClear();
    });
  }, []);

  const showWhenClear = useCallback(() => {
    if (timer.current != null) { window.clearTimeout(timer.current); timer.current = null; }
    const p = pending.current;
    if (!p || openRef.current) return;
    const now = Date.now();
    if (now - p.at > 10 * 60 * 1000) { pending.current = null; return; }
    const retry = (ms: number) => { timer.current = window.setTimeout(() => showWhenClear(), ms); };
    if (!authedRef.current) { pending.current = null; return; }
    const block = screenBlock();
    if (block) { p.clearSince = undefined; retry(250); return; }
    if (p.clearSince == null) p.clearSince = now;
    if (now - p.clearSince < REVIEW_DELAY_MS) { retry(REVIEW_DELAY_MS - (now - p.clearSince)); return; }
    // Re-check right before showing (e.g. the tour finished while this waited behind a sheet).
    const sess2 = sessionRef.current;
    const created2 = sess2?.user?.created_at ? Date.parse(sess2.user.created_at) : NaN;
    const gate2 = evaluateReviewGate(Number.isFinite(created2) ? created2 : null, now, REVIEW_VARIANT_COPY[getReviewVariant()].minSaves);
    if (!gate2.ok || cooldownBlock(readReviewState(), now)) { pending.current = null; return; }
    gateReason.current = gate2;
    pending.current = null;
    trigger.current = p.action;
    const st = readReviewState();
    writeReviewState({ ...st, shownAt: now, pending: true, trigger: p.action });
    setCoach(coachLabel(getCoachName()));
    setStep("ask");
    setPhase("enter");
    setOpen(true);
    const g = gateReason.current;
    trackReview("review_prompt_shown", {
      trigger: p.action,
      review_gate_reason: g?.reason ?? null,
      review_session: g?.session ?? null,
      review_saves: g?.saves ?? null,
      variant: getReviewVariant(),
    });
    tagReviewVariant(getReviewVariant());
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
    trackReview("review_prompt_yes", { trigger: trigger.current, variant: getReviewVariant() });
    closeSheet(() => {
      // Let the sheet finish leaving before Apple's prompt (or the App Store) appears.
      window.setTimeout(() => {
        const path = requestStoreReview();
        trackReview("review_prompt_native_requested", { path, variant: getReviewVariant() });
      }, 180);
    });
  };

  const onNo = () => {
    haptic("light");
    setStep("feedback");
    trackReview("review_prompt_no", { trigger: trigger.current, variant: getReviewVariant() });
  };

  const onDismiss = () => {
    haptic("light");
    // Closing the feedback step still counts as "No" (they told us they're not enjoying it).
    if (step === "feedback") finish("no", { reasons: [], comment: null });
    else if (step === "ask") finish("dismissed");
    trackReview("review_prompt_dismissed", { step, trigger: trigger.current, variant: getReviewVariant() });
    closeSheet();
  };

  const onSubmitFeedback = (reasons: string[], comment: string) => {
    haptic("success");
    finish("no", { reasons, comment });
    trackReview("review_feedback_submitted", { reasons: reasons.length, has_text: !!comment.trim(), trigger: trigger.current, variant: getReviewVariant() });
    setStep("thanks");
    window.setTimeout(() => { if (openRef.current) closeSheet(); }, 1900);
  };

  // If the app is closed while the prompt is open, the "pending" flag makes the
  // next launch treat it as dismissed (7-day pause) instead of asking again right away.

  if (!open) return null;
  const host = document.getElementById("pb-sheet-host") ?? document.body;
  return createPortal(
    <Sheet step={step} phase={phase} coach={coach} trigger={trigger.current} gateReason={gateReason.current?.reason} variant={getReviewVariant()}
      onYes={onYes} onNo={onNo} onDismiss={onDismiss} onSubmit={onSubmitFeedback}
      onThanksDone={() => closeSheet()} />,
    host,
  );
}

function Sheet({ step, phase, coach, trigger, gateReason, variant, onYes, onNo, onDismiss, onSubmit, onThanksDone }: {
  step: Step; phase: "enter" | "open" | "exit"; coach: string; trigger: ReviewAction | null; gateReason?: string; variant: ReviewVariant;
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

  const onPointerDown = (e: React.PointerEvent) => { drag.current = { y0: e.clientY, id: e.pointerId }; };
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
  const subtitle = trigger === "save"
    ? `Nice first save, ${coach}! Let us know how it's going.`
    : `Let us know how it's going, ${coach}.`;

  return (
    <div data-testid="review-prompt" data-step={step} data-phase={phase} data-gate-reason={gateReason} data-variant={variant}
      style={{ position: "absolute", inset: 0, pointerEvents: "auto", zIndex: 5, fontFamily: SANS }}>
      <div aria-hidden="true" data-testid="review-scrim" onClick={step === "thanks" ? undefined : onDismiss}
        style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.55)",
          opacity: shown ? Math.max(0, 1 - dragY / 500) : 0,
          transition: `opacity ${reduced ? 0 : 300}ms ease` }} />
      <div ref={sheetRef} role="dialog" aria-modal="true" tabIndex={-1}
        aria-labelledby="rp-title"
        style={{ position: "absolute", left: 0, right: 0, bottom: 0,
          background: "linear-gradient(180deg, #10301B 0%, #0B2414 38%)",
          color: C.chalk,
          borderRadius: "28px 28px 0 0",
          borderTop: "1px solid rgba(243,248,241,0.10)",
          boxShadow: "0 -1px 0 rgba(26,115,56,0.35), 0 -16px 48px rgba(0,0,0,0.45)",
          transform: shown ? `translate3d(0, ${dragY - kb}px, 0)` : "translate3d(0, 105%, 0)",
          transition: drag.current ? "none" : `transform ${dur}ms ${IOS_EASE}`,
          paddingBottom: kb ? 14 : "calc(max(16px, var(--pb-safe-bottom, env(safe-area-inset-bottom, 0px))) + 8px)",
          outline: "none", overflow: "hidden",
          maxHeight: "92%" }}>
        {/* Subtle drag handle */}
        <div onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          style={{ touchAction: "none", display: "flex", justifyContent: "center", paddingTop: 9, height: 20 }}>
          <span aria-hidden="true" style={{ width: 38, height: 5, borderRadius: 3, background: "rgba(243,248,241,0.22)" }} />
        </div>

        <div key={step} className="rp-step" style={{ animation: reduced ? "none" : "rpStepIn 260ms ease both" }}>
          {step === "ask" && (
            <div style={{ padding: "10px 22px 4px", textAlign: "center" }}>
              <img src="/playsave-icon.png" alt="" aria-hidden="true" width={68} height={68}
                style={{ width: 68, height: 68, borderRadius: 16, display: "block", margin: "4px auto 0",
                  boxShadow: "0 8px 22px rgba(0,0,0,0.45), 0 0 0 1px rgba(243,248,241,0.10)" }} />
              <div aria-hidden="true" data-testid="review-stars"
                style={{ display: "flex", justifyContent: "center", alignItems: "flex-end", gap: 5, marginTop: 14 }}>
                {[0, 1, 2, 3, 4].map(i => (
                  <svg key={i} width={i === 2 ? 30 : 25} height={i === 2 ? 30 : 25} viewBox="0 0 24 24"
                    style={{ filter: "drop-shadow(0 1px 3px rgba(245,183,0,0.35))",
                      animation: reduced ? "none" : `rpStar 420ms ${120 + i * 70}ms cubic-bezier(0.34,1.5,0.64,1) both` }}>
                    <path d="M12 2.4l2.9 6.1 6.7.8-4.9 4.6 1.3 6.6L12 17.2l-6 3.3 1.3-6.6L2.4 9.3l6.7-.8z"
                      fill={GOLD} stroke={GOLD} strokeWidth="1" strokeLinejoin="round" />
                  </svg>
                ))}
              </div>
              <h2 id="rp-title" data-testid="review-title" style={{ margin: "14px 0 0", lineHeight: 1.15, fontWeight: 800,
                letterSpacing: "-0.02em", color: C.chalk, whiteSpace: variant === "enjoying_coach" ? "normal" : "nowrap", fontSize: variant === "enjoying_coach" ? 26 : 28 }}>
                {REVIEW_VARIANT_COPY[variant].title}
              </h2>
              <p style={{ margin: "8px auto 0", maxWidth: 320, fontSize: 16, lineHeight: 1.35, color: "rgba(243,248,241,0.62)", fontWeight: 500 }}>
                {subtitle}
              </p>
              <button type="button" data-testid="review-yes" data-haptic="none" onClick={onYes}
                style={{ ...cta, marginTop: 24 }}>
                {REVIEW_VARIANT_COPY[variant].yes}
              </button>
              <button type="button" data-testid="review-no" data-haptic="none" onClick={onNo}
                style={{ ...textBtn, marginTop: 6 }}>
                Not really
              </button>
            </div>
          )}

          {step === "feedback" && (
            <div style={{ padding: "8px 20px 2px", overflowY: "auto", maxHeight: "80vh", WebkitOverflowScrolling: "touch" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <img src="/playsave-icon.png" alt="" aria-hidden="true" width={52} height={52}
                  style={{ width: 52, height: 52, borderRadius: 12, flexShrink: 0,
                    boxShadow: "0 6px 16px rgba(0,0,0,0.4), 0 0 0 1px rgba(243,248,241,0.10)" }} />
                <div style={{ minWidth: 0 }}>
                  <h2 id="rp-title" style={{ margin: 0, fontSize: 24, lineHeight: 1.15, fontWeight: 800,
                    letterSpacing: "-0.02em", color: C.chalk }}>
                    Sorry to hear that!
                  </h2>
                  <p style={{ margin: "4px 0 0", fontSize: 15, lineHeight: 1.3, color: "rgba(243,248,241,0.62)", fontWeight: 500 }}>
                    What’s not working for you, {coach}?
                  </p>
                </div>
              </div>
              <div role="group" aria-label="Reasons" style={{ display: "flex", flexWrap: "wrap", gap: 9, marginTop: 20 }}>
                {FEEDBACK_REASONS.map(r => {
                  const on = reasons.includes(r);
                  return (
                    <button key={r} type="button" role="checkbox" aria-checked={on} data-testid="review-reason"
                      onClick={() => setReasons(prev => on ? prev.filter(x => x !== r) : [...prev, r])}
                      style={{ minHeight: 42, padding: "0 16px", borderRadius: 14, cursor: "pointer",
                        fontFamily: SANS, fontSize: 15, fontWeight: 700, letterSpacing: "-0.01em",
                        border: on ? "2px solid #2FA657" : "2px solid rgba(243,248,241,0.10)",
                        background: on ? "rgba(26,115,56,0.32)" : "rgba(243,248,241,0.06)",
                        color: C.chalk,
                        transition: "background 120ms ease, border-color 120ms ease" }}>
                      {r}
                    </button>
                  );
                })}
              </div>
              <textarea data-testid="review-comment" value={comment} maxLength={500}
                onChange={e => setComment(e.target.value)}
                placeholder="Tell us more (optional)" aria-label="Tell us more (optional)"
                rows={3}
                style={{ display: "block", width: "100%", boxSizing: "border-box", marginTop: 16,
                  minHeight: 92, resize: "none", padding: "13px 15px", borderRadius: 16,
                  border: "2px solid rgba(243,248,241,0.10)", background: "rgba(0,0,0,0.22)", color: C.chalk,
                  fontFamily: SANS, fontSize: 16, lineHeight: 1.35, outline: "none" }} />
              <button type="button" data-testid="review-submit" data-haptic="none" disabled={!canSend}
                onClick={() => onSubmit(reasons, comment)}
                style={{ ...cta, marginTop: 16,
                  background: canSend ? cta.background : "rgba(243,248,241,0.08)",
                  color: canSend ? "#FFFFFF" : "rgba(243,248,241,0.35)",
                  boxShadow: canSend ? cta.boxShadow : "none",
                  cursor: canSend ? "pointer" : "default" }}>
                SEND FEEDBACK
              </button>
              <button type="button" data-testid="review-nothanks" onClick={onDismiss}
                style={{ ...textBtn, marginTop: 4 }}>
                No thanks
              </button>
            </div>
          )}

          {step === "thanks" && (
            <div data-testid="review-thanks" style={{ padding: "14px 22px 6px", textAlign: "center" }}>
              <div aria-hidden="true" style={{ width: 64, height: 64, borderRadius: 32, margin: "0 auto 16px",
                background: "linear-gradient(180deg, #2DBE5E 0%, #1A7338 100%)",
                boxShadow: "0 8px 22px rgba(26,115,56,0.45), inset 0 1px 0 rgba(255,255,255,0.25)",
                display: "flex", alignItems: "center", justifyContent: "center",
                animation: reduced ? "none" : "rpPop 380ms cubic-bezier(0.34,1.4,0.64,1) both" }}>
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none">
                  <path d="M5 12.5l4.2 4.2L19 7" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <h2 id="rp-title" style={{ margin: 0, fontSize: 26, lineHeight: 1.15, fontWeight: 800,
                letterSpacing: "-0.02em", color: C.chalk }}>
                Thanks, we hear you!
              </h2>
              <p style={{ margin: "8px auto 0", maxWidth: 300, fontSize: 16, lineHeight: 1.35, color: "rgba(243,248,241,0.62)", fontWeight: 500 }}>
                We read every note to make PlaySave better for coaches.
              </p>
              <button type="button" data-testid="review-done" onClick={onThanksDone}
                style={{ ...cta, marginTop: 22 }}>
                DONE
              </button>
            </div>
          )}
        </div>
        <style>{`
          @keyframes rpStepIn { from { opacity: 0; transform: translate3d(0, 8px, 0); } to { opacity: 1; transform: none; } }
          @keyframes rpPop { from { transform: scale(0.6); opacity: 0; } to { transform: scale(1); opacity: 1; } }
          @keyframes rpStar { from { transform: scale(0.3); opacity: 0; } to { transform: scale(1); opacity: 1; } }
          [data-testid="review-prompt"] button:active { opacity: 0.85; }
          [data-testid="review-comment"]::placeholder { color: rgba(243,248,241,0.38); }
        `}</style>
      </div>
    </div>
  );
}

const cta: React.CSSProperties = {
  width: "100%", height: 54, borderRadius: 16, border: "none", cursor: "pointer",
  fontFamily: SANS, fontSize: 17, fontWeight: 800, letterSpacing: "0.03em",
  display: "flex", alignItems: "center", justifyContent: "center",
  color: "#FFFFFF",
  background: "linear-gradient(180deg, #22924A 0%, #1A7338 55%, #166530 100%)",
  boxShadow: "inset 0 1px 0 rgba(255,255,255,0.28), 0 4px 0 #0F4A22, 0 10px 24px rgba(26,115,56,0.35)",
  WebkitTapHighlightColor: "transparent",
};

const textBtn: React.CSSProperties = {
  display: "block", width: "100%", minHeight: 46, border: "none", background: "none",
  color: "rgba(243,248,241,0.55)", fontFamily: SANS, fontSize: 15, fontWeight: 800,
  letterSpacing: "0.06em", textTransform: "uppercase", cursor: "pointer",
  WebkitTapHighlightColor: "transparent",
};
