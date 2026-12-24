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
  onStepChange?: (step: "interests" | "swipe") => void;
  /** Called when the coach swipes up into the live Feed. */
  onFinish: (selectedCategoryIds: string[]) => void;
}

export default function TikTokFirstOpen({ onStepChange, onFinish }: TikTokFirstOpenProps) {
  const [step, setStep] = useState<"interests" | "swipe">("interests");
  const [selected, setSelected] = useState<string[]>([]);
  const [dragY, setDragY] = useState(0);
  const [exiting, setExiting] = useState(false);
  const touchStartY = useRef<number | null>(null);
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
    setStep("swipe");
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
    setStep("swipe");
  };

  const completeSwipe = (via: "swipe" | "tap") => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    haptic("success");
    setExiting(true);
    markTikTokOnboardingDone();
    track("onboarding_swipe_completed", { flow: "tiktok_v1", via });
    track("onboarding_completed", {
      flow: "tiktok_v1",
      interests_count: selected.length,
      via,
    });
    window.setTimeout(() => {
      onFinish(selected);
    }, 220);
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

  // Screen 2: "Swipe up to start watching" — matches TikTok Dec 2025 full-screen gesture coach
  return (
    <div
      data-testid="tt-swipe-up"
      onTouchStart={(e) => {
        touchStartY.current = e.touches[0]?.clientY ?? null;
      }}
      onTouchMove={(e) => {
        if (touchStartY.current == null) return;
        const dy = (e.touches[0]?.clientY ?? touchStartY.current) - touchStartY.current;
        if (dy < 0) setDragY(Math.max(dy, -180));
      }}
      onTouchEnd={(e) => {
        const start = touchStartY.current;
        touchStartY.current = null;
        if (start == null) return;
        const end = e.changedTouches[0]?.clientY ?? start;
        if (end - start < -36) {
          completeSwipe("swipe");
        } else {
          setDragY(0);
        }
      }}
      onWheel={(e) => {
        if (e.deltaY > 24) completeSwipe("swipe");
      }}
      onClick={() => completeSwipe("tap")}
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "flex-start",
        minHeight: 0,
        background: C.ink,
        color: C.chalk,
        fontFamily: C.sans,
        position: "relative",
        userSelect: "none",
        touchAction: "none",
        cursor: "pointer",
        transform: exiting ? "translate3d(0, -100%, 0)" : `translate3d(0, ${dragY}px, 0)`,
        opacity: exiting ? 0.25 : 1,
        transition: exiting ? "transform 220ms cubic-bezier(.32,.72,0,1), opacity 220ms ease" : dragY === 0 ? "transform 180ms ease" : "none",
      }}
    >
      <style>{`
        @keyframes ttSwipeHand {
          0%   { transform: translate3d(0, 18px, 0); opacity: 0; }
          14%  { transform: translate3d(0, 18px, 0); opacity: 1; }
          58%  { transform: translate3d(0, -26px, 0); opacity: 1; }
          74%  { transform: translate3d(0, -26px, 0); opacity: 0; }
          100% { transform: translate3d(0, 18px, 0); opacity: 0; }
        }
        @keyframes ttSwipeCard {
          0%   { transform: translate3d(0, 0, 0); opacity: 0.92; }
          14%  { transform: translate3d(0, 0, 0); opacity: 0.92; }
          58%  { transform: translate3d(0, -24px, 0); opacity: 0.55; }
          74%  { transform: translate3d(0, -24px, 0); opacity: 0; }
          75%  { transform: translate3d(0, 0, 0); opacity: 0; }
          100% { transform: translate3d(0, 0, 0); opacity: 0.92; }
        }
      `}</style>

      <div
        style={{
          marginTop: "calc(112px + var(--pb-safe-top, env(safe-area-inset-top, 0px)))",
          padding: "0 32px",
          textAlign: "center",
        }}
      >
        <h1
          data-testid="tt-swipe-title"
          style={{
            margin: 0,
            fontSize: 27,
            fontWeight: 700,
            lineHeight: 1.22,
            letterSpacing: "-0.02em",
            color: C.chalk,
          }}
        >
          Swipe up to start
          <br />
          watching
        </h1>
      </div>

      {/* Animated phone + outlined hand — 1.5s repeating loop measured from TikTok Dec 2025 */}
      <div
        aria-hidden="true"
        style={{
          marginTop: 72,
          position: "relative",
          width: 144,
          height: 170,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {/* Phone frame */}
        <div
          style={{
            width: 88,
            height: 156,
            borderRadius: 16,
            background: "rgba(243,248,241,0.16)",
            border: "1.5px solid rgba(243,248,241,0.22)",
            position: "relative",
            overflow: "hidden",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {/* Sliding inner clip card */}
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: "rgba(243,248,241,0.26)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              animation: "ttSwipeCard 1.5s cubic-bezier(0.22, 1, 0.36, 1) infinite",
            }}
          >
            <svg width="26" height="28" viewBox="0 0 26 28" fill="none">
              <path d="M6 4.5L22 14L6 23.5V4.5Z" fill={C.ink} fillOpacity="0.65" />
            </svg>
          </div>
          {/* Home bar */}
          <div
            style={{
              position: "absolute",
              bottom: 8,
              width: 28,
              height: 3.5,
              borderRadius: 2,
              background: "rgba(243,248,241,0.55)",
            }}
          />
        </div>

        {/* Outlined hand icon */}
        <svg
          width="60"
          height="52"
          viewBox="0 0 60 52"
          fill="none"
          style={{
            position: "absolute",
            right: 2,
            top: 56,
            animation: "ttSwipeHand 1.5s cubic-bezier(0.22, 1, 0.36, 1) infinite",
            filter: "drop-shadow(0 4px 10px rgba(0,0,0,0.4))",
          }}
        >
          <path
            d="M27 18L10 13.5C7.8 12.9 5.8 14.3 5.5 16.4C5.2 18.4 6.5 20.2 8.5 20.8L23 25L18.5 30.5C17.2 32.1 17.5 34.5 19.2 35.6C20.5 36.5 22.3 36.4 23.6 35.4L28 32.2H39C45.8 32.2 51 27.1 51 20.4V18.8C51 12.6 46 7.8 39.8 7.8H35.2C32 7.8 29.1 9.5 27.5 12.2L27 18Z"
            fill={C.ink}
            stroke={C.chalk}
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    </div>
  );
}
