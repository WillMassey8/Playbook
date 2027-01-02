import React, { useState } from "react";
import { haptic } from "../lib/nativeBridge";
import { track } from "../lib/analytics";
import {
  clearPendingSchoolStaff,
  levelToSchoolFilter,
  savePendingSchoolStaff,
  type SchoolSearchResult,
} from "../lib/schools";
import { markSchoolOnboardingDone, saveCoachLevel } from "./flags";
import { OnboardingSchoolStep } from "./OnboardingSchoolStep";
import { StaffInviteStep } from "./StaffInviteStep";
import { exposeStaffInviteStep, getStaffInviteVariant } from "../lib/staffInviteExperiment";

const LEVELS = [
  "Youth",
  "Middle school",
  "High school",
  "College",
  "Pro or semi-pro",
] as const;

const C = {
  chalk: "#F3F8F1",
  ink: "#0B2414",
  sub: "#55705E",
  orange: "#B84400",
  field: "#1A7338",
  white: "#FFFFFF",
  border: "rgba(11,36,20,0.12)",
  sans: "'Inter', system-ui, -apple-system, sans-serif",
};

function LevelIcon({ level, selected }: { level: string; selected: boolean }) {
  const color = selected ? C.white : C.ink;
  const props = {
    width: 20,
    height: 20,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: color,
    strokeWidth: 1.9,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  if (level === "Youth") {
    return <svg {...props}><circle cx="12" cy="8" r="3.5" /><path d="M5.5 20a6.5 6.5 0 0 1 13 0" /></svg>;
  }
  if (level === "Middle school") {
    return <svg {...props}><path d="M3 10 12 5l9 5-9 5z" /><path d="M7 12v4c3 2 7 2 10 0v-4" /></svg>;
  }
  if (level === "High school") {
    return <svg {...props}><path d="M4 21V9l8-5 8 5v12" /><path d="M9 21v-6h6v6" /></svg>;
  }
  if (level === "College") {
    return <svg {...props}><path d="M2 9 12 4l10 5-10 5z" /><path d="M6 11v5c4 3 8 3 12 0v-5M22 9v6" /></svg>;
  }
  return <svg {...props}><polygon points="12 3 15 9 21 10 16.5 14.5 17.5 21 12 18 6.5 21 7.5 14.5 3 10 9 9 12 3" /></svg>;
}

/**
 * Post-tutorial 2-step onboarding:
 * 1. "What level do you coach?" (required)
 * 2. For Middle school / High school / College: "What school do you coach at?" + full-screen "Is this your team?" confirm (skippable)
 * Runs once after FirstRunTour finishes (and once for existing signed-in users with no staff & no saved level).
 */
/**
 * PLA-79 (staged A/B, flag playsave-staff-invite-step-ab, missing flag = control): variant adds a
 * "Who else do you coach with?" invite step after the level/school steps, for new coaches only.
 */
export function PostTourSchoolOnboarding({ onDone, inviteEligible = false }: { onDone: () => void; inviteEligible?: boolean }) {
  const [step, setStep] = useState<"level" | "school" | "invite">("level");
  // Decided once, when the level/school steps finish.
  const [inviteArm, setInviteArm] = useState<"control" | "variant" | null>(null);
  const [level, setLevel] = useState<string | null>(null);
  const [pickedSchool, setPickedSchool] = useState<SchoolSearchResult | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const finishFlow = () => {
    markSchoolOnboardingDone();
    onDone();
  };

  /** End of the level/school steps. Variant (new coaches only) shows the invite step first. */
  const afterSchoolSteps = (from: "level" | "school_confirm" | "school_skip") => {
    if (!inviteEligible) { finishFlow(); return; }
    const arm = getStaffInviteVariant();
    exposeStaffInviteStep({ after: from, step_shown: arm === "variant" });
    if (arm === "variant") {
      setInviteArm(arm);
      setStep("invite");
      return;
    }
    finishFlow();
  };

  const handleLevelContinue = () => {
    if (!level) return;
    haptic("medium");
    saveCoachLevel(level);
    track("onboarding_answer", { question: "level", answer: level });
    if (levelToSchoolFilter(level)) {
      setStep("school");
    } else {
      clearPendingSchoolStaff();
      afterSchoolSteps("level");
    }
  };

  const progressPct = step === "level" ? 50 : 100;

  return (
    <div
      data-testid="post-tour-school-onboarding"
      data-step={confirmOpen ? "school-confirm" : step}
      data-invite-arm={inviteArm ?? undefined}
      role="dialog"
      aria-modal="true"
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 1150,
        display: "flex",
        flexDirection: "column",
        background: C.chalk,
        color: C.ink,
        fontFamily: C.sans,
        overflow: "hidden",
      }}
    >
      {/* Top progress bar (hidden during full-screen team confirm) */}
      {!confirmOpen && step !== "invite" && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            padding: "calc(12px + var(--pb-safe-top, env(safe-area-inset-top, 0px))) 20px 10px",
          }}
        >
          {step === "school" ? (
            <button
              type="button"
              data-testid="post-tour-back"
              aria-label="Back"
              onClick={() => {
                haptic("light");
                setStep("level");
              }}
              style={{
                width: 40,
                height: 40,
                borderRadius: 20,
                border: "none",
                background: "rgba(11,36,20,0.08)",
                color: C.ink,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
          ) : (
            <div style={{ width: 40, height: 40, flexShrink: 0 }} />
          )}
          <div style={{ flex: 1, height: 4, borderRadius: 2, background: "rgba(11,36,20,0.12)", overflow: "hidden" }}>
            <div
              style={{
                width: `${progressPct}%`,
                height: "100%",
                background: C.ink,
                borderRadius: 2,
                transition: "width 240ms ease",
              }}
            />
          </div>
          <div style={{ width: 40, flexShrink: 0 }} />
        </div>
      )}

      {step === "invite" ? (
        <StaffInviteStep onDone={() => finishFlow()} />
      ) : step === "level" ? (
        <div
          data-testid="post-tour-level-screen"
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            padding: "8px 20px 0",
            minHeight: 0,
          }}
        >
          <div style={{ padding: "0 4px" }}>
            <h1
              style={{
                margin: 0,
                fontSize: "clamp(26px, 7vw, 32px)",
                lineHeight: 1.18,
                fontWeight: 700,
                letterSpacing: "-0.02em",
                color: C.ink,
              }}
            >
              What level do you coach?
            </h1>
            <p style={{ margin: "8px 0 0", fontSize: 15, lineHeight: 1.4, color: C.sub }}>
              We'll set up PlaySave for your team.
            </p>
          </div>

          <div
            style={{
              marginTop: 22,
              display: "flex",
              flexDirection: "column",
              gap: 11,
              flex: 1,
              overflowY: "auto",
            }}
          >
            {LEVELS.map(v => {
              const selected = level === v;
              return (
                <button
                  key={v}
                  type="button"
                  data-testid="post-tour-level-option"
                  data-level={v}
                  onClick={() => {
                    haptic("selection");
                    setLevel(v);
                  }}
                  style={{
                    width: "100%",
                    minHeight: 60,
                    padding: "12px 16px",
                    borderRadius: 16,
                    border: `1.5px solid ${selected ? C.ink : C.border}`,
                    background: selected ? C.ink : C.white,
                    color: selected ? C.white : C.ink,
                    display: "flex",
                    alignItems: "center",
                    gap: 14,
                    cursor: "pointer",
                    textAlign: "left",
                    fontFamily: C.sans,
                    fontSize: 16.5,
                    fontWeight: 600,
                    boxShadow: selected ? "0 8px 18px -8px rgba(11,36,20,0.35)" : "0 1px 3px rgba(11,36,20,0.06)",
                    transition: "background 150ms ease, color 150ms ease, border-color 150ms ease",
                  }}
                >
                  <span
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 12,
                      background: selected ? "rgba(255,255,255,0.14)" : "rgba(11,36,20,0.06)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <LevelIcon level={v} selected={selected} />
                  </span>
                  <span style={{ flex: 1 }}>{v}</span>
                </button>
              );
            })}
          </div>

          <div
            style={{
              padding: "14px 0 max(20px, var(--pb-safe-bottom, env(safe-area-inset-bottom, 0px)))",
            }}
          >
            <button
              type="button"
              data-testid="post-tour-level-continue"
              disabled={!level}
              onClick={handleLevelContinue}
              style={{
                width: "100%",
                minHeight: 54,
                borderRadius: 999,
                border: "none",
                background: level ? C.ink : "rgba(11,36,20,0.16)",
                color: level ? C.white : "rgba(11,36,20,0.45)",
                fontSize: 16,
                fontWeight: 700,
                fontFamily: C.sans,
                cursor: level ? "pointer" : "default",
              }}
            >
              Continue
            </button>
          </div>
        </div>
      ) : (
        <OnboardingSchoolStep
          level={levelToSchoolFilter(level) ?? "high"}
          initialSchool={pickedSchool}
          onConfirmOpenChange={setConfirmOpen}
          onConfirm={school => {
            setPickedSchool(school);
            savePendingSchoolStaff(school);
            track("onboarding_answer", { question: "school", answer: school.id });
            afterSchoolSteps("school_confirm");
          }}
          onSkip={() => {
            setPickedSchool(null);
            clearPendingSchoolStaff();
            track("onboarding_answer", { question: "school", answer: "skipped" });
            afterSchoolSteps("school_skip");
          }}
        />
      )}
    </div>
  );
}
