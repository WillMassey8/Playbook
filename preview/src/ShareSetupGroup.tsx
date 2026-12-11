/**
 * PLA-29 "Get started" checklist (Profile): share-bar setup progress.
 *
 * Truth lives in the iOS shell (App Group shareSetup.json), pushed here as
 * window.__pbShareSetup + the "pb-share-setup" event. Only shown on shell
 * builds that advertise the "shareSetup" capability (1.0.2+).
 *
 *  • Pin PlaySave to your share bar — checked when the coach confirms it in the
 *    native prompt ("Yes, it's pinned" / "I already did it"). iOS gives apps no
 *    way to read share-sheet Favorites, so confirmation is the only signal.
 *  • Save a play from Instagram or TikTok — checked automatically once a clip
 *    arrives through the share extension.
 */
import { useEffect, useState, type ReactNode } from "react";
import { NativeBridge, shellCan } from "./lib/nativeBridge";
import { supabase } from "./lib/supabase";
import { coachFirstName } from "./lib/coachName";

export type ShareSetupState = { pinned: boolean; firstShare: boolean; shareCount?: number; promptShown?: boolean };

declare global {
  interface Window { __pbShareSetup?: ShareSetupState }
}

type RowProps = { iconBg: string; iconEl: ReactNode; label: string; value?: string; last?: boolean; onPress?: () => void };

function Check({ done, n }: { done: boolean; n: number }) {
  return done ? (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <circle cx="8" cy="8" r="8" fill="#1A7338" />
      <path d="M4.5 8.2l2.2 2.2 4.8-4.8" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ) : (
    <span style={{ fontSize: 13, fontWeight: 700, color: "#B84400" }}>{n}</span>
  );
}

export default function ShareSetupGroup({ Group, Row, onHowItWorks }: {
  Group: (p: { label?: string; children: ReactNode }) => ReactNode;
  Row: (p: RowProps) => ReactNode;
  onHowItWorks: () => void;
}) {
  const supported = NativeBridge.available && shellCan("shareSetup");
  const [state, setState] = useState<ShareSetupState>(
    () => (typeof window !== "undefined" && window.__pbShareSetup) || { pinned: false, firstShare: false });

  useEffect(() => {
    if (!supported) return;
    const on = (e: Event) => {
      const d = (e as CustomEvent<ShareSetupState>).detail;
      if (d) setState(d);
    };
    window.addEventListener("pb-share-setup", on as EventListener);
    void supabase.auth.getUser().then(({ data }) => {
      NativeBridge.post({ type: "shareSetup", action: "state",
        firstName: coachFirstName(data.user?.user_metadata) ?? undefined });
    }).catch(() => NativeBridge.post({ type: "shareSetup", action: "state" }));
    return () => window.removeEventListener("pb-share-setup", on as EventListener);
  }, [supported]);

  if (!supported) return null;
  const bg = (done: boolean) => (done ? "rgba(26,115,56,0.14)" : "rgba(184,68,0,0.12)");
  return (
    <Group label="Get started">
      <Row iconBg={bg(state.pinned)} iconEl={<Check done={state.pinned} n={1} />}
        label="Pin to your share bar" value={state.pinned ? "Done" : "Set up"}
        onPress={() => NativeBridge.post({ type: "shareSetup", action: "open" })} />
      <Row iconBg={bg(state.firstShare)} iconEl={<Check done={state.firstShare} n={2} />} last
        label="Save your first play" value={state.firstShare ? "Done" : "Not yet"}
        onPress={onHowItWorks} />
    </Group>
  );
}
