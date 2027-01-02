import { useState } from "react";
import { haptic } from "../lib/nativeBridge";
import { shareStaffInvite, trackStaffInvite } from "../lib/staffInviteExperiment";

/**
 * PLA-79 variant — "Who else do you coach with?" invite step.
 *
 * Copied from Slack's onboarding invite step (Mobbin
 * https://mobbin.com/screens/366f0063-2d26-48c5-8588-87b139f8a85a): top bar with "Skip" at the top
 * right, a progress line under it, a centered bold question headline, a one-line gray subtitle,
 * and stacked full-width rounded buttons with an icon + label, the first being "Share a Link".
 * Todoist (https://mobbin.com/screens/35909c26-62ee-4cf4-bf70-a979fba635b7) uses the same layout
 * with "Share Invite Link". PlaySave keeps one share button (the native share sheet already lists
 * Messages, GroupMe, WhatsApp and the rest) and turns Slack's bottom "Next" into "Continue" once
 * the invite went out.
 */
const C = {
  chalk: "#F3F8F1",
  ink: "#0B2414",
  sub: "#55705E",
  orange: "#B84400",
  field: "#1A7338",
  white: "#FFFFFF",
  border: "rgba(11,36,20,0.14)",
  sans: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif",
};

function ShareIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 15V3" />
      <path d="m7.5 7.5 4.5-4.5 4.5 4.5" />
      <path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  );
}

function PeopleIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke={C.ink} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="9" cy="8" r="3.4" />
      <path d="M2.8 20a6.2 6.2 0 0 1 12.4 0" />
      <circle cx="17" cy="9" r="2.6" />
      <path d="M16.2 14.2A5.2 5.2 0 0 1 21.5 19" />
    </svg>
  );
}

export function StaffInviteStep({ onDone }: { onDone: (outcome: "shared" | "skipped") => void }) {
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [taps, setTaps] = useState(0);


  const onShare = () => {
    if (busy) return;
    haptic("medium");
    const n = taps + 1;
    setTaps(n);
    trackStaffInvite("staff_invite_share_tapped", { tap_number: n });
    setBusy(true);
    setNote(null);
    // Called synchronously inside the tap so iOS allows the share sheet.
    void shareStaffInvite().then(({ result, via }) => {
      setBusy(false);
      if (result === "shared") {
        trackStaffInvite("staff_invite_share_completed", { via, tap_number: n });
        haptic("success");
        setShared(true);
      } else if (result === "cancelled") {
        trackStaffInvite("staff_invite_share_cancelled", { via, tap_number: n });
      } else {
        setNote("Sharing isn't available here. You can skip for now.");
      }
    });
  };

  const onSkip = () => {
    haptic("light");
    trackStaffInvite("staff_invite_skipped", { after_share: shared, share_taps: taps });
    onDone("skipped");
  };

  const onContinue = () => {
    haptic("medium");
    trackStaffInvite("staff_invite_continued", { share_taps: taps });
    onDone("shared");
  };

  return (
    <div
      data-testid="staff-invite-step"
      data-shared={shared ? "1" : "0"}
      style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, fontFamily: C.sans }}
    >
      {/* Top bar: Skip at the top right (Slack onboarding invite step) */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
          padding: "calc(12px + var(--pb-safe-top, env(safe-area-inset-top, 0px))) 20px 10px",
          minHeight: 40,
        }}
      >
        {!shared ? (
          <button
            type="button"
            data-testid="staff-invite-skip"
            onClick={onSkip}
            style={{
              minHeight: 40,
              padding: "0 6px",
              border: "none",
              background: "none",
              color: C.sub,
              fontSize: 16,
              fontWeight: 500,
              fontFamily: C.sans,
              cursor: "pointer",
            }}
          >
            Skip
          </button>
        ) : (
          <div style={{ height: 40 }} />
        )}
      </div>
      <div style={{ padding: "0 20px" }}>
        <div style={{ height: 4, borderRadius: 2, background: "rgba(11,36,20,0.12)", overflow: "hidden" }}>
          <div style={{ width: "100%", height: "100%", background: C.ink, borderRadius: 2 }} />
        </div>
      </div>

      <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", padding: "36px 24px 0", textAlign: "center" }}>
        <div
          style={{
            width: 84,
            height: 84,
            borderRadius: 42,
            background: shared ? C.field : "rgba(11,36,20,0.06)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            marginBottom: 22,
          }}
        >
          {shared ? <CheckIcon /> : <PeopleIcon />}
        </div>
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
          {shared ? "Invite sent" : "Who else do you coach with?"}
        </h1>
        <p style={{ margin: "10px 0 0", fontSize: 16, lineHeight: 1.4, color: C.sub, maxWidth: 320 }}>
          {shared
            ? "Plays are better when the coaches you work with can see them too."
            : "Send PlaySave to the coaches you work with, like a staff group chat, so plays are easy to pass around."}
        </p>

        {!shared && (
          <button
            type="button"
            data-testid="staff-invite-share"
            onClick={onShare}
            style={{
              marginTop: 30,
              width: "100%",
              maxWidth: 360,
              minHeight: 56,
              borderRadius: 14,
              border: `1.5px solid ${C.border}`,
              background: C.white,
              color: C.ink,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 10,
              fontSize: 17,
              fontWeight: 600,
              fontFamily: C.sans,
              cursor: "pointer",
              boxShadow: "0 1px 3px rgba(11,36,20,0.06)",
            }}
          >
            <ShareIcon />
            Share invite
          </button>
        )}
        {shared && (
          <button
            type="button"
            data-testid="staff-invite-share-again"
            onClick={onShare}
            style={{
              marginTop: 26,
              minHeight: 44,
              padding: "0 12px",
              border: "none",
              background: "none",
              color: C.ink,
              fontSize: 16,
              fontWeight: 600,
              fontFamily: C.sans,
              textDecoration: "underline",
              cursor: "pointer",
            }}
          >
            Share again
          </button>
        )}
        {note && <p role="status" style={{ margin: "14px 0 0", fontSize: 14, color: C.sub }}>{note}</p>}
      </div>

      <div style={{ padding: "14px 20px max(20px, var(--pb-safe-bottom, env(safe-area-inset-bottom, 0px)))" }}>
        {shared ? (
          <button
            type="button"
            data-testid="staff-invite-continue"
            onClick={onContinue}
            style={{
              width: "100%",
              minHeight: 54,
              borderRadius: 999,
              border: "none",
              background: C.ink,
              color: C.white,
              fontSize: 16,
              fontWeight: 700,
              fontFamily: C.sans,
              cursor: "pointer",
            }}
          >
            Continue
          </button>
        ) : (
          <div style={{ minHeight: 54 }} />
        )}
      </div>
    </div>
  );
}
