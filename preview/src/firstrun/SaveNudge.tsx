/**
 * PLA-55 save nudge (Feed).
 * After the first-run tour is done or skipped, a coach who has never saved or
 * shared a play and has swiped to at least 3 new clips sees a light version of
 * the tour's Save step on a clip they have watched for more than 2 s:
 * the Cal AI-style coach card with an arrow + the Revolut-style glow around the
 * real Save button, but no dim and no blockers (the clip keeps playing, swipes
 * and taps still work).
 * Frequency: once per app session, 3 times in total, never after a save or share.
 */
import { useEffect, useRef, useState } from "react";
import { tap } from "./haptics";
import { tourPending } from "./flags";
import { useWelcomeOpen } from "./welcomeState";
import { track, tagExperiment } from "../lib/analytics";
import { nudgeState } from "./saveNudgeState";
import { exposeNudgeExperiment, nudgeVariant, type NudgeVariant } from "../lib/saveNudgeExperiment";

const C = { ink: "#0B2414", sub: "#55705E" };
const SANS = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif";
const SAVE_SEL = '[data-testid="feed-save"], [data-testid="feed-saved-pill"]';
const COUNT_KEY = "playbook.saveNudge.shown.v1";
const ACTED_KEY = "playbook.saveNudge.acted.v1";
const MAX_TOTAL = 3;
const MIN_SWIPES = 3;
const WATCH_MS = 2000;
const TICK_MS = 200;

/** Sheets, pickers, paywalls and pop-ups the nudge must never show over. */
const OVERLAY_SEL = [
  '[data-testid="picker-grid"]', '[data-testid="picker-list"]', '[data-testid="clip-share-sheet"]',
  '[data-testid="post-tour-school-onboarding"]', '[data-testid="signup-gate"]', '[data-testid="limit-paywall"]', '[data-testid="upgrade-sheet"]',
  '[data-testid="qs-paywall"]', '[data-testid="qs-free-sheet"]', '[data-testid="review-prompt"]',
  '[data-testid="welcome-aboard"]', '[data-testid="first-run-tour"][data-step]', '[role="dialog"]',
  '[aria-modal="true"]',
].join(", ");

type R = { x: number; y: number; w: number; h: number };

// Per app session (a fresh page load of the app).
let shownThisSession = false;

function lsGet(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }
function shownTotal(): number { const n = Number(lsGet(COUNT_KEY) ?? "0"); return Number.isFinite(n) ? n : 0; }

let directAction = false;
function markActed() { lsSet(ACTED_KEY, "1"); }

/** The coach has saved or shared a play (now or earlier on this device). */
function hasSavedOrShared(): boolean {
  if (lsGet(ACTED_KEY) === "1") return true;
  try {
    const plays = JSON.parse(lsGet("playbook.userPlays.v1") ?? "[]");
    if (Array.isArray(plays) && plays.length > 0) { markActed(); return true; }
  } catch { /* ignore */ }
  if (document.querySelector('[data-testid="feed-saved-pill"]')) { markActed(); return true; }
  return false;
}

function tourRunning(): boolean {
  // The confetti after the tour finishes is not part of the tour; swipes right after count.
  return tourPending() || !!document.querySelector('[data-testid="first-run-tour"][data-step]');
}

function overlayOpen(): boolean { return !!document.querySelector(OVERLAY_SEL); }

function visibleSave(): Element | null {
  for (const el of Array.from(document.querySelectorAll(SAVE_SEL))) {
    const r = el.getBoundingClientRect();
    const cy = r.top + r.height / 2;
    if (r.width > 0 && cy > 0 && cy < window.innerHeight) return el;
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

function activeVideo(sc: HTMLElement): HTMLVideoElement | null {
  const b = sc.getBoundingClientRect();
  let best: HTMLVideoElement | null = null, bestArea = 0;
  for (const v of Array.from(sc.querySelectorAll("video"))) {
    const r = v.getBoundingClientRect();
    const w = Math.min(r.right, b.right) - Math.max(r.left, b.left), h = Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top);
    const a = w > 0 && h > 0 ? w * h * (v.paused ? 0.5 : 1) : 0;
    if (a > bestArea) { best = v; bestArea = a; }
  }
  return best;
}

function clipIndex(sc: HTMLElement): number {
  return sc.clientHeight ? Math.round(sc.scrollTop / sc.clientHeight) : 0;
}

export default function SaveNudge({ active }: { active: boolean }) {
  const welcomeOpen = useWelcomeOpen();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [shown, setShown] = useState<{ index: number; save: R; root: R; variant: NudgeVariant | null } | null>(null);
  const shownRef = useRef(shown);
  useEffect(() => { shownRef.current = shown; }, [shown]);

  // Swipe counting + watch timer.
  const swipes = useRef(0);
  const counting = useRef(false);      // tour finished (or no tour) and counting started
  const lastIdx = useRef<number | null>(null);
  const watchIdx = useRef<number | null>(null);
  const watched = useRef(0);           // continuous ms the current clip has played
  const lastTime = useRef<number | null>(null);
  const lastWall = useRef(0);

  const dismiss = (reason: string) => {
    if (!shownRef.current) return;
    nudgeState.onScreen = false;
    track("save_nudge_dismissed", { reason, clip_index: shownRef.current.index, ...(shownRef.current.variant ? { exp06_variant: shownRef.current.variant } : {}) });
    shownRef.current = null;
    setShown(null);
  };
  const dismissRef = useRef(dismiss);
  useEffect(() => { dismissRef.current = dismiss; });

  // A save or share anywhere ends the nudge for good.
  useEffect(() => {
    const onActed = () => { markActed(); if (shownRef.current) dismissRef.current("saved"); };
    window.addEventListener("pb-free-saved", onActed);
    window.addEventListener("pb-coach-shared", onActed);
    return () => { window.removeEventListener("pb-free-saved", onActed); window.removeEventListener("pb-coach-shared", onActed); };
  }, []);

  useEffect(() => {
    const iv = window.setInterval(() => {
      const now = Date.now();
      const dtWall = lastWall.current ? Math.min(1000, now - lastWall.current) : TICK_MS;
      lastWall.current = now;

      // Tour still to come or running: don't count yet; start fresh when it ends.
      if (tourRunning()) {
        nudgeVariant();
        counting.current = false; swipes.current = 0; lastIdx.current = null;
        watchIdx.current = null; watched.current = 0; lastTime.current = null;
        if (shownRef.current) dismissRef.current("tour");
        return;
      }
      const save = visibleSave();
      const sc = scrollerOf(save);
      const onFeed = active && !welcomeOpen && !!save && !!sc;
      if (!sc) { if (shownRef.current && !active) dismissRef.current("left_feed"); return; }
      const idx = clipIndex(sc);

      if (!counting.current) { counting.current = true; lastIdx.current = idx; watchIdx.current = idx; watched.current = 0; lastTime.current = null; }

      if (lastIdx.current != null && idx !== lastIdx.current) {
        swipes.current += 1;
        lastIdx.current = idx;
        if (shownRef.current) dismissRef.current("swipe");
      }
      if (watchIdx.current !== idx) { watchIdx.current = idx; watched.current = 0; lastTime.current = null; }

      // Continuous playback time of the clip on screen.
      const v = activeVideo(sc);
      if (!onFeed || document.hidden) {
        watched.current = 0; lastTime.current = null;
      } else if (v) {
        const t = v.currentTime;
        if (!v.paused && !v.ended) {
          if (lastTime.current != null) {
            const d = t - lastTime.current;
            // Normal advance, or a loop back to the start (still continuous watching).
            if (d > 0 && d < 1.5) watched.current += d * 1000;
            else if (d <= 0 && t < 1) watched.current += dtWall;
          }
        } else watched.current = 0;
        lastTime.current = t;
      } else {
        // Embedded player (no <video>): time on screen.
        watched.current += dtWall;
      }

      // While showing: keep the glow on the Save button, hide if something opens over it.
      if (shownRef.current) {
        if (!onFeed) { dismissRef.current("left_feed"); return; }
        if (overlayOpen()) { dismissRef.current("overlay"); return; }
        if (hasSavedOrShared()) { dismissRef.current("saved"); return; }
        const root = rootRef.current;
        if (root && save) {
          const a = save.getBoundingClientRect(), b = root.getBoundingClientRect();
          const s = shownRef.current;
          const nr = { x: a.left - b.left, y: a.top - b.top, w: a.width, h: a.height };
          if (Math.abs(nr.y - s.save.y) > 0.5 || Math.abs(nr.x - s.save.x) > 0.5 || Math.abs(b.height - s.root.h) > 0.5) {
            setShown({ ...s, index: s.index, save: nr, root: { x: 0, y: 0, w: b.width, h: b.height } });
          }
        }
        return;
      }

      // Decide whether to show.
      if (!onFeed || shownThisSession || watched.current <= WATCH_MS) return;
      if (shownTotal() >= MAX_TOTAL || hasSavedOrShared() || overlayOpen()) return;
      if (save!.getAttribute("data-testid") !== "feed-save") return;
      // Both arms are enrolled at the same point, before the control arm waits for swipes.
      const variant = exposeNudgeExperiment();
      if (variant !== "early_action" && swipes.current < MIN_SWIPES) return;
      const root = rootRef.current;
      if (!root) return;
      const a = save!.getBoundingClientRect(), b = root.getBoundingClientRect();
      shownThisSession = true;
      lsSet(COUNT_KEY, String(shownTotal() + 1));
      nudgeState.onScreen = true;
      track("save_nudge_shown", { clip_index: idx, swipes: swipes.current, ...(variant ? { exp06_variant: variant } : {}) });
      if (!variant) tagExperiment("experiment_exp01_save_nudge", "shown");
      tap("light");
      setShown({ index: idx, save: { x: a.left - b.left, y: a.top - b.top, w: a.width, h: a.height }, root: { x: 0, y: 0, w: b.width, h: b.height }, variant });
    }, TICK_MS);
    return () => window.clearInterval(iv);
  }, [active, welcomeOpen]);

  // Taps: Save = tapped (the normal save flow runs), anywhere else outside the card = dismissed.
  useEffect(() => {
    if (!shown) return;
    let downAt: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => { downAt = { x: e.clientX, y: e.clientY }; };
    const onClick = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (t?.closest(SAVE_SEL)) {
        if (!shownRef.current) return;
        nudgeState.onScreen = false;
        nudgeState.saveTap = true;
        window.setTimeout(() => { nudgeState.saveTap = false; }, 1500);
        track("save_nudge_tapped", { clip_index: shownRef.current.index, ...(shownRef.current.variant ? { exp06_variant: shownRef.current.variant, source: directAction ? "card_action" : "feed_save" } : {}) });
        shownRef.current = null;
        setShown(null);
        return;
      }
      if (t?.closest('[data-testid="save-nudge-card"]')) return;
      // A swipe ends as a click on some browsers only if it didn't move; ignore drags.
      if (downAt && (Math.abs(e.clientX - downAt.x) > 10 || Math.abs(e.clientY - downAt.y) > 10)) return;
      dismissRef.current("tap_outside");
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("click", onClick, true);
    return () => { document.removeEventListener("pointerdown", onDown, true); document.removeEventListener("click", onClick, true); };
  }, [shown]);

  useEffect(() => () => { nudgeState.onScreen = false; }, []);

  if (!shown) return <div ref={rootRef} aria-hidden="true" style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: -1 }} />;

  const { root, save } = shown;
  const pad = 6, hole = { x: save.x - pad, y: save.y - pad, w: save.w + pad * 2, h: save.h + pad * 2 };
  const cardW = Math.min(root.w - 32, 340);
  const cardLeft = (root.w - cardW) / 2;
  const arrowX = hole.x + hole.w / 2 - cardLeft;
  return (
    <div ref={rootRef} data-testid="save-nudge" data-clip-index={shown.index} role="status" aria-live="polite"
      style={{ position: "absolute", inset: 0, zIndex: 380, pointerEvents: "none" }}>
      <style>{NUDGE_CSS}</style>
      {/* Revolut-style glow around the real Save button, without the tour's dim */}
      <div aria-hidden="true" className="psn-glow" style={{ position: "absolute", left: hole.x, top: hole.y, width: hole.w, height: hole.h,
        borderRadius: 20, pointerEvents: "none" }} />
      {/* Cal AI-style coach card with an arrow pointing at Save */}
      <div data-testid="save-nudge-card" data-variant={shown.variant ?? undefined} className="psn-card" style={{ position: "absolute", pointerEvents: "auto", left: cardLeft, width: cardW,
        bottom: root.h - hole.y + 14, background: "#fff", borderRadius: 16, padding: "14px 16px 14px",
        boxShadow: "0 10px 32px rgba(0,0,0,0.28)", fontFamily: SANS }}>
        {shown.variant === "early_action" ? (
          <>
            <div style={{ fontSize: 18, lineHeight: "23px", fontWeight: 700, color: C.ink, letterSpacing: "-0.01em" }}>Save your favorites in one place</div>
            <div style={{ marginTop: 4, fontSize: 15, lineHeight: "21px", color: C.sub }}>Save plays as you browse to keep them in your playbook.</div>
            <button type="button" data-testid="save-nudge-action" onClick={() => {
              const target = visibleSave();
              if (!target || target.getAttribute("data-testid") !== "feed-save") return;
              tap("light");
              directAction = true;
              try { (target as HTMLElement).click(); } finally { directAction = false; }
            }} style={{ marginTop: 12, width: "100%", minHeight: 44, border: "none", borderRadius: 12,
              background: "#0B2414", color: "#F3F8F1", fontFamily: SANS, fontSize: 16, fontWeight: 600, cursor: "pointer" }}>
              Save to Playbook
            </button>
          </>
        ) : (
          <>
            <div style={{ fontSize: 18, lineHeight: "23px", fontWeight: 700, color: C.ink, letterSpacing: "-0.01em" }}>Save this play</div>
            <div style={{ marginTop: 4, fontSize: 15, lineHeight: "21px", color: C.sub }}>Tap Save to keep it in your playbook.</div>
          </>
        )}
        <span aria-hidden="true" style={{ position: "absolute", bottom: -7, left: Math.max(18, Math.min(cardW - 18, arrowX)) - 8, width: 16, height: 16,
          background: "#fff", transform: "rotate(45deg)", borderRadius: 3 }} />
      </div>
    </div>
  );
}

const NUDGE_CSS = `
.psn-glow { animation: psnGlow 1.6s ease-in-out infinite, psnIn .25s ease-out both; outline: 2px solid rgba(255,255,255,0.95); outline-offset: 0;
  box-shadow: 0 0 18px 4px rgba(255,255,255,0.45); }
@keyframes psnGlow { 0%,100% { outline: 2px solid rgba(255,255,255,0.95); outline-offset: 0; } 50% { outline: 2px solid rgba(255,255,255,0.35); outline-offset: 5px; } }
@keyframes psnIn { from { opacity: 0; } to { opacity: 1; } }
.psn-card { animation: psnCard .32s cubic-bezier(.32,.72,0,1) .05s both; }
@keyframes psnCard { from { opacity: 0; transform: translateY(8px) scale(.98); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .psn-glow, .psn-card { animation: none !important; } }
`;
