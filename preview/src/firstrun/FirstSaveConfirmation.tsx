/**
 * PLA-70 arms B/C — post-first-save playbook confirmation for a logged-out coach.
 * Reuses the onboarding celebration (QsCelebrate, "It's in your playbook!"): Apple Pay-style
 * check draw, Duolingo-style confetti burst in PlaySave colours, folder chip.
 * Buttons: "Show in Playbook" (Will's preferred post-save action) and "Continue".
 */
import { useEffect } from "react";
import { haptic } from "../lib/nativeBridge";

export default function FirstSaveConfirmation({
  folder, onContinue, onShowInPlaybook,
}: { folder: string; onContinue: () => void; onShowInPlaybook: () => void }) {
  useEffect(() => { haptic("success"); }, []);
  const colors = ["#B84400", "#1A7338", "#FFFFFF", "#F3F8F1", "#F08A3C"];
  const bits = Array.from({ length: 30 }, (_, i) => {
    const a = (i / 30) * Math.PI * 2 + (i % 3) * 0.2;
    const r = 110 + ((i * 37) % 90);
    return { dx: Math.cos(a) * r, dy: Math.sin(a) * r - 40, rot: ((i * 53) % 360) - 180, c: colors[i % colors.length], w: i % 2 ? 8 : 6, h: i % 2 ? 12 : 6, d: (i % 5) * 18 };
  });
  const sans = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif";
  return (
    <div data-testid="first-save-confirmation" role="dialog" aria-modal="true" aria-labelledby="fsc-title"
      style={{ position: "fixed", inset: 0, zIndex: 410, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
        background: "#0B2414", color: "#fff", padding: "calc(24px + var(--pb-safe-top, env(safe-area-inset-top, 0px))) 28px 24px", overflow: "hidden", fontFamily: sans }}>
      <style>{`
        @keyframes fscPop{from{transform:scale(.6);opacity:0}to{transform:scale(1);opacity:1}}
        @keyframes fscDrawC{to{stroke-dashoffset:0}}
        @keyframes fscDrawK{to{stroke-dashoffset:0}}
        @keyframes fscConfetti{from{transform:translate3d(0,0,0) rotate(0);opacity:1}to{transform:translate3d(var(--dx),calc(var(--dy) + 160px),0) rotate(var(--r));opacity:0}}
        @keyframes fscIn{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
      `}</style>
      <div style={{ position: "relative", width: 112, height: 112, animation: "fscPop .6s cubic-bezier(.34,1.56,.64,1) both" }}>
        {bits.map((b, i) => (
          <span key={i} aria-hidden="true" style={{ position: "absolute", left: 56 - b.w / 2, top: 56 - b.h / 2, width: b.w, height: b.h, borderRadius: b.w === b.h ? 3 : 2,
            background: b.c, ["--dx" as string]: `${b.dx}px`, ["--dy" as string]: `${b.dy}px`, ["--r" as string]: `${b.rot}deg`,
            animation: `fscConfetti 1.3s cubic-bezier(.2,.7,.3,1) ${250 + b.d}ms both` } as React.CSSProperties} />
        ))}
        <svg width="112" height="112" viewBox="0 0 100 100" aria-hidden="true" style={{ position: "relative" }}>
          <circle cx="50" cy="50" r="45" fill="#1A7338" />
          <circle cx="50" cy="50" r="45" fill="none" stroke="#fff" strokeOpacity=".35" strokeWidth="3" strokeDasharray="290" strokeDashoffset="290"
            style={{ animation: "fscDrawC .45s ease-out forwards", transform: "rotate(-90deg)", transformOrigin: "50% 50%" }} />
          <path d="M30 51 44 64 71 36" fill="none" stroke="#fff" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" strokeDasharray="80" strokeDashoffset="80"
            style={{ animation: "fscDrawK .32s ease-out .32s forwards" }} />
        </svg>
      </div>
      <h1 id="fsc-title" data-testid="first-save-confirmation-title" style={{ margin: "28px 0 0", fontSize: "clamp(28px, 4vh, 34px)", fontWeight: 700, letterSpacing: "-0.02em", textAlign: "center", animation: "fscIn .4s ease .25s both" }}>
        It's in your playbook!
      </h1>
      <div data-testid="first-save-confirmation-folder" style={{ marginTop: 14, display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 12px", borderRadius: 999, background: "rgba(255,255,255,0.12)", fontSize: 15, animation: "fscIn .4s ease .33s both" }}>
        {folder}
      </div>
      <div style={{ position: "absolute", left: 20, right: 20, bottom: "calc(20px + var(--pb-safe-bottom, env(safe-area-inset-bottom, 0px)))", display: "flex", flexDirection: "column", gap: 12 }}>
        <button type="button" data-testid="first-save-show-playbook" onClick={onShowInPlaybook}
          style={{ height: 52, borderRadius: 999, border: "none", background: "#fff", color: "#0B2414", fontSize: 17, fontWeight: 700, fontFamily: sans, cursor: "pointer" }}>
          Show in Playbook
        </button>
        <button type="button" data-testid="first-save-continue" onClick={onContinue}
          style={{ height: 52, borderRadius: 999, border: "1px solid rgba(255,255,255,0.35)", background: "transparent", color: "#fff", fontSize: 17, fontWeight: 600, fontFamily: sans, cursor: "pointer" }}>
          Continue
        </button>
      </div>
    </div>
  );
}
