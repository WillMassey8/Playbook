/**
 * PLA-32 "You're in" — shown once right after a successful purchase or restore
 * from a paywall. Reverse-engineered (see /workspace/pla32/refs/specs.md):
 *
 *  Opal "You're all set up. Welcome to Opal!" (60fps.design, measured @2.214 px/pt)
 *    • circular reveal from the centre, 0.27 s (Opal 2.16 → 2.43 s)
 *    • brand hero in the upper ~45 %
 *    • 36 pt check circle centred at 64 % of the height, appears +0.53 s
 *    • sparse confetti from the centre at +0.80 s, cleared ~1.6 s later
 *    • two centred 20 pt semibold lines, 24 pt line pitch, 37 pt under the check, +1.07 s
 *  Duolingo "Welcome to Super Duolingo!" → full-width bottom CTA ("LET'S GO") to dismiss.
 *
 *  PlaySave mapping: field-green brand background (the launch-screen colour), the
 *  "PlaySave" Playfair wordmark + orange route as the hero (same mark as the
 *  splash), chalk check, chalk copy, chalk "Let's go" pill. One success haptic
 *  when the confetti fires (Apple HIG: notification haptic = task outcome).
 */
import { useEffect, useRef, useState } from "react";
import { burstConfetti } from "./confetti";
import { tap } from "./haptics";
import { coachLabel } from "../lib/coachName";
import { track } from "../lib/analytics";
import { setWelcomeOpen as setOpenFlag } from "./welcomeState";

const C = { chalk: "#F3F8F1", ink: "#0B2414", orange: "#B84400", orange2: "#FF8B2E", field: "#1A7338", fieldDeep: "#145C2C" };
const SANS = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif";
const SERIF = "'Playfair Display', Georgia, serif";

/** Paywall surfaces whose Restore should celebrate (Profile's Restore keeps its toast). */
const PAYWALL_SEL = '[data-testid="qs-paywall"], [data-testid="limit-paywall"], [data-testid="upgrade-sheet"]';

function reducedMotion() {
  try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
}

export default function WelcomeAboard({ onContinue }: { onContinue?: () => void }) {
  const [show, setShow] = useState<null | { plan: string }>(null);
  const [leaving, setLeaving] = useState(false);
  const [label, setLabel] = useState("Coach");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const checkRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onResult = (e: Event) => {
      const d = (e as CustomEvent<{ success?: boolean; plan?: string }>).detail;
      if (!d?.success) return;
      const plan = d.plan ?? "unknown";
      // A Restore from Profile already says "Subscription restored ✓"; only a
      // paywall Restore (or any purchase) gets the welcome moment.
      if (plan === "restore" && !document.querySelector(PAYWALL_SEL)) return;
      // Let onboarding store the typed name first (finish() runs on the same event).
      window.setTimeout(() => { setLabel(coachLabel()); setLeaving(false); setShow({ plan }); }, 60);
    };
    window.addEventListener("pb-purchase-result", onResult as EventListener);
    return () => window.removeEventListener("pb-purchase-result", onResult as EventListener);
  }, []);

  useEffect(() => {
    if (!show) return;
    setOpenFlag(true);
    track("welcome_aboard_shown", { plan: show.plan });
    const rm = reducedMotion();
    let stop: (() => void) | null = null;
    const t = window.setTimeout(() => {
      tap("success");
      const cv = canvasRef.current, ck = checkRef.current, root = rootRef.current;
      if (!rm && cv && ck && root) {
        const r = ck.getBoundingClientRect(), rr = root.getBoundingClientRect();
        stop = burstConfetti(cv, { x: r.left - rr.left + r.width / 2, y: r.top - rr.top + r.height / 2, count: 72, durationMs: 1600 });
      }
    }, rm ? 200 : 800);
    return () => { window.clearTimeout(t); stop?.(); };
  }, [show]);

  if (!show) return null;
  const close = () => {
    if (leaving) return;
    tap("medium");
    track("welcome_aboard_continue", { plan: show.plan });
    setLeaving(true);
    window.setTimeout(() => { setShow(null); setLeaving(false); setOpenFlag(false); onContinue?.(); }, 260);
  };
  const name = label === "Coach" ? "Coach" : label;

  return (
    <div ref={rootRef} data-testid="welcome-aboard" role="dialog" aria-modal="true" aria-labelledby="wa-title"
      className={`wa-root${leaving ? " wa-leave" : ""}`}
      style={{ position: "absolute", inset: 0, zIndex: 1200, overflow: "hidden", fontFamily: SANS, color: C.chalk,
        background: `radial-gradient(120% 70% at 50% 30%, ${C.field} 0%, ${C.fieldDeep} 100%)` }}>
      <style>{CSS}</style>
      {/* Hero: the splash wordmark ("PlaySave", Playfair) + orange route under "Save" */}
      <div className="wa-hero" style={{ position: "absolute", left: 0, right: 0, top: "27%", display: "flex", flexDirection: "column", alignItems: "center" }}>
        <div style={{ position: "relative", fontFamily: SERIF, fontWeight: 500, fontSize: "clamp(52px, 16vw, 68px)", letterSpacing: "-0.015em", lineHeight: 1 }}>
          Play<span style={{ position: "relative" }}>Save
            <svg aria-hidden="true" viewBox="0 0 120 22" preserveAspectRatio="none"
              style={{ position: "absolute", left: "-2%", right: "-14%", width: "116%", bottom: "-0.42em", height: "0.36em", overflow: "visible" }}>
              <path className="wa-route" d="M2 14 C 30 20, 70 20, 104 8" fill="none" stroke={C.orange2} strokeWidth="4.2" strokeLinecap="round" />
              <path className="wa-route-head" d="M96 4 L106 7.5 L100 16" fill="none" stroke={C.orange2} strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
        </div>
      </div>
      <canvas ref={canvasRef} aria-hidden="true" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }} />
      {/* Check (36 pt) at 64 % of the height */}
      <div ref={checkRef} className="wa-check" data-testid="welcome-check"
        style={{ position: "absolute", left: "50%", top: "64%", width: 36, height: 36, marginLeft: -18, marginTop: -18, borderRadius: 18,
          background: C.chalk, display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "0 6px 24px rgba(0,0,0,0.18)" }}>
        <svg width="16" height="13" viewBox="0 0 16 13" fill="none" aria-hidden="true">
          <path d="M1.8 6.8 6 11 14.2 2" stroke={C.field} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
      {/* Copy: two centred 20 pt semibold lines, 24 pt pitch, 37 pt under the check */}
      <div className="wa-copy" style={{ position: "absolute", left: 24, right: 24, top: "calc(64% + 18px + 37px)", textAlign: "center",
        fontSize: 20, lineHeight: "24px", fontWeight: 600, letterSpacing: "-0.01em" }}>
        <div id="wa-title" data-testid="welcome-title">You&rsquo;re in.</div>
        <div data-testid="welcome-sub" style={{ maxWidth: 300, margin: "0 auto" }}>Welcome to the PlaySave team, {name}!</div>
      </div>
      {/* Duolingo-style bottom CTA */}
      <div className="wa-cta" style={{ position: "absolute", left: 16, right: 16, bottom: "calc(12px + var(--pb-safe-bottom, env(safe-area-inset-bottom, 0px)))" }}>
        <button type="button" data-testid="welcome-continue" onClick={close} className="wa-press"
          style={{ width: "100%", height: 56, borderRadius: 999, border: "none", background: C.chalk, color: C.ink,
            fontFamily: SANS, fontSize: 17, fontWeight: 600, letterSpacing: "-0.01em", cursor: "pointer" }}>
          Let&rsquo;s go
        </button>
      </div>
    </div>
  );
}

// Timeline (s after open), Opal-measured: reveal 0–0.27 · hero 0.27 · check 0.53 · confetti 0.80 · copy 1.07 · CTA 1.40
const CSS = `
.wa-root { animation: waReveal .27s cubic-bezier(.2,.8,.2,1) both; }
@keyframes waReveal { from { clip-path: circle(0% at 50% 45%); } to { clip-path: circle(150% at 50% 45%); } }
.wa-hero { animation: waHero .42s cubic-bezier(.32,.72,0,1) .22s both; }
@keyframes waHero { from { opacity: 0; transform: scale(.92); } to { opacity: 1; transform: none; } }
.wa-route { stroke-dasharray: 120; stroke-dashoffset: 120; animation: waDraw .34s ease-out .55s forwards; }
.wa-route-head { opacity: 0; animation: waFade .12s ease-out .86s forwards; }
@keyframes waDraw { to { stroke-dashoffset: 0; } }
.wa-check { animation: waPop .5s cubic-bezier(.34,1.56,.64,1) .53s both; }
@keyframes waPop { from { opacity: 0; transform: scale(.4); } to { opacity: 1; transform: none; } }
.wa-copy { animation: waUp .32s cubic-bezier(.32,.72,0,1) 1.07s both; }
.wa-cta { animation: waUp .32s cubic-bezier(.32,.72,0,1) 1.4s both; }
@keyframes waUp { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes waFade { to { opacity: 1; } }
.wa-press { transition: transform .18s cubic-bezier(.32,.72,0,1), opacity .18s; }
.wa-press:active { transform: scale(.97); opacity: .9; }
.wa-leave { animation: waOut .26s ease-in both !important; }
@keyframes waOut { to { opacity: 0; transform: scale(1.02); } }
@media (prefers-reduced-motion: reduce) {
  .wa-root, .wa-hero, .wa-check, .wa-copy, .wa-cta { animation: waFade .2s ease-out both !important; opacity: 0; }
  .wa-route { stroke-dashoffset: 0; animation: none; } .wa-route-head { opacity: 1; animation: none; }
}
`;
