import React, { useEffect, useMemo, useState } from "react";
import { tap as haptic } from "./firstrun/haptics";
import {
  buildStaffInviteUrl,
  extractJoinToken,
  formatStaffCoachName,
  previewStaffInvite,
  type SaveDestination,
  type StaffInvitePreview,
  type StaffPlay,
  useStaff,
} from "./lib/staff";

const PALETTE = {
  ink: "#0B2414",
  white: "#FFFFFF",
  chalk: "#F3F8F1",
  ash: "#3E5A47",
  graphite: "#55705E",
  dove: "#8FA898",
  rust: "#B84400",
  field: "#1A7338",
  fieldTint: "#DDEFE1",
  rustTint: "#FFEBDC",
  serif: "'Playfair Display', 'Georgia', serif",
  sans: "'Inter', system-ui, -apple-system, sans-serif",
  cardShadow:
    "rgba(11,36,20,0.06) 0px 0px 0px 1px, rgba(0,0,0,0.08) 0px 14px 20px -6px, rgba(0,0,0,0.04) 0px 6px 8px -6px",
};

function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return Promise.resolve(ok);
  } catch {
    return Promise.resolve(false);
  }
}

async function shareInvite(staffName: string, token: string): Promise<"shared" | "copied" | "failed"> {
  const url = buildStaffInviteUrl(token);
  const text = `Join our ${staffName} staff playbook on PlaySave`;
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share({ title: `${staffName} — PlaySave`, text, url });
      return "shared";
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return "failed";
    }
  }
  const ok = await copyToClipboard(url);
  return ok ? "copied" : "failed";
}

function coachInitials(label: string): string {
  const cleaned = label.replace(/^coach\s+/i, "").trim();
  if (!cleaned) return "C";
  const parts = cleaned.split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return cleaned.slice(0, 2).toUpperCase();
}

function platformLabel(p: string | null): string {
  if (p === "twitter") return "X";
  if (p === "instagram") return "Instagram";
  if (p === "tiktok") return "TikTok";
  if (p === "facebook") return "Facebook";
  return "Clip";
}

// ─── 1. My Playbook | Staff toggle ───────────────────────────────────────────
// Copied from the iOS UISegmentedControl: a rounded track with one raised thumb that
// slides to the selected half. The thumb uses the brand forest ink so the selected
// side is obvious. Each half is a full-height tap target of at least 44pt.
export function StaffSegmentControl({
  value,
  onChange,
  isDark,
  staffCount,
  pendingRequestCount = 0,
}: {
  value: "personal" | "staff";
  onChange: (v: "personal" | "staff") => void;
  isDark: boolean;
  staffCount: number;
  pendingRequestCount?: number;
}) {
  const staff = value === "staff";
  const trackBg = isDark ? "rgba(255,255,255,0.10)" : "rgba(11,36,20,0.08)";
  const thumbBg = isDark ? PALETTE.chalk : PALETTE.ink;
  const activeText = isDark ? PALETTE.ink : PALETTE.chalk;
  const idleText = isDark ? "rgba(255,255,255,0.70)" : "rgba(11,36,20,0.62)";
  const reduceMotion = (() => {
    try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
  })();

  return (
    <div
      role="tablist"
      aria-label="Playbook space"
      data-testid="playbook-space-segment"
      style={{
        position: "relative",
        display: "grid",
        gridTemplateColumns: "1fr 1fr",
        minHeight: 48,
        borderRadius: 14,
        background: trackBg,
        marginBottom: 12,
        padding: 0,
      }}
    >
      <div
        aria-hidden="true"
        data-testid="segment-thumb"
        style={{
          position: "absolute",
          top: 3,
          bottom: 3,
          left: 3,
          width: "calc(50% - 3px)",
          borderRadius: 11,
          background: thumbBg,
          boxShadow: isDark ? "none" : "0 1px 4px rgba(11,36,20,0.22)",
          transform: staff ? "translateX(100%)" : "translateX(0)",
          transition: reduceMotion ? "none" : "transform 280ms cubic-bezier(0.22, 1, 0.36, 1)",
          pointerEvents: "none",
        }}
      />
      {(["personal", "staff"] as const).map(key => {
        const active = value === key;
        return (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid={key === "personal" ? "segment-personal" : "segment-staff"}
            onClick={() => {
              if (!active) {
                haptic("selection");
                onChange(key);
              }
            }}
            style={{
              position: "relative",
              zIndex: 1,
              minHeight: 48,
              height: "100%",
              width: "100%",
              borderRadius: 14,
              border: "none",
              cursor: "pointer",
              background: "transparent",
              color: active ? activeText : idleText,
              fontFamily: PALETTE.sans,
              fontSize: 15,
              fontWeight: active ? 700 : 600,
              letterSpacing: "-0.01em",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              padding: 0,
              WebkitTapHighlightColor: "transparent",
              transition: reduceMotion ? "none" : "color 220ms ease",
            }}
          >
            <span>{key === "personal" ? "My Playbook" : "Staff"}</span>
            {key === "staff" && pendingRequestCount > 0 && (
              <span
                data-testid="staff-pending-badge"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  minWidth: 18,
                  height: 18,
                  padding: "0 5px",
                  borderRadius: 999,
                  background: PALETTE.rust,
                  color: "#FFFFFF",
                  fontSize: 11,
                  fontWeight: 700,
                  lineHeight: 1,
                }}
              >
                {pendingRequestCount}
              </span>
            )}
            {key === "staff" && staffCount > 0 && (
              <span
                data-testid="segment-staff-count"
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  padding: "1px 6px",
                  borderRadius: 999,
                  background: active
                    ? (isDark ? "rgba(11,36,20,0.12)" : "rgba(243,248,241,0.18)")
                    : (isDark ? "rgba(255,255,255,0.12)" : "rgba(11,36,20,0.08)"),
                  color: active ? activeText : idleText,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {staffCount}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// ─── 2. Pinterest-style Save Destination Bar inside FilePlaySheet ────────────
export function SaveDestinationBar({
  value,
  onChange,
  staffName,
}: {
  value: SaveDestination;
  onChange: (v: SaveDestination) => void;
  staffName: string;
}) {
  const opts: { id: SaveDestination; label: string }[] = [
    { id: "personal", label: "My Playbook" },
    { id: "staff", label: "Staff" },
    { id: "both", label: "Both" },
  ];
  return (
    <div
      data-testid="save-destination-bar"
      style={{
        padding: "0 18px 12px",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 6,
        }}
      >
        <span
          style={{
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: "0.06em",
            textTransform: "uppercase",
            color: "rgba(243,248,241,0.58)",
            fontFamily: PALETTE.sans,
          }}
        >
          Save to
        </span>
        <span
          style={{
            fontSize: 12,
            color: "rgba(243,248,241,0.68)",
            fontFamily: PALETTE.sans,
            maxWidth: "65%",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {value === "personal" ? "Only you" : value === "staff" ? staffName : `You + ${staffName}`}
        </span>
      </div>
      <div
        role="radiogroup"
        aria-label="Save destination"
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr 1fr",
          gap: 4,
          padding: 4,
          borderRadius: 12,
          background: "rgba(243,248,241,0.08)",
        }}
      >
        {opts.map(opt => {
          const active = value === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              data-testid={`save-dest-${opt.id}`}
              onClick={() => {
                haptic("selection");
                onChange(opt.id);
              }}
              style={{
                minHeight: 36,
                borderRadius: 9,
                border: "none",
                cursor: "pointer",
                background: active ? PALETTE.field : "transparent",
                color: active ? "#FFFFFF" : "rgba(243,248,241,0.75)",
                fontSize: 13,
                fontWeight: active ? 700 : 600,
                fontFamily: PALETTE.sans,
                letterSpacing: "-0.01em",
                transition: "background 140ms ease, color 140ms ease",
              }}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ─── 3. Shared Modal Sheet Container ─────────────────────────────────────────
function StaffModalSheet({
  title,
  subtitle,
  onClose,
  isDark,
  testId,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  isDark: boolean;
  testId: string;
  children: React.ReactNode;
}) {
  const bg = isDark ? "#141816" : PALETTE.chalk;
  const text = isDark ? "#FFFFFF" : PALETTE.ink;
  const sec = isDark ? "rgba(255,255,255,0.62)" : PALETTE.ash;

  return (
    <div
      data-testid={testId}
      onClick={e => {
        if (e.target === e.currentTarget) {
          haptic("light");
          onClose();
        }
      }}
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 960,
        background: "rgba(11,36,20,0.48)",
        backdropFilter: "blur(6px)",
        WebkitBackdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          width: "100%",
          maxHeight: "88%",
          overflowY: "auto",
          background: bg,
          borderTopLeftRadius: 24,
          borderTopRightRadius: 24,
          padding: "10px 20px calc(24px + env(safe-area-inset-bottom, 0px))",
          boxShadow: "0 -12px 36px rgba(0,0,0,0.22)",
          fontFamily: PALETTE.sans,
        }}
      >
        <div
          style={{
            width: 36,
            height: 4,
            borderRadius: 99,
            background: isDark ? "rgba(255,255,255,0.2)" : "rgba(11,36,20,0.16)",
            margin: "0 auto 14px",
          }}
        />
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, marginBottom: 14 }}>
          <div>
            <h2
              style={{
                margin: 0,
                fontFamily: PALETTE.serif,
                fontSize: 24,
                fontWeight: 500,
                color: text,
                letterSpacing: "-0.02em",
                lineHeight: 1.15,
              }}
            >
              {title}
            </h2>
            {subtitle && (
              <div style={{ fontSize: 13, color: sec, marginTop: 4 }}>{subtitle}</div>
            )}
          </div>
          <button
            type="button"
            aria-label="Close"
            data-testid={`${testId}-close`}
            onClick={() => {
              haptic("light");
              onClose();
            }}
            style={{
              width: 36,
              height: 36,
              borderRadius: 18,
              border: "none",
              cursor: "pointer",
              background: isDark ? "rgba(255,255,255,0.10)" : "rgba(11,36,20,0.08)",
              color: text,
              fontSize: 18,
              lineHeight: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ─── 4. Create Staff Sheet (Apple Photos Shared Album pattern) ───────────────
export function CreateStaffSheet({
  isDark,
  onClose,
  onCreated,
}: {
  isDark: boolean;
  onClose: () => void;
  onCreated?: (staffName: string) => void;
}) {
  const { createNewStaff } = useStaff();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const text = isDark ? "#FFFFFF" : PALETTE.ink;
  const inputBg = isDark ? "rgba(255,255,255,0.08)" : PALETTE.white;
  const inputBdr = isDark ? "rgba(255,255,255,0.14)" : "rgba(11,36,20,0.14)";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    haptic("light");
    setBusy(true);
    setErr(null);
    const res = await createNewStaff(name.trim());
    setBusy(false);
    if (!res.ok) {
      setErr(res.error || "Couldn't create staff.");
      return;
    }
    haptic("success");
    onCreated?.(res.staff?.name ?? name.trim());
    onClose();
  }

  return (
    <StaffModalSheet
      title="New Staff Playbook"
      subtitle="Every coach on your staff saves to one shared playbook."
      onClose={onClose}
      isDark={isDark}
      testId="create-staff-sheet"
    >
      <form onSubmit={submit}>
        <label
          htmlFor="staff-name-input"
          style={{
            display: "block",
            fontSize: 13,
            fontWeight: 600,
            color: isDark ? "rgba(255,255,255,0.75)" : PALETTE.ash,
            marginBottom: 6,
          }}
        >
          Staff name
        </label>
        <input
          id="staff-name-input"
          data-testid="create-staff-input"
          type="text"
          value={name}
          maxLength={80}
          autoFocus
          placeholder="Mosley Dolphins Staff"
          onChange={e => {
            haptic("selection");
            setName(e.target.value);
            if (err) setErr(null);
          }}
          style={{
            width: "100%",
            boxSizing: "border-box",
            minHeight: 48,
            padding: "12px 14px",
            borderRadius: 14,
            border: `1.5px solid ${inputBdr}`,
            background: inputBg,
            color: text,
            fontSize: 16,
            fontFamily: PALETTE.sans,
            outline: "none",
          }}
        />
        {err && (
          <div style={{ color: PALETTE.rust, fontSize: 13, fontWeight: 600, marginTop: 8 }}>{err}</div>
        )}
        <button
          type="submit"
          data-testid="create-staff-submit"
          disabled={!name.trim() || busy}
          style={{
            width: "100%",
            minHeight: 50,
            marginTop: 16,
            borderRadius: 14,
            border: "none",
            cursor: !name.trim() || busy ? "default" : "pointer",
            background: !name.trim() || busy ? "rgba(11,36,20,0.28)" : PALETTE.ink,
            color: "#FFFFFF",
            fontSize: 16,
            fontWeight: 700,
            fontFamily: PALETTE.sans,
          }}
        >
          {busy ? "Creating…" : "Create Staff"}
        </button>
      </form>
    </StaffModalSheet>
  );
}

// ─── 5. Join Staff Sheet (Invite Link & Manual Paste) ────────────────────────
export function JoinStaffSheet({
  initialToken,
  isDark,
  onClose,
  onJoined,
}: {
  initialToken?: string | null;
  isDark: boolean;
  onClose: () => void;
  onJoined?: (staffName: string) => void;
}) {
  const { joinByToken } = useStaff();
  const [rawInput, setRawInput] = useState(initialToken ?? "");
  const [preview, setPreview] = useState<StaffInvitePreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(!!initialToken);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const token = useMemo(() => extractJoinToken(rawInput), [rawInput]);

  useEffect(() => {
    if (!initialToken) return;
    let alive = true;
    setLoadingPreview(true);
    setErr(null);
    previewStaffInvite(initialToken).then(res => {
      if (!alive) return;
      setPreview(res);
      setLoadingPreview(false);
      if (!res.found) setErr("This invite link is invalid or has been reset by the Head Coach.");
    });
    return () => { alive = false; };
  }, [initialToken]);

  async function lookupManual() {
    if (!token) {
      setErr("Paste an invite link or code from your Head Coach.");
      return;
    }
    haptic("light");
    setLoadingPreview(true);
    setErr(null);
    const res = await previewStaffInvite(token);
    setLoadingPreview(false);
    setPreview(res);
    if (!res.found) setErr("We couldn't find a staff for that invite link.");
  }

  async function confirmJoin() {
    if (!token || busy) return;
    haptic("light");
    setBusy(true);
    setErr(null);
    const res = await joinByToken(token);
    setBusy(false);
    if (!res.ok) {
      setErr(res.error || "Couldn't join staff.");
      return;
    }
    haptic("success");
    onJoined?.(res.staff?.name ?? preview?.name ?? "Staff");
    onClose();
  }

  const text = isDark ? "#FFFFFF" : PALETTE.ink;
  const sec = isDark ? "rgba(255,255,255,0.65)" : PALETTE.ash;
  const cardBg = isDark ? "rgba(255,255,255,0.07)" : PALETTE.white;

  return (
    <StaffModalSheet
      title={preview?.found ? `Join ${preview.name}` : "Join a Staff Playbook"}
      subtitle={
        preview?.found
          ? `Head Coach: ${formatStaffCoachName(preview.owner_name)} · ${preview.member_count ?? 1} ${preview.member_count === 1 ? "coach" : "coaches"}`
          : "Paste the invite link your Head Coach sent you."
      }
      onClose={onClose}
      isDark={isDark}
      testId="join-staff-sheet"
    >
      {loadingPreview ? (
        <div style={{ padding: "20px 0", textAlign: "center", fontSize: 15, color: sec }}>
          Checking invite link…
        </div>
      ) : preview?.found ? (
        <div>
          <div
            style={{
              background: cardBg,
              borderRadius: 16,
              padding: 16,
              boxShadow: isDark ? "none" : PALETTE.cardShadow,
              marginBottom: 16,
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em", color: PALETTE.field }}>
              Staff Playbook Invite
            </div>
            <div style={{ fontFamily: PALETTE.serif, fontSize: 22, color: text, marginTop: 4 }}>
              {preview.name}
            </div>
            <div style={{ fontSize: 14, color: sec, marginTop: 6, lineHeight: 1.45 }}>
              Every play saved to Staff shows up for all coaches here. Your personal playbook stays separate.
            </div>
          </div>
          {err && <div style={{ color: PALETTE.rust, fontSize: 13, fontWeight: 600, marginBottom: 10 }}>{err}</div>}
          <button
            type="button"
            data-testid="join-staff-confirm"
            disabled={busy}
            onClick={confirmJoin}
            style={{
              width: "100%",
              minHeight: 50,
              borderRadius: 14,
              border: "none",
              cursor: busy ? "default" : "pointer",
              background: PALETTE.field,
              color: "#FFFFFF",
              fontSize: 16,
              fontWeight: 700,
              fontFamily: PALETTE.sans,
            }}
          >
            {busy ? "Joining…" : preview.already_member ? "Open Staff Playbook" : "Join Staff"}
          </button>
        </div>
      ) : (
        <div>
          <input
            data-testid="join-staff-input"
            type="text"
            value={rawInput}
            placeholder="Paste invite link (e.g. https://…?join=…)"
            onChange={e => {
              haptic("selection");
              setRawInput(e.target.value);
              if (err) setErr(null);
            }}
            style={{
              width: "100%",
              boxSizing: "border-box",
              minHeight: 48,
              padding: "12px 14px",
              borderRadius: 14,
              border: `1.5px solid ${isDark ? "rgba(255,255,255,0.14)" : "rgba(11,36,20,0.14)"}`,
              background: isDark ? "rgba(255,255,255,0.08)" : PALETTE.white,
              color: text,
              fontSize: 16,
              fontFamily: PALETTE.sans,
              outline: "none",
            }}
          />
          {err && <div style={{ color: PALETTE.rust, fontSize: 13, fontWeight: 600, marginTop: 8 }}>{err}</div>}
          <button
            type="button"
            data-testid="join-staff-lookup"
            disabled={!rawInput.trim() || loadingPreview}
            onClick={lookupManual}
            style={{
              width: "100%",
              minHeight: 50,
              marginTop: 14,
              borderRadius: 14,
              border: "none",
              cursor: !rawInput.trim() ? "default" : "pointer",
              background: !rawInput.trim() ? "rgba(11,36,20,0.28)" : PALETTE.ink,
              color: "#FFFFFF",
              fontSize: 16,
              fontWeight: 700,
              fontFamily: PALETTE.sans,
            }}
          >
            Continue
          </button>
        </div>
      )}
    </StaffModalSheet>
  );
}

// ─── 6. Staff Members & Invite Sheet (Apple Photos + GameChanger + Notion) ───
export function StaffMembersSheet({
  isDark,
  onClose,
  onToast,
}: {
  isDark: boolean;
  onClose: () => void;
  onToast: (msg: string) => void;
}) {
  const { activeStaff, members, currentUserId, isOwner, removeMember, resetInviteLink } = useStaff();
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);

  if (!activeStaff) return null;

  const text = isDark ? "#FFFFFF" : PALETTE.ink;
  const sec = isDark ? "rgba(255,255,255,0.62)" : PALETTE.ash;
  const cardBg = isDark ? "rgba(255,255,255,0.07)" : PALETTE.white;
  const inviteUrl = buildStaffInviteUrl(activeStaff.invite_token);

  async function onShare() {
    if (!activeStaff) return;
    haptic("light");
    const r = await shareInvite(activeStaff.name, activeStaff.invite_token);
    if (r === "copied") onToast("Invite link copied — paste it in your staff text");
    else if (r === "shared") onToast("Invite link shared");
  }

  async function onCopy() {
    haptic("light");
    const ok = await copyToClipboard(inviteUrl);
    if (ok) {
      haptic("success");
      onToast("Invite link copied");
    }
  }

  async function onResetLink() {
    if (!activeStaff || resetting) return;
    haptic("light");
    setResetting(true);
    const r = await resetInviteLink(activeStaff.id);
    setResetting(false);
    if (r.ok) {
      haptic("success");
      onToast("New invite link created");
    }
  }

  async function onRemove(userId: string) {
    if (!activeStaff || busyId) return;
    haptic("light");
    setBusyId(userId);
    const r = await removeMember(activeStaff.id, userId);
    setBusyId(null);
    setConfirmId(null);
    if (r.ok) {
      haptic("success");
      if (userId === currentUserId) {
        onToast(`Left ${activeStaff.name}`);
        onClose();
      } else {
        onToast("Coach removed from staff");
      }
    } else {
      onToast(r.error || "Couldn't remove coach");
    }
  }

  return (
    <StaffModalSheet
      title={activeStaff.name}
      subtitle={`${members.length} ${members.length === 1 ? "coach" : "coaches"} on staff`}
      onClose={onClose}
      isDark={isDark}
      testId="staff-members-sheet"
    >
      {/* Invite Link Card */}
      <div
        style={{
          background: cardBg,
          borderRadius: 16,
          padding: 14,
          boxShadow: isDark ? "none" : PALETTE.cardShadow,
          marginBottom: 16,
        }}
      >
        <div style={{ fontSize: 13, fontWeight: 700, color: text, marginBottom: 4 }}>
          Invite coaches
        </div>
        <div style={{ fontSize: 13, color: sec, lineHeight: 1.4, marginBottom: 12 }}>
          Drop this link in your staff group text. Any coach who taps it joins {activeStaff.name}.
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            data-testid="staff-share-invite"
            onClick={onShare}
            style={{
              flex: 1,
              minHeight: 44,
              borderRadius: 12,
              border: "none",
              cursor: "pointer",
              background: PALETTE.field,
              color: "#FFFFFF",
              fontSize: 14,
              fontWeight: 700,
              fontFamily: PALETTE.sans,
            }}
          >
            Share Invite Link
          </button>
          <button
            type="button"
            data-testid="staff-copy-invite"
            onClick={onCopy}
            style={{
              minHeight: 44,
              padding: "0 14px",
              borderRadius: 12,
              border: `1px solid ${isDark ? "rgba(255,255,255,0.16)" : "rgba(11,36,20,0.14)"}`,
              cursor: "pointer",
              background: "transparent",
              color: text,
              fontSize: 14,
              fontWeight: 600,
              fontFamily: PALETTE.sans,
            }}
          >
            Copy
          </button>
        </div>
        <div
          data-testid="staff-invite-url"
          style={{
            marginTop: 10,
            padding: "8px 10px",
            borderRadius: 10,
            background: isDark ? "rgba(255,255,255,0.05)" : PALETTE.chalk,
            fontSize: 12,
            color: sec,
            wordBreak: "break-all",
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          }}
        >
          {inviteUrl}
        </div>
        {isOwner && (
          <button
            type="button"
            data-testid="staff-reset-invite"
            disabled={resetting}
            onClick={onResetLink}
            style={{
              marginTop: 8,
              border: "none",
              background: "none",
              padding: "4px 0",
              cursor: "pointer",
              fontSize: 12,
              fontWeight: 600,
              color: PALETTE.rust,
              fontFamily: PALETTE.sans,
            }}
          >
            {resetting ? "Resetting link…" : "Reset invite link"}
          </button>
        )}
      </div>

      {/* Member List */}
      <div
        style={{
          fontSize: 11,
          fontWeight: 700,
          textTransform: "uppercase",
          letterSpacing: "0.06em",
          color: sec,
          marginBottom: 8,
        }}
      >
        Coaches
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {members.map(m => {
          const label = formatStaffCoachName(m.coach_name);
          const isSelf = m.user_id === currentUserId;
          const isRowOwner = m.role === "owner";
          const canRemove = isOwner && !isRowOwner;
          const confirming = confirmId === m.user_id;

          return (
            <div
              key={m.user_id}
              data-testid={`staff-member-row-${m.role}`}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                padding: "10px 12px",
                borderRadius: 14,
                background: cardBg,
                boxShadow: isDark ? "none" : PALETTE.cardShadow,
              }}
            >
              <div
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 19,
                  background: isRowOwner ? PALETTE.rustTint : PALETTE.fieldTint,
                  color: isRowOwner ? PALETTE.rust : PALETTE.ink,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 13,
                  fontWeight: 800,
                  flexShrink: 0,
                }}
              >
                {coachInitials(label)}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 15, fontWeight: 700, color: text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {label} {isSelf && <span style={{ fontWeight: 500, color: sec }}>(You)</span>}
                </div>
                <div style={{ fontSize: 12, fontWeight: 600, color: isRowOwner ? PALETTE.rust : PALETTE.field, marginTop: 1 }}>
                  {isRowOwner ? "Head Coach" : "Coach"}
                </div>
              </div>
              {canRemove && !confirming && (
                <button
                  type="button"
                  data-testid="staff-remove-member"
                  onClick={() => {
                    haptic("light");
                    setConfirmId(m.user_id);
                  }}
                  style={{
                    minHeight: 34,
                    padding: "0 12px",
                    borderRadius: 10,
                    border: "none",
                    cursor: "pointer",
                    background: isDark ? "rgba(184,68,0,0.22)" : PALETTE.rustTint,
                    color: PALETTE.rust,
                    fontSize: 13,
                    fontWeight: 700,
                    fontFamily: PALETTE.sans,
                  }}
                >
                  Remove
                </button>
              )}
              {canRemove && confirming && (
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    data-testid="staff-remove-confirm"
                    disabled={busyId === m.user_id}
                    onClick={() => onRemove(m.user_id)}
                    style={{
                      minHeight: 34,
                      padding: "0 10px",
                      borderRadius: 10,
                      border: "none",
                      cursor: "pointer",
                      background: PALETTE.rust,
                      color: "#FFFFFF",
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  >
                    {busyId === m.user_id ? "…" : "Confirm"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      haptic("light");
                      setConfirmId(null);
                    }}
                    style={{
                      minHeight: 34,
                      padding: "0 10px",
                      borderRadius: 10,
                      border: "none",
                      cursor: "pointer",
                      background: isDark ? "rgba(255,255,255,0.10)" : "rgba(11,36,20,0.08)",
                      color: text,
                      fontSize: 12,
                      fontWeight: 600,
                    }}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Non-owner Leave Staff button */}
      {!isOwner && currentUserId && (
        <button
          type="button"
          data-testid="staff-leave"
          disabled={busyId === currentUserId}
          onClick={() => onRemove(currentUserId)}
          style={{
            width: "100%",
            minHeight: 46,
            marginTop: 18,
            borderRadius: 14,
            border: `1px solid rgba(184,68,0,0.35)`,
            background: "transparent",
            color: PALETTE.rust,
            fontSize: 15,
            fontWeight: 700,
            cursor: "pointer",
            fontFamily: PALETTE.sans,
          }}
        >
          {busyId === currentUserId ? "Leaving…" : "Leave Staff"}
        </button>
      )}
    </StaffModalSheet>
  );
}

// ─── 7. Staff Playbook View (inside PlaybookScreen when segment === "staff") ─
/**
 * Slim staff controls shown above the shared category grid. The Staff view reuses the
 * My Playbook layout, so staff name, switching and Members/Invite live in one thin row.
 */

function StaffJoinRequestsCard({ isDark, onToast }: { isDark: boolean; onToast?: (msg: string) => void }) {
  const { isOwner, pendingJoinRequests, respondJoinRequest } = useStaff();
  const [busyId, setBusyId] = useState<string | null>(null);
  if (!isOwner || pendingJoinRequests.length === 0) return null;

  const bg = isDark ? "rgba(184,68,0,0.16)" : PALETTE.rustTint;
  const text = isDark ? "#FFFFFF" : PALETTE.ink;
  const sub = isDark ? "rgba(255,255,255,0.72)" : PALETTE.ash;

  const handle = async (reqId: string, coachName: string, approve: boolean) => {
    setBusyId(reqId);
    haptic(approve ? "medium" : "light");
    const res = await respondJoinRequest(reqId, approve);
    setBusyId(null);
    if (!res.ok) {
      onToast?.(res.error || "Couldn't update request.");
    } else {
      const label = formatStaffCoachName(coachName);
      onToast?.(approve ? `${label} joined the staff` : `Declined ${label}'s request`);
    }
  };

  return (
    <div
      data-testid="staff-join-requests-card"
      style={{
        marginTop: 10,
        borderRadius: 16,
        padding: "12px 14px",
        background: bg,
        border: `1px solid ${isDark ? "rgba(255,155,92,0.35)" : "rgba(184,68,0,0.22)"}`,
        fontFamily: PALETTE.sans,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: isDark ? "#FFB07C" : PALETTE.rust }}>
          Join requests ({pendingJoinRequests.length})
        </div>
        <div style={{ fontSize: 12, color: sub }}>Head Coach approval</div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {pendingJoinRequests.map(req => {
          const label = formatStaffCoachName(req.coach_name);
          const busy = busyId === req.id;
          return (
            <div
              key={req.id}
              data-testid="staff-join-request-row"
              data-request-id={req.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "9px 10px",
                borderRadius: 12,
                background: isDark ? "rgba(11,36,20,0.55)" : PALETTE.white,
              }}
            >
              <div
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 17,
                  background: isDark ? "rgba(26,115,56,0.28)" : PALETTE.fieldTint,
                  color: isDark ? "#9BE3B3" : PALETTE.field,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 13,
                  fontWeight: 700,
                  flexShrink: 0,
                }}
              >
                {coachInitials(label)}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {label}
                </div>
                <div style={{ fontSize: 12, color: sub }}>Wants to join this staff</div>
              </div>
              <button
                type="button"
                data-testid="staff-request-decline"
                disabled={busy}
                onClick={() => { void handle(req.id, req.coach_name, false); }}
                style={{
                  minHeight: 34,
                  padding: "0 10px",
                  borderRadius: 10,
                  border: `1px solid ${isDark ? "rgba(255,255,255,0.16)" : "rgba(11,36,20,0.14)"}`,
                  background: "transparent",
                  color: text,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: "pointer",
                  fontFamily: PALETTE.sans,
                }}
              >
                Decline
              </button>
              <button
                type="button"
                data-testid="staff-request-approve"
                disabled={busy}
                onClick={() => { void handle(req.id, req.coach_name, true); }}
                style={{
                  minHeight: 34,
                  padding: "0 12px",
                  borderRadius: 10,
                  border: "none",
                  background: PALETTE.field,
                  color: "#FFFFFF",
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: "pointer",
                  fontFamily: PALETTE.sans,
                }}
              >
                {busy ? "…" : "Approve"}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function StaffLibraryBar({
  isDark,
  staffs,
  activeStaff,
  membersCount,
  onPickStaff,
  onMembersClick,
  onToast,
}: {
  isDark: boolean;
  staffs: { id: string; name: string }[];
  activeStaff: { id: string; name: string; logo_url?: string | null; primary_color?: string | null; secondary_color?: string | null; subtitle?: string | null };
  membersCount: number;
  onPickStaff: (id: string) => void;
  onMembersClick: () => void;
  onToast?: (msg: string) => void;
}) {
  const text = isDark ? "#FFFFFF" : PALETTE.ink;
  const sec = isDark ? "rgba(255,255,255,0.62)" : PALETTE.ash;
  const switcher = staffs.length > 1 && (
    <div className="hide-scrollbar" style={{ display: "flex", gap: 6, overflowX: "auto", marginTop: 10 }}>
      {staffs.map(st => {
        const active = st.id === activeStaff.id;
        return (
          <button key={st.id} type="button"
            onClick={() => { haptic("selection"); onPickStaff(st.id); }}
            style={{ minHeight: 32, padding: "0 12px", borderRadius: 999, border: "none", cursor: "pointer", whiteSpace: "nowrap",
              background: active ? PALETTE.ink : (isDark ? "rgba(255,255,255,0.08)" : "rgba(11,36,20,0.07)"),
              color: active ? "#FFFFFF" : sec, fontSize: 13, fontWeight: 600 }}>
            {st.name}
          </button>
        );
      })}
    </div>
  );

  // Team header, copied from the MaxPreps team page header (logo badge left, team name,
  // school line under it, record strip) and GameChanger team header (member count pill).
  if (activeStaff.logo_url) {
    const primary = activeStaff.primary_color || "#0B2414";
    const accent = activeStaff.secondary_color || "#B84400";
    return (
      <div data-testid="staff-library-bar" style={{ marginTop: 10, fontFamily: PALETTE.sans }}>
        <div data-testid="staff-team-header" style={{ borderRadius: 18, overflow: "hidden", background: primary,
          boxShadow: isDark ? "none" : "0 6px 18px -8px rgba(0,0,0,0.35)", borderBottom: `3px solid ${accent}` }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "14px 14px 12px" }}>
            <div style={{ width: 64, height: 64, borderRadius: 32, background: "#FFFFFF", flexShrink: 0,
              display: "flex", alignItems: "center", justifyContent: "center", boxShadow: `0 0 0 2px ${accent}` }}>
              <img data-testid="staff-logo" src={activeStaff.logo_url} alt={`${activeStaff.name} logo`}
                style={{ width: 48, height: 42, objectFit: "contain", display: "block" }} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              {activeStaff.subtitle && (
                <div data-testid="staff-subtitle" style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase",
                  color: "rgba(255,255,255,0.82)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {activeStaff.subtitle}
                </div>
              )}
              <div data-testid="staff-active-name" style={{ fontFamily: PALETTE.serif, fontSize: 22, lineHeight: 1.15, color: "#FFFFFF",
                marginTop: 2, letterSpacing: "-0.01em", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {activeStaff.name}
              </div>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "stretch", borderTop: "1px solid rgba(255,255,255,0.14)" }}>
            <div style={{ flex: 1, padding: "8px 14px", color: "#FFFFFF" }}>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.72)" }}>Coaches</div>
              <div data-testid="staff-coach-count" style={{ fontSize: 15, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{membersCount}</div>
            </div>
            <button type="button" data-testid="staff-members-pill" onClick={() => { haptic("light"); onMembersClick(); }}
              style={{ border: "none", borderLeft: "1px solid rgba(255,255,255,0.14)", background: "rgba(255,255,255,0.08)",
                color: "#FFFFFF", padding: "0 16px", minHeight: 44, cursor: "pointer", fontSize: 14, fontWeight: 700, fontFamily: PALETTE.sans }}>
              Members & Invite
            </button>
          </div>
        </div>
        {switcher}
        <StaffJoinRequestsCard isDark={isDark} onToast={onToast} />
      </div>
    );
  }

  return (
    <div data-testid="staff-library-bar" style={{ fontFamily: PALETTE.sans }}>
    <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
      {staffs.length > 1 ? (
        <div className="hide-scrollbar" style={{ display: "flex", gap: 6, overflowX: "auto", flex: 1, minWidth: 0 }}>
          {staffs.map(st => {
            const active = st.id === activeStaff.id;
            return (
              <button key={st.id} type="button" data-testid={active ? "staff-active-name" : undefined}
                onClick={() => { haptic("selection"); onPickStaff(st.id); }}
                style={{ minHeight: 32, padding: "0 12px", borderRadius: 999, border: "none", cursor: "pointer", whiteSpace: "nowrap",
                  background: active ? PALETTE.ink : (isDark ? "rgba(255,255,255,0.08)" : "rgba(11,36,20,0.07)"),
                  color: active ? "#FFFFFF" : sec, fontSize: 13, fontWeight: 600 }}>
                {st.name}
              </button>
            );
          })}
        </div>
      ) : (
        <div data-testid="staff-active-name" style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 600, color: text,
          whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {activeStaff.name}
        </div>
      )}
      <button type="button" data-testid="staff-members-pill" onClick={() => { haptic("light"); onMembersClick(); }}
        style={{ minHeight: 32, padding: "0 12px", borderRadius: 999, border: "none", cursor: "pointer", flexShrink: 0,
          background: isDark ? "rgba(255,255,255,0.10)" : PALETTE.white, boxShadow: isDark ? "none" : "0 1px 3px rgba(0,0,0,0.08)",
          color: text, fontSize: 13, fontWeight: 700, whiteSpace: "nowrap" }}>
        {membersCount} {membersCount === 1 ? "coach" : "coaches"} · Members
      </button>
    </div>
    <StaffJoinRequestsCard isDark={isDark} onToast={onToast} />
    </div>
  );
}

export function StaffPlaybookView({
  isDark,
  query,
  onOpenPlay,
  renderThumb,
  onToast,
  onCreateClick,
  onJoinClick,
  onMembersClick,
}: {
  isDark: boolean;
  query: string;
  onOpenPlay: (sp: StaffPlay) => void;
  renderThumb: (sp: StaffPlay) => React.ReactNode;
  onToast: (msg: string) => void;
  onCreateClick: () => void;
  onJoinClick: () => void;
  onMembersClick: () => void;
}) {
  const { staffs, activeStaff, setActiveStaffId, members, staffPlays, myPendingRequests, loading, currentUserId, isOwner, removeStaffPlay } = useStaff();
  const [catFilter, setCatFilter] = useState<string>("All");

  const text = isDark ? "#FFFFFF" : PALETTE.ink;
  const sec = isDark ? "rgba(255,255,255,0.62)" : PALETTE.ash;
  const cardBg = isDark ? "rgba(255,255,255,0.06)" : PALETTE.white;

  const categories = useMemo(() => {
    const names = Array.from(new Set(staffPlays.map(p => p.category_name).filter(Boolean)));
    return ["All", ...names];
  }, [staffPlays]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return staffPlays.filter(p => {
      if (catFilter !== "All" && p.category_name !== catFilter) return false;
      if (!q) return true;
      return (
        (p.title ?? "").toLowerCase().includes(q) ||
        p.category_name.toLowerCase().includes(q) ||
        p.saved_by_name.toLowerCase().includes(q)
      );
    });
  }, [staffPlays, catFilter, query]);

  if (loading && staffs.length === 0) {
    return (
      <div style={{ padding: "40px 16px", textAlign: "center", color: sec, fontSize: 14 }}>
        Loading staff playbook…
      </div>
    );
  }

  // Empty state: not in any staff yet
  if (!activeStaff) {
    return (
      <>
      {myPendingRequests.length > 0 && (
        <div
          data-testid="staff-my-pending-request"
          style={{
            marginTop: 8,
            marginBottom: 12,
            borderRadius: 18,
            padding: "16px 18px",
            background: isDark ? "rgba(26,115,56,0.20)" : PALETTE.fieldTint,
            border: `1px solid ${isDark ? "rgba(155,227,179,0.28)" : "rgba(26,115,56,0.22)"}`,
            fontFamily: PALETTE.sans,
          }}
        >
          <div style={{ fontSize: 14, fontWeight: 700, color: isDark ? "#9BE3B3" : PALETTE.field }}>
            Join request sent
          </div>
          <div style={{ marginTop: 4, fontSize: 13.5, lineHeight: 1.4, color: text }}>
            Waiting for the Head Coach{myPendingRequests[0].staff_name ? ` of ${myPendingRequests[0].staff_name}` : ""} to approve your request. Once approved, your staff playbook will appear here automatically.
          </div>
        </div>
      )}
      <div
        data-testid="staff-empty-state"
        style={{
          marginTop: 8,
          background: cardBg,
          borderRadius: 22,
          padding: "26px 20px",
          boxShadow: isDark ? "none" : PALETTE.cardShadow,
          textAlign: "center",
          fontFamily: PALETTE.sans,
        }}
      >
        <div
          style={{
            width: 54,
            height: 54,
            borderRadius: 16,
            background: isDark ? "rgba(26,115,56,0.24)" : PALETTE.fieldTint,
            color: isDark ? "#9BE3B3" : PALETTE.field,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            margin: "0 auto 14px",
          }}
        >
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M16 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 2c-2.67 0-6 1.34-6 4v2h12v-2c0-2.66-3.33-4-6-4Zm8 0c-.5 0-1.05.05-1.6.15 1.16.84 1.97 1.97 1.97 3.45V19H22v-2c0-2.66-3.33-4-6-4Z"
              fill="currentColor"
            />
          </svg>
        </div>
        <h2
          style={{
            margin: "0 0 8px",
            fontFamily: PALETTE.serif,
            fontSize: 24,
            fontWeight: 500,
            color: text,
            letterSpacing: "-0.02em",
          }}
        >
          One Playbook for the Whole Staff
        </h2>
        <p style={{ margin: "0 0 20px", fontSize: 14, color: sec, lineHeight: 1.5 }}>
          Create a shared staff playbook and text your coaches an invite link. Every coach keeps their own playbook too.
        </p>
        <button
          type="button"
          data-testid="staff-create-cta"
          onClick={() => {
            haptic("light");
            onCreateClick();
          }}
          style={{
            width: "100%",
            minHeight: 48,
            borderRadius: 14,
            border: "none",
            cursor: "pointer",
            background: isDark ? PALETTE.field : PALETTE.ink,
            color: "#FFFFFF",
            fontSize: 15,
            fontWeight: 700,
            fontFamily: PALETTE.sans,
          }}
        >
          Create Staff Playbook
        </button>
        <button
          type="button"
          data-testid="staff-join-cta"
          onClick={() => {
            haptic("light");
            onJoinClick();
          }}
          style={{
            width: "100%",
            minHeight: 46,
            marginTop: 10,
            borderRadius: 14,
            border: `1px solid ${isDark ? "rgba(255,255,255,0.16)" : "rgba(11,36,20,0.14)"}`,
            cursor: "pointer",
            background: "transparent",
            color: text,
            fontSize: 15,
            fontWeight: 600,
            fontFamily: PALETTE.sans,
          }}
        >
          Join with Invite Link
        </button>
      </div>
      </>
    );
  }

  return (
    <div data-testid="staff-playbook-view" style={{ fontFamily: PALETTE.sans }}>
      {/* Multi-staff switcher if coach is on more than one staff */}
      {staffs.length > 1 && (
        <div
          className="hide-scrollbar"
          style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 10 }}
        >
          {staffs.map(s => {
            const active = s.id === activeStaff.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  haptic("selection");
                  setActiveStaffId(s.id);
                  setCatFilter("All");
                }}
                style={{
                  minHeight: 34,
                  padding: "0 12px",
                  borderRadius: 999,
                  border: "none",
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                  background: active ? PALETTE.ink : (isDark ? "rgba(255,255,255,0.08)" : "rgba(11,36,20,0.07)"),
                  color: active ? "#FFFFFF" : sec,
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                {s.name}
              </button>
            );
          })}
        </div>
      )}

      {/* Staff Header Card (Apple Photos + GameChanger pattern) */}
      <div
        data-testid="staff-header-card"
        style={{
          background: cardBg,
          borderRadius: 20,
          padding: 16,
          boxShadow: isDark ? "none" : PALETTE.cardShadow,
          marginBottom: 14,
        }}
      >
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em", color: PALETTE.field }}>
              {isOwner ? "Head Coach · Shared Staff" : "Shared Staff Playbook"}
            </div>
            <div
              data-testid="staff-active-name"
              style={{
                fontFamily: PALETTE.serif,
                fontSize: 22,
                color: text,
                letterSpacing: "-0.02em",
                marginTop: 2,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {activeStaff.name}
            </div>
          </div>
          <button
            type="button"
            data-testid="staff-members-pill"
            onClick={() => {
              haptic("light");
              onMembersClick();
            }}
            style={{
              minHeight: 36,
              padding: "0 12px",
              borderRadius: 999,
              border: "none",
              cursor: "pointer",
              background: isDark ? "rgba(255,255,255,0.10)" : PALETTE.chalk,
              color: text,
              fontSize: 13,
              fontWeight: 700,
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            {members.length} {members.length === 1 ? "coach" : "coaches"}
          </button>
        </div>

        <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          <button
            type="button"
            data-testid="staff-invite-btn"
            onClick={async () => {
              haptic("light");
              const r = await shareInvite(activeStaff.name, activeStaff.invite_token);
              if (r === "copied") onToast("Invite link copied — paste it in your staff text");
              else if (r === "shared") onToast("Invite link shared");
            }}
            style={{
              flex: 1,
              minHeight: 42,
              borderRadius: 12,
              border: "none",
              cursor: "pointer",
              background: PALETTE.field,
              color: "#FFFFFF",
              fontSize: 14,
              fontWeight: 700,
              fontFamily: PALETTE.sans,
            }}
          >
            Invite Coaches
          </button>
          <button
            type="button"
            data-testid="staff-manage-btn"
            onClick={() => {
              haptic("light");
              onMembersClick();
            }}
            style={{
              minHeight: 42,
              padding: "0 14px",
              borderRadius: 12,
              border: `1px solid ${isDark ? "rgba(255,255,255,0.14)" : "rgba(11,36,20,0.12)"}`,
              cursor: "pointer",
              background: "transparent",
              color: text,
              fontSize: 14,
              fontWeight: 600,
              fontFamily: PALETTE.sans,
            }}
          >
            Members
          </button>
        </div>
      </div>

      {/* Category Filter Pills (Hudl pattern) */}
      {categories.length > 1 && (
        <div
          className="hide-scrollbar"
          style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 12 }}
        >
          {categories.map(cat => {
            const active = catFilter === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  haptic("selection");
                  setCatFilter(cat);
                }}
                style={{
                  minHeight: 34,
                  padding: "0 14px",
                  borderRadius: 999,
                  border: "none",
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                  background: active ? PALETTE.ink : (isDark ? "rgba(255,255,255,0.08)" : PALETTE.white),
                  color: active ? "#FFFFFF" : sec,
                  fontSize: 13,
                  fontWeight: 600,
                  boxShadow: active || isDark ? "none" : "0 1px 2px rgba(11,36,20,0.06)",
                }}
              >
                {cat}
              </button>
            );
          })}
        </div>
      )}

      {/* Plays Grid */}
      {filtered.length === 0 ? (
        <div
          data-testid="staff-no-plays"
          style={{
            background: cardBg,
            borderRadius: 18,
            padding: "24px 18px",
            textAlign: "center",
            boxShadow: isDark ? "none" : PALETTE.cardShadow,
          }}
        >
          <div style={{ fontSize: 16, fontWeight: 700, color: text, marginBottom: 6 }}>
            {staffPlays.length === 0 ? "No staff plays yet" : "No matching staff plays"}
          </div>
          <div style={{ fontSize: 13, color: sec, lineHeight: 1.45 }}>
            {staffPlays.length === 0
              ? 'Tap Save to Playbook on any clip in the feed and choose "Staff" or "Both" to drop it here for your coaches.'
              : "Try another category or clear your search."}
          </div>
        </div>
      ) : (
        <div
          data-testid="staff-plays-grid"
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 10,
          }}
        >
          {filtered.map(sp => {
            const canDelete = isOwner || sp.saved_by === currentUserId;
            const savedBy = formatStaffCoachName(sp.saved_by_name);
            return (
              <div
                key={sp.id}
                data-testid="staff-play-card"
                style={{
                  background: cardBg,
                  borderRadius: 16,
                  overflow: "hidden",
                  boxShadow: isDark ? "none" : PALETTE.cardShadow,
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    haptic("light");
                    onOpenPlay(sp);
                  }}
                  onKeyDown={e => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onOpenPlay(sp);
                    }
                  }}
                  style={{
                    position: "relative",
                    aspectRatio: "4 / 5",
                    background: "#0B2414",
                    cursor: "pointer",
                    overflow: "hidden",
                  }}
                >
                  {renderThumb(sp)}
                  <div
                    style={{
                      position: "absolute",
                      top: 8,
                      left: 8,
                      right: 8,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      pointerEvents: "none",
                    }}
                  >
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        color: "#FFFFFF",
                        background: "rgba(11,36,20,0.72)",
                        backdropFilter: "blur(6px)",
                        padding: "3px 8px",
                        borderRadius: 999,
                        maxWidth: "85%",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {sp.category_name}
                    </span>
                  </div>
                </div>
                <div style={{ padding: "10px 10px 11px", display: "flex", flexDirection: "column", gap: 4 }}>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 700,
                      color: text,
                      lineHeight: 1.3,
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                    }}
                  >
                    {sp.title || `${sp.category_name} · ${platformLabel(sp.source_platform)}`}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
                    <div
                      data-testid="staff-play-attribution"
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: PALETTE.field,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      Saved by {savedBy}
                    </div>
                    {canDelete && (
                      <button
                        type="button"
                        aria-label="Remove staff play"
                        onClick={async e => {
                          e.stopPropagation();
                          haptic("light");
                          const r = await removeStaffPlay(sp.id);
                          if (r.ok) onToast("Removed from Staff Playbook");
                        }}
                        style={{
                          border: "none",
                          background: "none",
                          padding: "2px 4px",
                          cursor: "pointer",
                          color: sec,
                          fontSize: 14,
                          lineHeight: 1,
                        }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Footer actions to create or join another staff */}
      <div style={{ display: "flex", justifyContent: "center", gap: 16, marginTop: 22 }}>
        <button
          type="button"
          data-testid="staff-create-another"
          onClick={() => {
            haptic("light");
            onCreateClick();
          }}
          style={{
            border: "none",
            background: "none",
            cursor: "pointer",
            fontSize: 13,
            fontWeight: 600,
            color: sec,
            fontFamily: PALETTE.sans,
          }}
        >
          + New Staff
        </button>
        <button
          type="button"
          data-testid="staff-join-another"
          onClick={() => {
            haptic("light");
            onJoinClick();
          }}
          style={{
            border: "none",
            background: "none",
            cursor: "pointer",
            fontSize: 13,
            fontWeight: 600,
            color: sec,
            fontFamily: PALETTE.sans,
          }}
        >
          Join with Link
        </button>
      </div>
    </div>
  );
}
