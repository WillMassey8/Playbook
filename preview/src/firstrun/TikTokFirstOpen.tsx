/**
 * TikTok-style first-open flow for PlaySave (reverse engineered from Dec 2025 /
 * 2026 iPhone TikTok recordings — see /workspace/pla52/tiktok-teardown.md).
 *
 * Screen 1: "Choose what you like" — scrollable pill chips (+ -> check), sticky
 *           equal-width Skip and Next (N) buttons. Chalk #F3F8F1 canvas with
 *           dark status-bar text.
 * Screen 2: "Swipe up to start watching" — full-screen dark forest ink #0B2414
 *           canvas with animated phone + hand looping a 1.5s swipe-up gesture.
 *           Swiping up (or tapping as fallback) enters the live autoplaying Feed.
 *
 * Shows once on first open; never re-triggered by later paywalls.
 */
import { useEffect, useRef, useState } from "react";
import { haptic } from "../lib/nativeBridge";
import { track, trackScreen } from "../lib/analytics";

const DONE_KEY = "playbook.tiktok_onboarded.v1";
const INTERESTS_KEY = "playbook.tiktok_interests.v1";

export function hasFinishedTikTokOnboarding(): boolean {
  try {
    return localStorage.getItem(DONE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markTikTokOnboardingDone(): void {
  try {
    localStorage.setItem(DONE_KEY, "1");
  } catch {
    /* ignore */
  }
}

export function loadChosenInterests(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(INTERESTS_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function saveChosenInterests(ids: string[]): void {
  try {
    localStorage.setItem(INTERESTS_KEY, JSON.stringify(ids));
  } catch {
    /* ignore */
  }
}

export type InterestChip = { id: string; label: string };

/** Mapped directly to PlaySave's CATEGORIES so picks personalize the Feed. */
export const PLAYSAVE_INTEREST_CHIPS: InterestChip[] = [
  { id: "1",  label: "Pass Plays" },
  { id: "7",  label: "Run Plays" },
  { id: "15", label: "RPOs" },
  { id: "2",  label: "Quick Game" },
  { id: "4",  label: "Screen Game" },
  { id: "5",  label: "Play Action" },
  { id: "6",  label: "Shot Plays" },
  { id: "8",  label: "Inside Zone" },
  { id: "9",  label: "Outside Zone" },
  { id: "10", label: "Gap Schemes" },
  { id: "12", label: "Jet & Sweep" },
  { id: "13", label: "QB Runs" },
  { id: "14", label: "Option" },
  { id: "20", label: "Trick Plays" },
  { id: "21", label: "Defense" },
  { id: "22", label: "Pass Coverage" },
  { id: "23", label: "Pressure & Blitz" },
  { id: "26", label: "Special Teams" },
];

const C = {
  chalk: "#F3F8F1",
  ink: "#0B2414",
  sub: "#496352",
  orange: "#B84400",
  field: "#1A7338",
  white: "#FFFFFF",
  border: "rgba(11,36,20,0.16)",
  mutedBtn: "rgba(11,36,20,0.08)",
  sans: "'Inter', system-ui, -apple-system, sans-serif",
};

export interface TikTokFirstOpenProps {
  /** Called when the step switches so App can sync status-bar light/dark text. */
  onStepChange?: (step: "interests") => void;
  /** Called when the coach swipes up into the live Feed. */
  onFinish: (selectedCategoryIds: string[]) => void;
}

export default function TikTokFirstOpen({ onStepChange, onFinish }: TikTokFirstOpenProps) {
  const step = "interests" as const;
  const [selected, setSelected] = useState<string[]>([]);
  const finishedRef = useRef(false);

  useEffect(() => {
    onStepChange?.(step);
    trackScreen(step === "interests" ? "onboarding_interests" : "onboarding_swipe_up");
    if (step === "interests") {
      track("onboarding_started", { flow: "tiktok_v1" });
    }
  }, [step, onStepChange]);

  const toggleChip = (id: string) => {
    haptic("selection");
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSkip = () => {
    haptic("light");
    track("onboarding_interests_skipped", { flow: "tiktok_v1" });
    saveChosenInterests([]);
    completeFirstOpen("skip");
  };

  const handleNext = () => {
    if (selected.length === 0) return;
    haptic("medium");
    track("onboarding_interests_completed", {
      flow: "tiktok_v1",
      count: selected.length,
      categories: selected.join(","),
    });
    saveChosenInterests(selected);
    completeFirstOpen("next");
  };

  // Follow-up: the "Swipe up to start watching" screen is gone. Skip / Next (N)
  // finish the first open straight into Feed, where the old FirstRunTour starts once.
  const completeFirstOpen = (via: "skip" | "next") => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    markTikTokOnboardingDone();
    track("onboarding_completed", {
      flow: "tiktok_v1",
      interests_count: via === "skip" ? 0 : selected.length,
      via,
    });
    onFinish(via === "skip" ? [] : selected);
  };

  if (step === "interests") {
    return (
      <div
        data-testid="tt-interests"
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
          background: C.chalk,
          color: C.ink,
          fontFamily: C.sans,
          overscrollBehavior: "none",
          WebkitOverflowScrolling: "touch",
        }}
      >
        {/* Header — matches TikTok Dec 2025 "Choose what you like" */}
        <div
          style={{
            padding: "calc(36px + var(--pb-safe-top, env(safe-area-inset-top, 0px))) 24px 0",
            textAlign: "center",
            flexShrink: 0,
          }}
        >
          <h1
            data-testid="tt-interests-title"
            style={{
              margin: 0,
              fontSize: 28,
              fontWeight: 700,
              lineHeight: 1.18,
              letterSpacing: "-0.025em",
              color: C.ink,
            }}
          >
            Choose what you like
          </h1>
          <p
            style={{
              margin: "10px auto 0",
              maxWidth: 300,
              fontSize: 15,
              lineHeight: 1.4,
              color: C.sub,
            }}
          >
            Your feed will be personalized based on what you like.
          </p>
        </div>

        {/* Scrollable pill grid */}
        <div
          style={{
            flex: 1,
            overflowY: "auto",
            overscrollBehavior: "contain",
            padding: "26px 20px 20px",
          }}
        >
          <div
            role="group"
            aria-label="Play types"
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "11px 10px",
              justifyContent: "flex-start",
            }}
          >
            {PLAYSAVE_INTEREST_CHIPS.map((chip) => {
              const isOn = selected.includes(chip.id);
              return (
                <button
                  key={chip.id}
                  type="button"
                  data-testid={`tt-chip-${chip.id}`}
                  aria-pressed={isOn}
                  onClick={() => toggleChip(chip.id)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                    minHeight: 44,
                    padding: "0 16px",
                    borderRadius: 999,
                    background: isOn ? "rgba(11,36,20,0.06)" : C.white,
                    border: isOn ? `2px solid ${C.ink}` : `1px solid ${C.border}`,
                    color: C.ink,
                    fontSize: 15,
                    fontWeight: isOn ? 600 : 500,
                    fontFamily: C.sans,
                    cursor: "pointer",
                    transition: "border-color 120ms ease, background 120ms ease, transform 90ms ease",
                    WebkitTapHighlightColor: "transparent",
                  }}
                >
                  <span>{chip.label}</span>
                  {isOn ? (
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                      <path
                        d="M2.5 7.4L5.6 10.5L11.5 3.8"
                        stroke={C.ink}
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  ) : (
                    <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                      <path
                        d="M7 2.5V11.5M2.5 7H11.5"
                        stroke={C.ink}
                        strokeWidth="1.8"
                        strokeLinecap="round"
                      />
                    </svg>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Sticky bottom bar — equal-width Skip and Next (N) */}
        <div
          style={{
            flexShrink: 0,
            padding: "12px 20px calc(16px + var(--pb-safe-bottom, env(safe-area-inset-bottom, 0px)))",
            background: C.chalk,
            borderTop: "1px solid rgba(11,36,20,0.07)",
            display: "flex",
            gap: 12,
          }}
        >
          <button
            type="button"
            data-testid="tt-skip"
            onClick={handleSkip}
            style={{
              flex: 1,
              height: 48,
              borderRadius: 10,
              border: "none",
              background: C.mutedBtn,
              color: C.ink,
              fontSize: 16,
              fontWeight: 600,
              fontFamily: C.sans,
              cursor: "pointer",
            }}
          >
            Skip
          </button>
          <button
            type="button"
            data-testid="tt-next"
            disabled={selected.length === 0}
            onClick={handleNext}
            style={{
              flex: 1,
              height: 48,
              borderRadius: 10,
              border: "none",
              background: C.orange,
              color: C.white,
              fontSize: 16,
              fontWeight: 600,
              fontFamily: C.sans,
              cursor: selected.length > 0 ? "pointer" : "default",
              opacity: selected.length > 0 ? 1 : 0.36,
              transition: "opacity 140ms ease",
            }}
          >
            Next ({selected.length})
          </button>
        </div>
      </div>
    );
  }
  return null;
}
