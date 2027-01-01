/**
 * PLA-32 first-run tour (once, skippable, flag playbook.tourDone.v1).
 * Reverse-engineered — sources, frame timings and measurements in
 * /workspace/pla32/refs/specs.md:
 *
 *  1. Swipe  — TikTok in-feed coach mark (60fps.design tiktok-swipe-up-coach-mark-interaction):
 *              dim ≈ 0.55–0.6 black fades in 0.5 s after the feed shows (≈0.25 s fade),
 *              white phone + hand glyph, hand travels ≈60 pt up in 1.13 s, returns in 0.40 s,
 *              2.0 s loop, short bold copy. Dismissed by doing the swipe (interactive).
 *  2. Save   — Cal AI "Tap + to add your first meal" coach on the real control (ScreensDesign) +
 *              Revolut button-highlight glow (60fps.design). The coach taps the real Save,
 *              picks a category and a subcategory in the real picker (interactive).
 *  3. Speed  — Instagram "Hold and drag…" tooltip (60fps.design, measured 2.046 px/pt):
 *              scrim ≈0.7, 40×58 pt line hand at 38 %, 17 pt bold copy ≤230 pt wide at
 *              57–62 %, white "Got it" pill 73×28 pt 28 pt under the copy.
 *  4. Playbook tab — Cal AI/Instagram coach mark on the tab.
 *  5. Share  — Pinterest tutorial finish card ("Hooray! Lastly, let's …", Not now / Next),
 *              confetti on finish (60fps.design pinterest-reorder-interaction-onboarding).
 *              "Show me how" opens the PLA-29 share-bar setup.
 *  Skip is on every step (Pinterest "Not now" / "Skip").
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { tap } from "./haptics";
import { burstConfetti } from "./confetti";
import { markTourDone, tourPending } from "./flags";
import { useWelcomeOpen } from "./welcomeState";
import { tagExperiment, track } from "../lib/analytics";
import { haptic } from "../lib/nativeBridge";
import { SocialShareVisual } from "./ShareGuideArt";
import { exposeTourSaveStep, getTourSaveStepVariant, trackTourSaveStep, type TourSaveStepVariant } from "../lib/tourSaveStepExperiment";

const C = { chalk: "#F3F8F1", ink: "#0B2414", orange: "#B84400", field: "#1A7338", sub: "#55705E" };
const SANS = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif";
type Step = "swipe" | "save" | "speed" | "playbook" | "share";
const ALL: Step[] = ["swipe", "save", "speed", "playbook", "share"];
type R = { x: number; y: number; w: number; h: number };

const SAVE_SEL = '[data-testid="feed-save"], [data-testid="feed-saved-pill"]';

function relRect(el: Element, root: Element): R {
  const a = el.getBoundingClientRect(), b = root.getBoundingClientRect();
  return { x: a.left - b.left, y: a.top - b.top, w: a.width, h: a.height };
}
/** The Save control of the clip that is on screen (the feed renders every card). */
function visibleSave(root: Element): Element | null {
  const b = root.getBoundingClientRect();
  for (const el of Array.from(document.querySelectorAll(SAVE_SEL))) {
    const r = el.getBoundingClientRect();
    const cy = r.top + r.height / 2;
    if (r.width > 0 && cy > b.top && cy < b.bottom) return el;
  }
  return null;
}
function scrollerOf(el: Element | null): HTMLElement | null {
  let p = el?.parentElement ?? null;
  while (p) {
    const s = getComputedStyle(p);
    if ((s.overflowY === "scroll" || s.overflowY === "auto") && p.scrollHeight > p.clientHeight + 4) return p;
    p = p.parentElement;
  }
  return null;
}

const HAND = (size: number, stroke = "#fff") => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M22 14a8 8 0 0 1-8 8" />
    <path d="M18 11v-1a2 2 0 0 0-2-2a2 2 0 0 0-2 2" />
    <path d="M14 10V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v1" />
    <path d="M10 9.5V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v10" />
    <path d="M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
  </svg>
);

export default function FirstRunTour({ active, onShareSetup, onFinished }: { active: boolean; onShareSetup: () => void; onFinished?: (outcome: "completed" | "skipped", openedShare: boolean) => void }) {
  const welcomeOpen = useWelcomeOpen();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [i, setI] = useState(0);
  const [rects, setRects] = useState<{ root: R; save: R | null; tab: R | null }>({ root: { x: 0, y: 0, w: 0, h: 0 }, save: null, tab: null });
  const [celebrate, setCelebrate] = useState(false);
  const awaitingPicker = useRef(false);
  // True once the real save picker (or share sheet) opened after the coach tapped Save/Share.
  // A logged-out tap opens the sign-up sheet instead; if the coach closes it without signing
  // in, nothing was saved, so the tour must stay on the same step.
  const sheetSeen = useRef(false);
  const wasActive = useRef(active);
  const down = useRef<{ y: number; t: number } | null>(null);
  const [swiped, setSwiped] = useState(false);
  // EXP-02: reveal the Save-step Next button after 3.5 s (Skip stays reachable immediately).
  const [saveNextVisible, setSaveNextVisible] = useState(false);
  const saveStepShownAt = useRef<number>(0);
  // PLA-73: tour Save step A/B (playsave-tour-save-step-ab, staged). Read once per Save-step visit so
  // the step never changes look while the coach is on it. Control = the current step, unchanged.
  const [saveStepVariant, setSaveStepVariant] = useState<TourSaveStepVariant>("control");

  const ready = active && !welcomeOpen;
  const step: Step | null = steps ? steps[i] ?? null : null;

  // Start: once, for a coach who just finished onboarding (or ?tour=1).
  useEffect(() => {
    if (steps || !ready || !tourPending()) return;
    let n = 0;
    const iv = window.setInterval(() => {
      n++;
      const root = rootRef.current;
      const hasClip = !!(root && visibleSave(root));
      if (hasClip || n > 12) {
        window.clearInterval(iv);
        const s = hasClip ? ALL : ALL.filter(x => x === "playbook" || x === "share");
        setSteps(s); setI(0);
        track("tour_started", { steps: s.length, has_clip: hasClip });
      }
    }, 300);
    return () => window.clearInterval(iv);
  }, [ready, steps]);

  const measure = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const save = visibleSave(root);
    const tab = document.querySelector('button[aria-label="Playbook"]');
    const b = root.getBoundingClientRect();
    setRects({ root: { x: 0, y: 0, w: b.width, h: b.height }, save: save ? relRect(save, root) : null, tab: tab ? relRect(tab, root) : null });
  }, []);
  useLayoutEffect(() => {
    if (!step || !ready) return;
    measure();
    const iv = window.setInterval(measure, 400);
    window.addEventListener("resize", measure);
    return () => { window.clearInterval(iv); window.removeEventListener("resize", measure); };
  }, [step, ready, measure]);

  useEffect(() => { if (step) track("tour_step", { step, index: i + 1 }); }, [step, i]);

  // EXP-02: tag coach on Save step and delay the quiet Next button by 3.5 s.
  useEffect(() => {
    if (step !== "save" || !ready) { setSaveNextVisible(false); return; }
    saveStepShownAt.current = Date.now();
    tagExperiment("experiment_exp02_tour_save_step", "delayed_next_v1");
    setSaveStepVariant(getTourSaveStepVariant());
    exposeTourSaveStep();
    setSaveNextVisible(false);
    const timer = window.setTimeout(() => setSaveNextVisible(true), 3500);
    return () => window.clearTimeout(timer);
  }, [step, ready]);

  const finish = useCallback((how: "completed" | "skipped") => {
    markTourDone();
    track(how === "completed" ? "tour_completed" : "tour_skipped", { at: step ?? "none" });
    setSteps(null);
  }, [step]);

  const next = useCallback((style: "selection" | "light" | "medium" = "selection") => {
    tap(style);
    if (!steps) return;
    if (i + 1 >= steps.length) { finish("completed"); return; }
    setI(i + 1); setSwiped(false);
  }, [steps, i, finish]);

  // While the tour waits for a sheet, note whether the real picker / share sheet appeared.
  useEffect(() => {
    if (!step) return;
    const iv = window.setInterval(() => {
      if (awaitingPicker.current && document.querySelector('[data-testid="picker-grid"], [data-testid="clip-share-sheet"]')) sheetSeen.current = true;
    }, 100);
    return () => window.clearInterval(iv);
  }, [step]);
  // Save step: the coach taps the real Save → the real category/subcategory
  // picker opens (tour hides) → when it closes, the tour moves on.
  useEffect(() => {
    if (step !== "save") return;
    const onClick = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (t?.closest(SAVE_SEL)) {
        awaitingPicker.current = true;
        trackTourSaveStep("tour_save_step_save_tapped", { elapsed_ms: Math.max(0, Date.now() - saveStepShownAt.current) });
      }
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [step]);
  useEffect(() => {
    if (ready && !wasActive.current && step === "save" && awaitingPicker.current) {
      const savedNow = !!(rootRef.current && visibleSave(rootRef.current)?.getAttribute("data-testid") === "feed-saved-pill");
      if (savedNow) {
        awaitingPicker.current = false;
        sheetSeen.current = false;
        window.setTimeout(() => next("medium"), 350);
      } else if (sheetSeen.current) {
        // Picker opened and closed without saving — stay on the Save step instead of jumping ahead.
        awaitingPicker.current = false;
        sheetSeen.current = false;
      }
      // else: sign-up sheet closed without signing in (or save still rendering) → stay on the Save step.
    }
    wasActive.current = ready;
  }, [ready, step, next]);
  // A save that completes without opening a picker (e.g. post-sign-in auto-save) still advances the tour.
  useEffect(() => {
    if (step !== "save") return;
    const iv = window.setInterval(() => {
      if (awaitingPicker.current && ready && rootRef.current && document.querySelector('[data-testid="feed-saved-pill"]')) {
        const s = visibleSave(rootRef.current);
        if (s?.getAttribute("data-testid") === "feed-saved-pill") {
          awaitingPicker.current = false;
          sheetSeen.current = false;
          next("medium");
        }
      }
    }, 250);
    return () => window.clearInterval(iv);
  }, [step, ready, next]);

  // Swipe step: the coach swipes up on the overlay → we scroll the real feed.
  const doSwipe = () => {
    if (swiped) return;
    setSwiped(true);
    const root = rootRef.current;
    const sc = scrollerOf(root ? visibleSave(root) : null);
    if (sc) sc.scrollBy({ top: sc.clientHeight, behavior: "smooth" });
    tap("medium");
    window.setTimeout(() => next("selection"), 650);
  };

  // Target missing for >1.2 s (feed emptied, tab bar hidden) — move on rather than trap the coach.
  const missing = (step === "save" && !rects.save) || (step === "playbook" && !rects.tab);
  useEffect(() => {
    if (!missing || !ready) return;
    const t = window.setTimeout(() => next("selection"), 1200);
    return () => window.clearTimeout(t);
  }, [missing, ready, next]);

  const finishWithShare = (open: boolean) => {
    tap(open ? "success" : "light");
    setCelebrate(true);
    finish("completed");
    if (open) {
      onFinished?.("completed", true);
      window.setTimeout(onShareSetup, 900);
    } else {
      window.setTimeout(() => onFinished?.("completed", false), 950);
    }
  };
  useEffect(() => {
    if (!celebrate) return;
    const cv = canvasRef.current, root = rootRef.current;
    let stop: (() => void) | null = null;
    if (cv && root && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      const b = root.getBoundingClientRect();
      stop = burstConfetti(cv, { x: b.width / 2, y: b.height * 0.62, count: 60, durationMs: 1500 });
    }
    const t = window.setTimeout(() => setCelebrate(false), 1600);
    return () => { window.clearTimeout(t); stop?.(); };
  }, [celebrate]);

  if (celebrate) {
    return <div ref={rootRef} style={{ position: "absolute", inset: 0, zIndex: 900, pointerEvents: "none" }}>
      <canvas ref={canvasRef} data-testid="tour-confetti" style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />
    </div>;
  }
  // Keep the root mounted so the start check can measure.
  if (!step || !ready) return <div ref={rootRef} aria-hidden="true" style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: -1 }} />;

  const { root, save, tab } = rects;
  const n = steps!.length, k = i + 1;
  const skip = (
    <button type="button" data-testid="tour-skip" onClick={() => { tap("light"); if (step === "save") trackTourSaveStep("tour_save_step_skip_tapped", { elapsed_ms: Math.max(0, Date.now() - saveStepShownAt.current) }); finish("skipped"); onFinished?.("skipped", false); }}
      style={{ position: "absolute", pointerEvents: "auto", top: "calc(10px + var(--pb-safe-top, env(safe-area-inset-top, 0px)))", right: 14, zIndex: 5,
        minHeight: 36, padding: "0 16px", borderRadius: 999, border: "none", background: "rgba(255,255,255,0.18)", color: "#fff",
        fontFamily: SANS, fontSize: 15, fontWeight: 600, cursor: "pointer", backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)" }}>
      Skip
    </button>
  );

  let body: React.ReactNode = null;
  if (step === "swipe") {
    body = (
      <div data-testid="tour-swipe" className="frt-fade" style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.6)", touchAction: "none", pointerEvents: "auto" }}
        onPointerDown={e => { down.current = { y: e.clientY, t: Date.now() }; }}
        onPointerUp={e => { const d = down.current; down.current = null; if (d && d.y - e.clientY > 40) doSwipe(); }}
        onWheel={e => { if (e.deltaY > 20) doSwipe(); }}>
        <div style={{ position: "absolute", left: 0, right: 0, top: "34%", display: "flex", flexDirection: "column", alignItems: "center" }}>
          {/* TikTok glyph: 82×168 pt phone outline with a play mark, hand loops a swipe up */}
          <div style={{ position: "relative", width: 82, height: 150 }}>
            <div style={{ position: "absolute", inset: 0, borderRadius: 16, border: "3px solid rgba(255,255,255,0.9)", background: "rgba(255,255,255,0.08)" }} />
            <svg width="22" height="24" viewBox="0 0 22 24" style={{ position: "absolute", left: 31, top: 63 }} aria-hidden="true"><path d="M3 2.5v19L20 12z" fill="rgba(255,255,255,0.9)" /></svg>
            <div className="frt-hand-swipe" style={{ position: "absolute", left: 40, top: 92 }}>{HAND(56)}</div>
          </div>
          <div style={{ marginTop: 34, fontFamily: SANS, fontSize: 22, fontWeight: 700, color: "#fff", letterSpacing: "-0.01em", textAlign: "center" }}>
            Swipe up for the next play
          </div>
        </div>
        {skip}
      </div>
    );
  } else if (step === "save" && save) {
    const pad = 6, hole = { x: save.x - pad, y: save.y - pad, w: save.w + pad * 2, h: save.h + pad * 2 };
    const cardW = Math.min(root.w - 32, 340);
    const cardBottom = root.h - hole.y + 14;
    const variantB = saveStepVariant === "variant";
    const onSaveNext = () => {
      track("tour_save_next_tapped", { saved: !!document.querySelector('[data-testid="feed-saved-pill"]'), elapsed_ms: Math.max(0, Date.now() - saveStepShownAt.current) });
      trackTourSaveStep("tour_save_step_continue_tapped", { saved: !!document.querySelector('[data-testid="feed-saved-pill"]'), elapsed_ms: Math.max(0, Date.now() - saveStepShownAt.current) });
      next("light");
    };
    // Variant: tap hand + press ring from the tour's own speed step, landing on the right end of the
    // real Save to Playbook button. pointer-events none, so the tap still reaches the real button.
    const handX = hole.x + hole.w - 78, handY = hole.y + hole.h / 2 - 22;
    // White hand on the burnt-orange EXP-04 pill; forest-ink hand on the white control button, so it shows on both.
    const accentPill = visibleSave(rootRef.current ?? document.body)?.getAttribute("data-save-style") === "accent";
    const handInk = accentPill ? "#fff" : C.ink;
    body = (
      <div data-testid="tour-save" data-save-step-variant={saveStepVariant} className="frt-fade" style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
        <Blockers root={root} hole={hole} />
        <div aria-hidden="true" className="frt-glow" style={{ position: "absolute", left: hole.x, top: hole.y, width: hole.w, height: hole.h, borderRadius: 20,
          boxShadow: "0 0 0 9999px rgba(0,0,0,0.7)", pointerEvents: "none" }} />
        {variantB && (
          <div aria-hidden="true" data-testid="tour-save-hand" style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
            <span className="frt-ring" style={{ position: "absolute", left: handX - 6, top: handY - 6, width: 52, height: 52, borderRadius: 26, border: `2px solid ${accentPill ? "rgba(255,255,255,0.9)" : "rgba(11,36,20,0.75)"}` }} />
            <span className="frt-hand-press" style={{ position: "absolute", left: handX + 14, top: handY + 16, filter: accentPill ? "drop-shadow(0 2px 6px rgba(0,0,0,0.55))" : "drop-shadow(0 1px 2px rgba(255,255,255,0.9))" }}>{HAND(44, handInk)}</span>
          </div>
        )}
        <Card k={k} n={n} bottom={cardBottom} left={(root.w - cardW) / 2} width={cardW} arrowX={hole.x + hole.w / 2 - (root.w - cardW) / 2}
          title="Save your first play"
          body={variantB ? "Tap the Save to Playbook button below. It goes straight to your playbook." : "Tap the glowing Save button below. It goes straight to your playbook."}
          action={saveNextVisible ? (variantB
            ? <button type="button" data-testid="tour-next" className="frt-fade" onClick={onSaveNext} style={nextPill}>Next</button>
            : <button type="button" data-testid="tour-next" className="frt-fade" onClick={onSaveNext} style={quietBtn}>Next</button>) : null} />
        {skip}
      </div>
    );
  } else if (step === "speed") {
    // PLA-42: hands-on. The coach actually holds the bottom middle (0.5x) and then the top right (2x)
    // on the playing clip; the real <video> changes speed while they hold.
    body = (
      <>
        <SpeedDrill root={root} slowY={Math.min(root.h * 0.66, Math.max(root.h * 0.5, save ? save.y - 64 : root.h * 0.6))}
          onDone={() => next("medium")} />
        {skip}
      </>
    );
  } else if (step === "playbook" && tab) {
    const pad = 4, hole = { x: tab.x - pad, y: tab.y - pad, w: tab.w + pad * 2, h: tab.h + pad * 2 };
    const cardW = Math.min(root.w - 32, 340);
    return (
      <div ref={rootRef} data-testid="first-run-tour" data-step={step} style={{ position: "absolute", inset: 0, zIndex: 900, pointerEvents: "none" }}>
        <style>{CSS}</style>
        <div data-testid="tour-playbook" className="frt-fade" style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
          <Blockers root={root} hole={hole} onHole={() => next("light")} />
          <div aria-hidden="true" className="frt-glow" style={{ position: "absolute", left: hole.x, top: hole.y, width: hole.w, height: hole.h, borderRadius: 999,
            boxShadow: "0 0 0 9999px rgba(0,0,0,0.7)", pointerEvents: "none" }} />
          <Card k={k} n={n} bottom={root.h - hole.y + 14} left={(root.w - cardW) / 2} width={cardW} arrowX={hole.x + hole.w / 2 - (root.w - cardW) / 2}
            title="Your playbook" body="Every play you save lands here, sorted by category and subcategory."
            action={<button type="button" data-testid="tour-next" onClick={() => next("light")} style={quietBtn}>Next</button>} />
          {skip}
        </div>
      </div>
    );
  } else if (step === "share") {
    body = (
      <div data-testid="tour-share" className="frt-fade" style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.55)", pointerEvents: "auto" }}>
        <div className="frt-sheet" style={{ position: "absolute", left: 12, right: 12, bottom: "calc(12px + var(--pb-safe-bottom, env(safe-area-inset-bottom, 0px)))",
          background: "#fff", borderRadius: 24, padding: "20px 20px 16px", boxShadow: "0 12px 40px rgba(0,0,0,0.3)", fontFamily: SANS }}>
          <SocialShareVisual width={Math.min(320, root.w - 64)} height={196} />
          <div style={{ marginTop: 16, fontSize: 13, color: C.sub, fontWeight: 500 }}>{k} of {n}</div>
          <div style={{ marginTop: 4, fontSize: 20, lineHeight: "25px", fontWeight: 700, color: C.ink, letterSpacing: "-0.01em" }}>
            Lastly, save plays from social media
          </div>
          <div style={{ marginTop: 6, fontSize: 15, lineHeight: "21px", color: C.sub }}>
            Tap Share on any play, then tap PlaySave. Pin it once and it sits right up front.
          </div>
          <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
            <button type="button" data-testid="tour-notnow" onClick={() => finishWithShare(false)}
              style={{ flex: 1, height: 50, borderRadius: 999, border: "none", background: "rgba(11,36,20,0.07)", color: C.ink, fontFamily: SANS, fontSize: 16, fontWeight: 600, cursor: "pointer" }}>Not now</button>
            <button type="button" data-testid="tour-showme" onClick={() => finishWithShare(true)}
              style={{ flex: 1.4, height: 50, borderRadius: 999, border: "none", background: C.orange, color: "#fff", fontFamily: SANS, fontSize: 16, fontWeight: 600, cursor: "pointer" }}>Show me how</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} data-testid="first-run-tour" data-step={step} style={{ position: "absolute", inset: 0, zIndex: 900, pointerEvents: "none" }}>
      <style>{CSS}</style>
      {body}
    </div>
  );
}

/** PLA-73 variant: the same delayed Next, drawn as a visible secondary pill (Binance / MD Vinyl tour cards). */
const nextPill: React.CSSProperties = { minHeight: 36, margin: "4px 0 6px", padding: "0 20px", borderRadius: 999, border: "1.5px solid rgba(11,36,20,0.22)", background: "rgba(11,36,20,0.06)", color: C.ink, fontFamily: SANS, fontSize: 16, fontWeight: 700, cursor: "pointer" };
const quietBtn: React.CSSProperties = { minHeight: 44, padding: "0 4px 0 16px", background: "none", border: "none", color: C.ink, fontFamily: SANS, fontSize: 16, fontWeight: 700, cursor: "pointer" };

/** Four transparent rects around the hole: taps outside are swallowed, taps inside reach the real control. */
function Blockers({ root, hole, onHole }: { root: R; hole: R; onHole?: () => void }) {
  const s: React.CSSProperties = { position: "absolute", background: "transparent", pointerEvents: "auto" };
  return (
    <>
      <div style={{ ...s, left: 0, top: 0, width: root.w, height: Math.max(0, hole.y) }} />
      <div style={{ ...s, left: 0, top: hole.y + hole.h, width: root.w, height: Math.max(0, root.h - hole.y - hole.h) }} />
      <div style={{ ...s, left: 0, top: hole.y, width: Math.max(0, hole.x), height: hole.h }} />
      <div style={{ ...s, left: hole.x + hole.w, top: hole.y, width: Math.max(0, root.w - hole.x - hole.w), height: hole.h }} />
      {onHole && <div data-testid="tour-hole" onClick={onHole} style={{ ...s, left: hole.x, top: hole.y, width: hole.w, height: hole.h, cursor: "pointer" }} />}
    </>
  );
}

function Card({ k, n, title, body, action, bottom, left, width, arrowX }: { k: number; n: number; title: string; body: string; action: React.ReactNode; bottom: number; left: number; width: number; arrowX: number }) {
  return (
    <div className="frt-card" style={{ position: "absolute", pointerEvents: "auto", left, width, bottom, background: "#fff", borderRadius: 16, padding: "14px 16px 6px",
      boxShadow: "0 10px 32px rgba(0,0,0,0.28)", fontFamily: SANS }}>
      <div style={{ fontSize: 13, color: C.sub, fontWeight: 500 }}>{k} of {n}</div>
      <div style={{ marginTop: 3, fontSize: 18, lineHeight: "23px", fontWeight: 700, color: C.ink, letterSpacing: "-0.01em" }}>{title}</div>
      <div style={{ marginTop: 4, fontSize: 15, lineHeight: "21px", color: C.sub }}>{body}</div>
      <div style={{ display: "flex", justifyContent: "flex-end" }}>{action}</div>
      <span aria-hidden="true" style={{ position: "absolute", bottom: -7, left: Math.max(18, Math.min(width - 18, arrowX)) - 8, width: 16, height: 16, background: "#fff", transform: "rotate(45deg)", borderRadius: 3 }} />
    </div>
  );
}


/** The clip that is on screen right now (the feed renders every card). */
function activeFeedVideo(root: R): HTMLVideoElement | null {
  let best: HTMLVideoElement | null = null, bestArea = 0;
  for (const v of Array.from(document.querySelectorAll("video"))) {
    const r = v.getBoundingClientRect();
    const w = Math.min(r.right, root.w) - Math.max(r.left, 0), h = Math.min(r.bottom, root.h) - Math.max(r.top, 0);
    const a = w > 0 && h > 0 ? w * h * (v.paused ? 0.5 : 1) : 0;
    if (a > bestArea) { best = v; bestArea = a; }
  }
  return best;
}

const HOLD_MS = 900;
type Drill = "slow" | "fast" | "done";

/**
 * Two-step press-and-hold drill on the live clip: hold the bottom middle (0.5x slow-mo),
 * then the top right (2x). While the finger is down the real video plays at that rate,
 * a progress ring fills over 0.9 s with light haptic ticks, and the speed pill shows.
 * Each step completes with a success haptic + check; a release that is too early resets.
 */
function SpeedDrill({ root, slowY, onDone }: { root: R; slowY: number; onDone: () => void }) {
  const [phase, setPhase] = useState<Drill>("slow");
  const [holding, setHolding] = useState(false);
  const [progress, setProgress] = useState(0);
  const [held, setHeld] = useState(false);
  const [early, setEarly] = useState(false);
  const raf = useRef(0);
  const t0 = useRef(0);
  const vid = useRef<HTMLVideoElement | null>(null);
  const heldRef = useRef(false);
  const lastTick = useRef(0);
  const doneRef = useRef(onDone);
  useEffect(() => { doneRef.current = onDone; });
  useEffect(() => () => { cancelAnimationFrame(raf.current); if (vid.current) vid.current.playbackRate = 1; }, []);

  const rate = phase === "fast" ? 2 : 0.5;
  const target = phase === "fast" ? { x: root.w * 0.8, y: root.h * 0.27 } : { x: root.w * 0.5, y: slowY };

  const tick = (now: number) => {
    const p = Math.min(1, (now - t0.current) / HOLD_MS);
    setProgress(p);
    if (now - lastTick.current > 260 && p < 1) { lastTick.current = now; haptic("selection"); }
    if (p >= 1 && !heldRef.current) {
      heldRef.current = true;
      setHeld(true);
      haptic("success");
    }
    if (p < 1) raf.current = requestAnimationFrame(tick);
  };

  const down = (e: React.PointerEvent) => {
    if (phase === "done") return;
    e.preventDefault();
    try { (e.currentTarget as Element).setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    const v = activeFeedVideo(root);
    vid.current = v;
    if (v) { v.playbackRate = rate; if (v.paused) void v.play().catch(() => {}); }
    heldRef.current = false; setHeld(false); setEarly(false);
    setHolding(true); setProgress(0);
    haptic("rigid");
    t0.current = performance.now(); lastTick.current = t0.current;
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(tick);
  };
  const up = () => {
    if (!holding) return;
    cancelAnimationFrame(raf.current);
    setHolding(false);
    if (vid.current) vid.current.playbackRate = 1;
    if (heldRef.current) {
      track("tour_speed_held", { speed: rate });
      if (phase === "slow") window.setTimeout(() => { setPhase("fast"); setHeld(false); setProgress(0); }, 380);
      else { setPhase("done"); window.setTimeout(() => doneRef.current(), 1100); }
    } else {
      setProgress(0); setEarly(true); haptic("warning");
    }
  };

  const R0 = 40, CIRC = 2 * Math.PI * R0;
  const copyTop = phase === "fast" ? Math.min(root.h * 0.44, target.y + 90) : Math.max(root.h * 0.18, Math.min(root.h * 0.3, target.y - 230));
  const pill = holding ? (phase === "fast" ? "2x speed" : "0.5x speed") : null;
  return (
    <div data-testid="tour-speed" data-phase={phase} data-holding={holding ? "1" : "0"} className="frt-fade"
      style={{ position: "absolute", inset: 0, pointerEvents: "auto", touchAction: "none" }}>
      <div aria-hidden="true" style={{ position: "absolute", inset: 0, transition: "background .25s",
        background: phase === "done" ? "rgba(0,0,0,0.6)" : "radial-gradient(circle at " + target.x + "px " + target.y + "px, rgba(0,0,0,0) 62px, rgba(0,0,0," + (holding ? 0.28 : 0.62) + ") 120px)" }} />
      {phase !== "done" ? (
        <>
          <div key={phase} className="frt-card" style={{ position: "absolute", left: 24, right: 24, top: copyTop, textAlign: "center", fontFamily: SANS, color: "#fff", pointerEvents: "none",
            opacity: holding ? 0.35 : 1, transition: "opacity .2s" }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "4px 10px", borderRadius: 999, background: "rgba(255,255,255,0.16)", fontSize: 13, fontWeight: 700 }}>
              Step {phase === "slow" ? 1 : 2} of 2 · {phase === "slow" ? "Slow-mo" : "Fast-forward"}
            </div>
            <div data-testid="tour-speed-title" style={{ marginTop: 10, fontSize: 22, lineHeight: "27px", fontWeight: 800, letterSpacing: "-0.01em" }}>
              {phase === "slow" ? "Press and hold the bottom middle" : "Now press and hold the top right"}
            </div>
            <div style={{ marginTop: 6, fontSize: 16, lineHeight: "21px", color: "rgba(255,255,255,0.82)" }}>
              {early ? "Keep holding until the ring fills." : phase === "slow" ? "Watch the play slow down to 0.5x." : "Watch the play speed up to 2x."}
            </div>
          </div>
          <button type="button" data-testid={phase === "slow" ? "tour-hold-slow" : "tour-hold-fast"} data-haptic="none"
            aria-label={phase === "slow" ? "Press and hold for half speed" : "Press and hold for double speed"}
            onPointerDown={down} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} onContextMenu={e => e.preventDefault()}
            style={{ position: "absolute", left: target.x - 60, top: target.y - 60, width: 120, height: 120, borderRadius: 60, border: "none", padding: 0,
              background: "transparent", cursor: "pointer", touchAction: "none", WebkitUserSelect: "none", userSelect: "none" }}>
            <svg width="120" height="120" viewBox="0 0 120 120" aria-hidden="true" style={{ position: "absolute", inset: 0 }}>
              <circle cx="60" cy="60" r={R0} fill={holding ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.12)"} stroke="rgba(255,255,255,0.45)" strokeWidth="3" />
              <circle cx="60" cy="60" r={R0} fill="none" stroke={held ? "#33D67D" : "#FF8B2E"} strokeWidth="5" strokeLinecap="round"
                strokeDasharray={CIRC} strokeDashoffset={CIRC * (1 - progress)} transform="rotate(-90 60 60)" />
            </svg>
            {!holding && <span className="frt-ring" aria-hidden="true" style={{ position: "absolute", left: 16, top: 16, width: 88, height: 88, borderRadius: 44, border: "2px solid rgba(255,255,255,0.9)" }} />}
            <span style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontFamily: SANS, fontSize: 22, fontWeight: 800 }}>
              {held ? "✓" : phase === "slow" ? "0.5×" : "2×"}
            </span>
            {!holding && <span className="frt-hand-press" aria-hidden="true" style={{ position: "absolute", left: 58, top: 62 }}>{HAND(44)}</span>}
          </button>
          {pill && (
            <div data-testid="tour-speed-pill" style={{ position: "absolute", left: "50%", transform: "translateX(-50%)",
              top: phase === "fast" ? target.y + 70 : target.y - 104, display: "flex", alignItems: "center", gap: 7, padding: "8px 14px", borderRadius: 999,
              background: "rgba(0,0,0,0.6)", border: "1px solid rgba(255,255,255,0.18)", color: "#fff", fontFamily: SANS, fontSize: 15, fontWeight: 700, pointerEvents: "none" }}>
              {pill} {phase === "fast" ? "▶▶" : "▶"}
            </div>
          )}
        </>
      ) : (
        <div data-testid="tour-speed-done" className="frt-card" style={{ position: "absolute", left: 24, right: 24, top: "36%", textAlign: "center", fontFamily: SANS, color: "#fff" }}>
          <div style={{ width: 72, height: 72, borderRadius: 36, background: "#1A7338", margin: "0 auto", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <svg width="34" height="28" viewBox="0 0 12 10" fill="none"><path d="M1.5 5.2 4.5 8.2 10.5 1.8" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
          </div>
          <div style={{ marginTop: 16, fontSize: 22, fontWeight: 800 }}>You've got it!</div>
          <div style={{ marginTop: 6, fontSize: 16, color: "rgba(255,255,255,0.82)" }}>Hold the bottom for 0.5x, the top right for 2x.</div>
        </div>
      )}
    </div>
  );
}

// Loops measured from TikTok (2.0 s: 1.13 s up, 0.40 s back) and the Instagram/Pinterest press ring.
const CSS = `
.frt-fade { animation: frtFade .25s ease-out .1s both; }
@keyframes frtFade { from { opacity: 0; } to { opacity: 1; } }
.frt-hand-swipe { animation: frtSwipe 2s cubic-bezier(.45,0,.55,1) .3s infinite; }
@keyframes frtSwipe { 0%,8% { transform: translateY(0); opacity: 1; } 64% { transform: translateY(-60px); opacity: 1; } 70% { transform: translateY(-60px); opacity: .9; } 90%,100% { transform: translateY(0); opacity: 1; } }
.frt-ring { animation: frtRing 2.2s ease-out infinite; }
@keyframes frtRing { 0% { transform: scale(.7); opacity: 0; } 15% { transform: scale(1); opacity: 1; } 55% { transform: scale(1); opacity: 1; } 75% { transform: scale(1.25); opacity: 0; } 100% { opacity: 0; } }
.frt-hand-press { animation: frtPress 2.2s cubic-bezier(.32,.72,0,1) infinite; }
@keyframes frtPress { 0% { transform: translate(14px,14px); opacity: 0; } 12% { transform: translate(0,0); opacity: 1; } 55% { transform: translate(0,0) scale(.94); opacity: 1; } 75%,100% { transform: translate(14px,14px); opacity: 0; } }
.frt-glow { animation: frtGlow 1.6s ease-in-out infinite; }
@keyframes frtGlow { 0%,100% { outline: 2px solid rgba(255,255,255,0.95); outline-offset: 0; } 50% { outline: 2px solid rgba(255,255,255,0.35); outline-offset: 5px; } }
.frt-card { animation: frtCard .32s cubic-bezier(.32,.72,0,1) .1s both; }
@keyframes frtCard { from { opacity: 0; transform: translateY(8px) scale(.98); } to { opacity: 1; transform: none; } }
.frt-sheet { animation: frtSheet .42s cubic-bezier(.32,.72,0,1) both; }
@keyframes frtSheet { from { transform: translateY(110%); } to { transform: none; } }
@media (prefers-reduced-motion: reduce) { .frt-hand-swipe, .frt-ring, .frt-hand-press, .frt-glow { animation: none !important; } }
`;
