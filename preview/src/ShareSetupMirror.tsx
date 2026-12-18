/**
 * PLA-42: web mirror of the native "Pin PlaySave to your share bar" sheet
 * (shell-patches/share-setup/Playbook/PlaySaveShareSetup.swift), for review and QA:
 *   /?preview=share-setup&phase=intro|guide|social[&step=0..3]
 * "guide" shows the layout while the real iOS share sheet covers the bottom ~55 %:
 * everything the coach needs sits in the top ~42 %, acting out the step they are on.
 */
import { useState } from "react";
import { PinGuideVisual, PinStepList, SocialShareVisual, useStepLoop, PIN_STEPS, PIN_STEP_MS, PlaySaveIcon } from "./firstrun/ShareGuideArt";
import { coachLabel } from "./lib/coachName";

const C = { chalk: "#F3F8F1", ink: "#0B2414", orange: "#B84400", field: "#1A7338", sub: "#55705E" };
const SANS = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif";

function MockIOSShareSheet() {
  const apps = [
    { n: "AirDrop", bg: "linear-gradient(160deg,#5AC8FA,#0A84FF)" }, { n: "Messages", bg: "linear-gradient(160deg,#5BF675,#0CBD2A)" },
    { n: "Mail", bg: "linear-gradient(160deg,#4FB3FF,#1E6FF5)" }, { n: "Notes", bg: "linear-gradient(180deg,#FFE16B 0 30%,#fff 30%)" }, { n: "Reminders", bg: "#fff" },
  ];
  const rows = ["Copy", "Add to Reading List", "Add Bookmark", "Add to Favorites", "Find on Page"];
  return (
    <div data-testid="mock-ios-share-sheet" style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: "55%", background: "#F2F2F7", borderRadius: "12px 12px 0 0",
      boxShadow: "0 -1px 0 rgba(0,0,0,0.08), 0 -10px 30px rgba(0,0,0,0.18)", fontFamily: SANS, overflow: "hidden", zIndex: 5 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "14px 16px", borderBottom: "0.5px solid rgba(60,60,67,0.2)" }}>
        <PlaySaveIcon size={40} radius={9} />
        <div style={{ flex: 1 }}><div style={{ fontSize: 15, fontWeight: 600 }}>PlaySave</div><div style={{ fontSize: 13, color: "#8E8E93" }}>playbook-pink.vercel.app</div></div>
        <span style={{ width: 30, height: 30, borderRadius: 15, background: "#E5E5EA", display: "flex", alignItems: "center", justifyContent: "center", color: "#8E8E93", fontSize: 14 }}>✕</span>
      </div>
      <div style={{ display: "flex", gap: 18, padding: "14px 16px 10px", overflow: "hidden" }}>
        {apps.map(a => (
          <div key={a.n} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, flex: "none", width: 62 }}>
            <span style={{ width: 60, height: 60, borderRadius: 14, background: a.bg, boxShadow: "inset 0 0 0 0.5px rgba(0,0,0,0.12)" }} />
            <span style={{ fontSize: 11, color: "#3C3C43" }}>{a.n}</span>
          </div>
        ))}
      </div>
      <div style={{ margin: "4px 16px", background: "#fff", borderRadius: 12 }}>
        {rows.map((r, i) => (
          <div key={r} style={{ height: 46, display: "flex", alignItems: "center", padding: "0 16px", fontSize: 16, borderTop: i ? "0.5px solid rgba(60,60,67,0.15)" : "none" }}>{r}</div>
        ))}
      </div>
    </div>
  );
}

export default function ShareSetupMirror() {
  const q = new URLSearchParams(window.location.search);
  const [phase, setPhase] = useState<string>(q.get("phase") || "intro");
  const fixed = q.get("step") != null ? Math.max(0, Math.min(3, Number(q.get("step")))) : undefined;
  const step = useStepLoop(PIN_STEPS.length, PIN_STEP_MS, fixed);
  const coach = coachLabel(q.get("name") || "Heh");
  const closeRow = (
    <div style={{ display: "flex", justifyContent: "flex-end", padding: "10px 16px 0" }}>
      <span aria-label="Close" style={{ width: 30, height: 30, borderRadius: 15, background: "rgba(11,36,20,0.06)", display: "flex", alignItems: "center", justifyContent: "center", color: "rgba(11,36,20,0.55)", fontSize: 14 }}>✕</span>
    </div>
  );
  const primary = (label: string, onClick: () => void, testId: string) => (
    <button type="button" data-testid={testId} onClick={onClick} style={{ width: "100%", height: 54, borderRadius: 16, border: "none", background: C.field, color: "#fff",
      fontSize: 17, fontWeight: 600, fontFamily: SANS, cursor: "pointer" }}>{label}</button>
  );
  return (
    <div data-testid="share-setup-mirror" data-phase={phase} style={{ position: "fixed", inset: 0, background: "#000", fontFamily: SANS }}>
      {/* the native page sheet (large detent) */}
      <div style={{ position: "absolute", left: 0, right: 0, top: "calc(10px + env(safe-area-inset-top, 47px))", bottom: 0, background: C.chalk, borderRadius: "28px 28px 0 0", overflow: "hidden" }}>
        <div style={{ width: 36, height: 5, borderRadius: 3, background: "rgba(11,36,20,0.18)", margin: "6px auto 0" }} />
        {phase === "intro" && (
          <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
            {closeRow}
            <div style={{ textAlign: "center", padding: "4px 24px 0" }}>
              <div style={{ fontSize: 26, fontWeight: 700, color: C.ink, letterSpacing: "-0.01em" }}>Pin PlaySave to your share bar</div>
              <div data-testid="mirror-sub" style={{ marginTop: 6, fontSize: 16, color: "rgba(11,36,20,0.65)" }}>{coach}, save plays from social media in one tap.</div>
            </div>
            <div style={{ padding: "20px 20px 0" }}><PinGuideVisual step={step} width={350} height={150} /></div>
            <div style={{ padding: "18px 28px 0" }}><PinStepList step={step} /></div>
            <div style={{ flex: 1 }} />
            <div style={{ padding: "0 20px 60px", display: "flex", flexDirection: "column", gap: 6 }}>
              {primary("Take me there", () => setPhase("guide"), "mirror-take-me-there")}
              <button type="button" onClick={() => setPhase("social")} style={{ minHeight: 44, border: "none", background: "none", fontSize: 16, fontWeight: 600, color: "rgba(11,36,20,0.7)", fontFamily: SANS }}>I already did it</button>
            </div>
          </div>
        )}
        {phase === "guide" && (
          <div data-testid="mirror-guide" style={{ position: "absolute", inset: 0 }}>
            {closeRow}
            <div style={{ padding: "0 20px", textAlign: "center" }}>
              <div style={{ display: "inline-flex", padding: "4px 10px", borderRadius: 999, background: "rgba(184,68,0,0.12)", color: C.orange, fontSize: 13, fontWeight: 700 }}>Step {step + 1} of 4</div>
              <div data-testid="mirror-guide-title" style={{ marginTop: 6, fontSize: 22, lineHeight: "27px", fontWeight: 700, color: C.ink, letterSpacing: "-0.01em" }}>{PIN_STEPS[step]}</div>
              <div style={{ marginTop: 10 }}><PinGuideVisual step={step} width={350} height={150} /></div>
              <div style={{ marginTop: 8, display: "flex", justifyContent: "center", gap: 6 }}>
                {PIN_STEPS.map((_, i) => <span key={i} style={{ width: i === step ? 18 : 6, height: 6, borderRadius: 3, background: i === step ? C.orange : "rgba(11,36,20,0.18)", transition: "width .2s" }} />)}
              </div>
            </div>
          </div>
        )}
        {phase === "social" && (
          <div data-testid="mirror-social" style={{ display: "flex", flexDirection: "column", height: "100%" }}>
            {closeRow}
            <div style={{ textAlign: "center", padding: "0 24px" }}>
              <div style={{ fontSize: 26, fontWeight: 700, color: C.ink, letterSpacing: "-0.01em" }}>Now save plays in one tap</div>
              <div style={{ marginTop: 6, fontSize: 16, color: "rgba(11,36,20,0.65)" }}>On any play on social media, tap Share. PlaySave is right up front.</div>
            </div>
            <div style={{ padding: "22px 20px 0" }}><SocialShareVisual width={330} height={300} /></div>
            <div style={{ flex: 1 }} />
            <div style={{ padding: "0 20px 60px" }}>{primary("Got it", () => setPhase("intro"), "mirror-got-it")}</div>
          </div>
        )}
      </div>
      {phase === "guide" && <MockIOSShareSheet />}
    </div>
  );
}
