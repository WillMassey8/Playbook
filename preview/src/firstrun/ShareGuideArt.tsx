/**
 * PLA-42: share-bar guide visuals (web mirror of the native ShareSetupPromptView).
 *
 *  • PinGuideVisual  — the 4 steps the coach does inside the iOS share sheet, acted out:
 *                      swipe the app row all the way right → tap More → tap Edit →
 *                      tap the green + next to PlaySave. Sized to fit the top ~42 % of
 *                      the screen while the real share sheet covers the rest.
 *  • SocialShareVisual — what saving looks like afterwards: a play on social media →
 *                      Share → PlaySave sitting first in the pinned apps row, glowing,
 *                      tapped → "Saved to PlaySave".
 * Pure CSS/React (no video), so it never sticks on a splash frame.
 */
import { useEffect, useState } from "react";

const C = { chalk: "#F3F8F1", ink: "#0B2414", orange: "#B84400", orange2: "#FF8B2E", field: "#1A7338", sub: "#55705E" };
const SANS = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif";

// eslint-disable-next-line react-refresh/only-export-components
export const PIN_STEPS = [
  "Swipe the app row all the way right",
  "Tap More",
  "Tap Edit",
  "Tap the green + next to PlaySave",
] as const;
export const PIN_STEP_MS = 2600;

function useReduced(): boolean {
  const [r, setR] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const m = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!m) return;
    const on = () => setR(m.matches);
    m.addEventListener?.("change", on);
    return () => m.removeEventListener?.("change", on);
  }, []);
  return r;
}

/** Cycles 0..n-1 every ms (or holds at "fixed"). */
// eslint-disable-next-line react-refresh/only-export-components
export function useStepLoop(n: number, ms: number, fixed?: number): number {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (fixed != null) return;
    const t = window.setInterval(() => setI(v => (v + 1) % n), ms);
    return () => window.clearInterval(t);
  }, [n, ms, fixed]);
  return fixed ?? i;
}

const HAND = (size: number) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="#fff" stroke={C.ink} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    style={{ filter: "drop-shadow(0 2px 4px rgba(0,0,0,0.35))" }}>
    <path d="M18 11V10a2 2 0 0 0-4 0v0M14 10V9a2 2 0 0 0-4 0v1M10 9.5V4a2 2 0 0 0-4 0v10l-1.6-1.6a2 2 0 0 0-2.83 2.82l3.6 3.6C6.66 20.3 8.2 22 12 22h2a8 8 0 0 0 8-8v-3a2 2 0 0 0-4 0" />
  </svg>
);

export function PlaySaveIcon({ size = 44, radius }: { size?: number; radius?: number }) {
  return (
    <span aria-hidden="true" style={{ width: size, height: size, borderRadius: radius ?? size * 0.24, background: C.field, flex: "none",
      display: "inline-flex", alignItems: "center", justifyContent: "center", boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.12)" }}>
      <svg width={size * 0.56} height={size * 0.56} viewBox="0 0 24 24" fill="none" stroke={C.chalk} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z" />
        <path d="M9 9l2 2 4-4" />
      </svg>
    </span>
  );
}

type AppDef = { name: string; bg: string; glyph: React.ReactNode };
const APPS: AppDef[] = [
  { name: "AirDrop", bg: "linear-gradient(160deg,#5AC8FA,#0A84FF)", glyph: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="2"/><path d="M8.5 15.5a5 5 0 1 1 7 0M5.6 18.4a9 9 0 1 1 12.8 0"/></svg> },
  { name: "Messages", bg: "linear-gradient(160deg,#5BF675,#0CBD2A)", glyph: <svg width="24" height="24" viewBox="0 0 24 24" fill="#fff"><path d="M12 4C7 4 3 7.3 3 11.4c0 2.3 1.3 4.4 3.3 5.8L5.6 20l3.3-1.8c1 .3 2 .4 3.1.4 5 0 9-3.3 9-7.4S17 4 12 4z"/></svg> },
  { name: "Mail", bg: "linear-gradient(160deg,#4FB3FF,#1E6FF5)", glyph: <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.8"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/></svg> },
  { name: "Notes", bg: "linear-gradient(180deg,#FFE16B 0 30%,#FFFFFF 30%)", glyph: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#C9A300" strokeWidth="1.6"><path d="M6 13h12M6 17h12"/></svg> },
  { name: "Reminders", bg: "#fff", glyph: <svg width="24" height="24" viewBox="0 0 24 24"><circle cx="7" cy="7" r="2" fill="#0A84FF"/><circle cx="7" cy="12" r="2" fill="#FF3B30"/><circle cx="7" cy="17" r="2" fill="#FF9500"/><path d="M11 7h8M11 12h8M11 17h8" stroke="#C7C7CC" strokeWidth="1.6"/></svg> },
];

function AppTile({ a, size = 46, label = true }: { a: AppDef; size?: number; label?: boolean }) {
  return (
    <span style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4, width: label ? size + 14 : size, flex: "none" }}>
      <span style={{ width: size, height: size, borderRadius: size * 0.24, background: a.bg, display: "flex", alignItems: "center", justifyContent: "center",
        boxShadow: "inset 0 0 0 0.5px rgba(0,0,0,0.12)" }}>{a.glyph}</span>
      {label && <span style={{ fontSize: 10, color: "#3C3C43", whiteSpace: "nowrap" }}>{a.name}</span>}
    </span>
  );
}

function MoreTile({ size = 46, hot = false }: { size?: number; hot?: boolean }) {
  return (
    <span data-testid="guide-more" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4, width: size + 14, flex: "none", position: "relative" }}>
      <span style={{ width: size, height: size, borderRadius: size / 2, background: "#E5E5EA", display: "flex", alignItems: "center", justifyContent: "center", gap: 3,
        boxShadow: hot ? "0 0 0 3px #fff, 0 0 0 6px " + C.orange2 : "none", transition: "box-shadow .2s" }}>
        {[0, 1, 2].map(k => <span key={k} style={{ width: 5, height: 5, borderRadius: 3, background: "#3C3C43" }} />)}
      </span>
      <span style={{ fontSize: 10, color: "#3C3C43", fontWeight: hot ? 700 : 400 }}>More</span>
    </span>
  );
}

/** A tap ring + finger at (x, y) inside a positioned parent. */
function Tap({ x, y, delay = 0.9, testId }: { x: number; y: number; delay?: number; testId?: string }) {
  return (
    <span data-testid={testId} aria-hidden="true" style={{ position: "absolute", left: x, top: y, width: 0, height: 0, pointerEvents: "none", zIndex: 5 }}>
      <span className="sga-ring" style={{ position: "absolute", left: -22, top: -22, width: 44, height: 44, borderRadius: 22, border: "2.5px solid " + C.orange2,
        background: "rgba(255,139,46,0.18)", animationDelay: delay + "s" }} />
      <span className="sga-finger" style={{ position: "absolute", left: -6, top: -4, animationDelay: Math.max(0, delay - 0.35) + "s" }}>{HAND(34)}</span>
    </span>
  );
}

const LBL: React.CSSProperties = { position: "absolute", left: 14, fontSize: 11, fontWeight: 600, color: "#8E8E93", letterSpacing: "0.02em" };
const PLUS: React.CSSProperties = { width: 18, height: 18, borderRadius: 9, background: "#34C759", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 15, lineHeight: 1, fontWeight: 700, flex: "none" };

/** One scene per step; each scene plays a ~2.4 s animation, then the next step starts. */
export function PinGuideVisual({ step, width = 342, height = 150 }: { step: number; width?: number; height?: number }) {
  const reduced = useReduced();
  const cls = reduced ? "" : " sga-on";
  const card: React.CSSProperties = { position: "relative", width, maxWidth: "100%", height, borderRadius: 18, background: "#F2F2F7", overflow: "hidden",
    boxShadow: "0 10px 30px rgba(11,36,20,0.16), inset 0 0 0 1px rgba(11,36,20,0.06)", fontFamily: SANS, margin: "0 auto" };
  let scene: React.ReactNode;
  if (step === 0) {
    scene = (
      <>
        <div style={{ ...LBL, top: 12 }}>SHARE SHEET · APP ROW</div>
        <div className={"sga-row" + cls} style={{ position: "absolute", left: 10, top: 36, display: "flex", gap: 4 }}>
          {APPS.map(a => <AppTile key={a.name} a={a} />)}
          <AppTile a={{ name: "Freeform", bg: "linear-gradient(160deg,#fff,#E5E5EA)", glyph: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#0A84FF" strokeWidth="1.8"><path d="M4 18c3-6 6-9 9-9s1 5 4 5 3-3 3-3"/></svg> }} />
          <MoreTile />
        </div>
        <span className={"sga-drag" + cls} aria-hidden="true" style={{ position: "absolute", left: width - 70, top: 58 }}>{HAND(38)}</span>
        <div style={{ position: "absolute", left: 0, right: 0, bottom: 12, display: "flex", justifyContent: "center", gap: 6, alignItems: "center", fontSize: 12, color: C.sub, fontWeight: 600 }}>
          <svg width="40" height="10" viewBox="0 0 40 10" fill="none" stroke={C.orange} strokeWidth="2" strokeLinecap="round"><path d="M38 5H3M8 1L3 5l5 4"/></svg>
          Swipe all the way to the end
        </div>
      </>
    );
  } else if (step === 1) {
    scene = (
      <>
        <div style={{ ...LBL, top: 12 }}>END OF THE APP ROW</div>
        <div style={{ position: "absolute", right: 10, top: 36, display: "flex", gap: 4 }}>
          {APPS.slice(2).map(a => <AppTile key={a.name} a={a} />)}
          <MoreTile hot />
        </div>
        <Tap x={width - 40} y={59} delay={0.6} testId="guide-tap-more" />
        <div style={{ position: "absolute", left: 0, right: 0, bottom: 12, textAlign: "center", fontSize: 12, color: C.sub, fontWeight: 600 }}>Tap More (the ••• circle)</div>
      </>
    );
  } else if (step === 2) {
    scene = (
      <>
        <div style={{ position: "absolute", left: 0, right: 0, top: 0, height: 40, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 14px",
          borderBottom: "0.5px solid rgba(60,60,67,0.2)", background: "#F9F9FB" }}>
          <span style={{ fontSize: 13, color: "#0A84FF" }}>Done</span>
          <span style={{ fontSize: 14, fontWeight: 600, color: "#000" }}>Apps</span>
          <span data-testid="guide-edit" className={"sga-edit" + cls} style={{ fontSize: 13, color: "#0A84FF", fontWeight: 600, padding: "3px 6px", borderRadius: 8 }}>Edit</span>
        </div>
        <div style={{ position: "absolute", left: 12, right: 12, top: 50, background: "#fff", borderRadius: 12, overflow: "hidden" }}>
          {[APPS[1], APPS[2], APPS[3]].map((a, k) => (
            <div key={a.name} style={{ display: "flex", alignItems: "center", gap: 10, padding: "5px 10px", borderTop: k ? "0.5px solid rgba(60,60,67,0.15)" : "none" }}>
              <AppTile a={a} size={24} label={false} /><span style={{ fontSize: 13, color: "#000" }}>{a.name}</span>
            </div>
          ))}
        </div>
        <Tap x={width - 28} y={20} delay={0.7} testId="guide-tap-edit" />
      </>
    );
  } else {
    scene = (
      <>
        <div style={{ ...LBL, top: 8 }}>FAVORITES</div>
        <div style={{ position: "absolute", left: 12, right: 12, top: 24, background: "#fff", borderRadius: 12, overflow: "hidden" }}>
          <div className={"sga-fav" + cls} style={{ display: "flex", alignItems: "center", gap: 10, padding: "0 10px", height: 36, overflow: "hidden" }}>
            <span style={{ ...PLUS, background: "#FF3B30", fontSize: 14 }}>−</span>
            <PlaySaveIcon size={24} radius={6} /><span style={{ fontSize: 13, fontWeight: 600, color: "#000" }}>PlaySave</span>
            <span style={{ marginLeft: "auto", color: "#C7C7CC", fontSize: 14, letterSpacing: -2 }}>≡</span>
          </div>
        </div>
        <div style={{ ...LBL, top: 68 }}>SUGGESTIONS</div>
        <div style={{ position: "absolute", left: 12, right: 12, top: 84, background: "#fff", borderRadius: 12, overflow: "hidden" }}>
          <div data-testid="guide-playsave-row" className={"sga-sugg" + cls} style={{ display: "flex", alignItems: "center", gap: 10, padding: "0 10px", height: 30 }}>
            <span className={"sga-plus" + cls} style={PLUS}>+</span>
            <PlaySaveIcon size={22} radius={6} /><span style={{ fontSize: 13, fontWeight: 600, color: "#000" }}>PlaySave</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "0 10px", height: 30, borderTop: "0.5px solid rgba(60,60,67,0.15)" }}>
            <span style={PLUS}>+</span>
            <AppTile a={APPS[4]} size={22} label={false} /><span style={{ fontSize: 13, color: "#000" }}>Reminders</span>
          </div>
        </div>
        <Tap x={31} y={99} delay={0.6} testId="guide-tap-plus" />
      </>
    );
  }
  return (
    <div data-testid="pin-guide" data-step={step} aria-hidden="true" style={card}>
      <style>{SGA_CSS}</style>
      <div key={step} className={"sga-scene" + cls} style={{ position: "absolute", inset: 0 }}>{scene}</div>
    </div>
  );
}

/** Numbered step list for the pin guide, current step highlighted. */
export function PinStepList({ step, compact = false }: { step: number; compact?: boolean }) {
  return (
    <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: compact ? 6 : 10, fontFamily: SANS }}>
      {PIN_STEPS.map((s, i) => {
        const on = i === step;
        return (
          <li key={s} data-testid="pin-step" data-on={on ? "1" : "0"} style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ width: 22, height: 22, borderRadius: 11, flex: "none", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700,
              background: i < step ? C.field : on ? C.orange : "rgba(11,36,20,0.08)", color: i <= step ? "#fff" : "rgba(11,36,20,0.5)", transition: "background .2s" }}>
              {i < step ? "✓" : i + 1}
            </span>
            <span style={{ fontSize: compact ? 14 : 15, lineHeight: 1.25, fontWeight: on ? 650 : 400, color: on ? C.ink : "rgba(11,36,20,0.55)" }}>{s}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** A play on social media → Share → PlaySave pinned first in the row (glowing) → tapped → saved. 5 s loop. */
export function SocialShareVisual({ width = 300, height = 236 }: { width?: number; height?: number }) {
  const reduced = useReduced();
  const cls = reduced ? " sga-still" : " sga-on";
  return (
    <div data-testid="social-share-visual" aria-hidden="true" style={{ position: "relative", width, maxWidth: "100%", height, borderRadius: 22, overflow: "hidden", background: "#0E0F10",
      boxShadow: "0 12px 34px rgba(11,36,20,0.25)", fontFamily: SANS, margin: "0 auto" }}>
      <style>{SGA_CSS}</style>
      <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg,#1f6b37 0%,#185a2d 100%)" }}>
        {[0.2, 0.4, 0.6, 0.8].map(p => <span key={p} style={{ position: "absolute", left: 0, right: 0, top: (p * 100) + "%", height: 1, background: "rgba(255,255,255,0.25)" }} />)}
        <svg width="100%" height="100%" viewBox="0 0 300 236" preserveAspectRatio="xMidYMid slice" style={{ position: "absolute", inset: 0 }} fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round">
          {[90, 120, 150, 180, 210].map(x => <circle key={x} cx={x} cy="118" r="6" />)}
          <path d="M70 116l12 0M228 116l-12 0" />
          <path className={"sga-route" + cls} d="M90 112 C 90 70, 120 60, 140 52" strokeDasharray="4 5" stroke="#FFD27A" />
          <path className={"sga-route" + cls} d="M210 112 C 210 80, 190 70, 170 66" strokeDasharray="4 5" stroke="#FFD27A" />
          {[110, 150, 190].map(x => <path key={x} d={"M" + (x - 5) + " 88l10 10M" + (x + 5) + " 88l-10 10"} stroke="rgba(255,255,255,0.7)" />)}
        </svg>
        <div style={{ position: "absolute", left: 12, bottom: 12, right: 60, color: "#fff" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700 }}>
            <span style={{ width: 20, height: 20, borderRadius: 10, background: C.orange, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 9 }}>CB</span>
            coach.bryant
          </div>
          <div style={{ marginTop: 3, fontSize: 11, opacity: 0.85 }}>Trips Right Mesh: install this week</div>
        </div>
        <div style={{ position: "absolute", right: 10, bottom: 14, display: "flex", flexDirection: "column", alignItems: "center", gap: 12, color: "#fff" }}>
          <svg width="22" height="20" viewBox="0 0 24 22" fill="#fff"><path d="M12 21s-9-5.6-9-11.5A5 5 0 0 1 12 6a5 5 0 0 1 9 3.5C21 15.4 12 21 12 21z"/></svg>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="#fff"><path d="M12 3C6.5 3 2 6.8 2 11.5c0 2.4 1.2 4.6 3.2 6.1L4.5 21l4-2c1.1.3 2.3.5 3.5.5 5.5 0 10-3.8 10-8.5S17.5 3 12 3z"/></svg>
          <span style={{ position: "relative", display: "flex", flexDirection: "column", alignItems: "center" }}>
            <svg width="24" height="22" viewBox="0 0 24 22" fill="#fff"><path d="M14 1l9 9-9 9v-5C7 14 3 16 1 21c1-7 5-12 13-13z"/></svg>
            <span style={{ fontSize: 9, fontWeight: 700, marginTop: 2 }}>Share</span>
          </span>
        </div>
        <span className={"sga-s-tap1" + cls} style={{ position: "absolute", right: 2, bottom: 2 }}>{HAND(30)}</span>
      </div>
      <div className={"sga-sheet" + cls} style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 132, background: "#F2F2F7", borderRadius: "18px 18px 0 0",
        boxShadow: "0 -6px 20px rgba(0,0,0,0.35)" }}>
        <div style={{ width: 34, height: 4, borderRadius: 2, background: "#C7C7CC", margin: "6px auto 0" }} />
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 14px 0" }}>
          <span style={{ width: 30, height: 30, borderRadius: 7, background: "#1f6b37" }} />
          <span style={{ fontSize: 11, color: "#000", fontWeight: 600, lineHeight: 1.25 }}>Trips Right Mesh<br /><span style={{ fontWeight: 400, color: "#8E8E93" }}>Social media post</span></span>
        </div>
        <div style={{ display: "flex", gap: 6, padding: "10px 10px 0" }}>
          <span data-testid="social-share-playsave" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4, width: 58, position: "relative", flex: "none" }}>
            <span className={"sga-glow" + cls} style={{ borderRadius: 11, display: "inline-flex" }}><PlaySaveIcon size={44} radius={11} /></span>
            <span style={{ fontSize: 10, color: "#000", fontWeight: 700 }}>PlaySave</span>
            <span className={"sga-s-tap2" + cls} style={{ position: "absolute", left: 26, top: 22 }}>{HAND(30)}</span>
          </span>
          {APPS.slice(1, 4).map(a => <AppTile key={a.name} a={a} size={44} />)}
        </div>
      </div>
      <div className={"sga-toast" + cls} style={{ position: "absolute", left: "50%", top: 14, transform: "translateX(-50%)", display: "flex", alignItems: "center", gap: 6,
        padding: "8px 14px", borderRadius: 999, background: C.chalk, color: C.ink, fontSize: 13, fontWeight: 700, whiteSpace: "nowrap", boxShadow: "0 6px 18px rgba(0,0,0,0.3)" }}>
        <svg width="14" height="11" viewBox="0 0 12 10" fill="none"><path d="M1.5 5.2 4.5 8.2 10.5 1.8" stroke={C.field} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/></svg>
        Saved to PlaySave
      </div>
    </div>
  );
}

const GLOW = "0 0 0 3px #fff, 0 0 0 6px #FF8B2E, 0 0 18px 6px rgba(255,139,46,0.55)";
const SGA_CSS = [
  ".sga-scene.sga-on { animation: sgaIn .3s ease-out both; }",
  "@keyframes sgaIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }",
  ".sga-row.sga-on { animation: sgaRow 2.4s cubic-bezier(.45,0,.25,1) .15s both; }",
  "@keyframes sgaRow { 0% { transform: translateX(0); } 70%,100% { transform: translateX(-112px); } }",
  ".sga-drag.sga-on { animation: sgaDrag 2.4s cubic-bezier(.45,0,.25,1) .15s both; }",
  "@keyframes sgaDrag { 0% { transform: translateX(0); opacity: 0; } 10% { opacity: 1; } 70% { transform: translateX(-150px); opacity: 1; } 85%,100% { transform: translateX(-150px); opacity: 0; } }",
  ".sga-on .sga-ring { opacity: 0; animation: sgaRing 1.1s ease-out both; }",
  "@keyframes sgaRing { 0% { transform: scale(.5); opacity: 0; } 30% { transform: scale(1); opacity: 1; } 100% { transform: scale(1.5); opacity: 0; } }",
  ".sga-on .sga-finger { animation: sgaFinger 1.6s cubic-bezier(.32,.72,0,1) both; }",
  "@keyframes sgaFinger { 0% { transform: translate(18px,18px); opacity: 0; } 25% { transform: translate(0,0); opacity: 1; } 40% { transform: translate(0,0) scale(.9); } 60% { transform: translate(0,0) scale(1); opacity: 1; } 100% { transform: translate(0,0); opacity: 1; } }",
  ".sga-edit.sga-on { animation: sgaEdit 2.4s ease both; }",
  "@keyframes sgaEdit { 0%,35% { background: transparent; } 45%,100% { background: rgba(10,132,255,0.16); } }",
  ".sga-fav.sga-on { animation: sgaFav 2.4s cubic-bezier(.32,.72,0,1) both; }",
  "@keyframes sgaFav { 0%,48% { height: 0; opacity: 0; } 70%,100% { height: 36px; opacity: 1; } }",
  ".sga-sugg.sga-on { animation: sgaSugg 2.4s ease both; }",
  "@keyframes sgaSugg { 0%,40% { background: transparent; } 48%,100% { background: rgba(52,199,89,0.14); } }",
  ".sga-plus.sga-on { animation: sgaPlus 2.4s ease both; }",
  "@keyframes sgaPlus { 0%,38% { transform: scale(1); } 44% { transform: scale(1.3); } 52%,100% { transform: scale(1); } }",
  ".sga-sheet.sga-on { transform: translateY(110%); animation: sgaSheet 5s cubic-bezier(.32,.72,0,1) infinite; }",
  "@keyframes sgaSheet { 0%,22% { transform: translateY(110%); } 32%,86% { transform: none; } 96%,100% { transform: translateY(110%); } }",
  ".sga-s-tap1 { opacity: 0; }",
  ".sga-s-tap1.sga-on { animation: sgaTap1 5s ease infinite; }",
  "@keyframes sgaTap1 { 0%,6% { opacity: 0; transform: translate(10px,10px); } 12% { opacity: 1; transform: none; } 18% { transform: scale(.88); } 22% { opacity: 1; transform: none; } 27%,100% { opacity: 0; } }",
  ".sga-s-tap2 { opacity: 0; }",
  ".sga-s-tap2.sga-still { opacity: 1; }",
  ".sga-s-tap2.sga-on { animation: sgaTap2 5s ease infinite; }",
  "@keyframes sgaTap2 { 0%,46% { opacity: 0; transform: translate(12px,12px); } 54% { opacity: 1; transform: none; } 60% { transform: scale(.88); } 64% { transform: none; opacity: 1; } 72%,100% { opacity: 0; } }",
  ".sga-glow.sga-still { box-shadow: " + GLOW + "; }",
  ".sga-glow.sga-on { animation: sgaGlow 5s ease infinite; }",
  "@keyframes sgaGlow { 0%,32% { box-shadow: 0 0 0 0 rgba(255,139,46,0); } 38%,44% { box-shadow: " + GLOW + "; } 48% { box-shadow: 0 0 0 3px #fff, 0 0 0 9px rgba(255,139,46,0.4), 0 0 24px 10px rgba(255,139,46,0.35); } 52%,62% { box-shadow: " + GLOW + "; } 70%,100% { box-shadow: 0 0 0 0 rgba(255,139,46,0); } }",
  ".sga-toast { opacity: 0; }",
  ".sga-toast.sga-on { animation: sgaToast 5s cubic-bezier(.32,.72,0,1) infinite; }",
  "@keyframes sgaToast { 0%,64% { opacity: 0; transform: translate(-50%,-14px); } 70%,88% { opacity: 1; transform: translate(-50%,0); } 94%,100% { opacity: 0; transform: translate(-50%,-14px); } }",
  ".sga-route.sga-on { animation: sgaRoute 1.2s linear infinite; }",
  "@keyframes sgaRoute { to { stroke-dashoffset: -18; } }",
  "@media (prefers-reduced-motion: reduce) { .sga-on, .sga-on * { animation: none !important; } }",
].join("\n");
