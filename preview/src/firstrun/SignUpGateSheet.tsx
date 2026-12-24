/**
 * TikTok-style Sign-Up Gate Sheet for PlaySave (reverse engineered from
 * o6ugx6gMT5w 2025/2026 iPhone recording — see /workspace/pla52/tiktok-teardown.md).
 *
 * Appears only when a logged-out coach tries an action that needs an account
 * (Save, Share, Like, or tapping Sign in on Playbook/Profile).
 * Fixes the old email sign-in bounce and contradictory Apple error message.
 */
import { useEffect, useRef, useState } from "react";
import { supabase } from "../lib/supabase";
import {
  NativeBridge,
  applyAppleSession,
  haptic,
  openExternal,
  typingHaptic,
  type AppleSessionDetail,
} from "../lib/nativeBridge";
import {
  coachDisplayName,
  getCoachName,
  pushCoachNameToAccount,
  setCoachName,
} from "../lib/coachName";
import { friendlyEmailAuthError } from "../lib/emailAuth";
import { track } from "../lib/analytics";

export type SignUpTrigger = "save" | "share" | "like" | "playbook" | "profile";

const C = {
  chalk: "#F3F8F1",
  ink: "#0B2414",
  sub: "#496352",
  dove: "#769080",
  orange: "#B84400",
  field: "#1A7338",
  white: "#FFFFFF",
  border: "rgba(11,36,20,0.18)",
  sans: "'Inter', system-ui, -apple-system, sans-serif",
};

const TRIGGER_SUBTITLE: Record<SignUpTrigger, string> = {
  save: "Create a free account to save plays to your playbook.",
  share: "Create a free account to share plays with your staff.",
  like: "Create a free account to like plays and tune your feed.",
  playbook: "Sign in to build and sync your playbook.",
  profile: "Sign in to manage your account and playbook.",
};

function friendlyGateError(msg: string): string | null {
  if (/AuthorizationError error 1001|cancel+ed/i.test(msg)) return null;
  if (/AuthorizationError error 1000|com.apple.AuthenticationServices|AuthorizationError/i.test(msg)) {
    return "Sign in with Apple isn't available on this device. Tap Use email below.";
  }
  if (/provider is not enabled|unsupported provider/i.test(msg)) {
    return "Sign in with Apple isn't available right now. Tap Use email below.";
  }
  if (!msg) return null;
  return friendlyEmailAuthError(msg);
}

export interface SignUpGateSheetProps {
  trigger: SignUpTrigger;
  termsUrl: string;
  privacyUrl: string;
  onClose: () => void;
  onAuthed: () => void;
}

export default function SignUpGateSheet({
  trigger,
  termsUrl,
  privacyUrl,
  onClose,
  onAuthed,
}: SignUpGateSheetProps) {
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [view, setView] = useState<"options" | "email" | "checkEmail">("options");
  const [name, setName] = useState(() => getCoachName());
  const [email, setEmail] = useState("");
  const [pass, setPass] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const pendingRef = useRef<{ email: string; pass: string } | null>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    track("signup_gate_viewed", { trigger });
  }, [trigger]);

  const finishAuth = (method: "apple" | "email") => {
    if (doneRef.current) return;
    doneRef.current = true;
    haptic("success");
    track("signup_gate_completed", { trigger, method });
    NativeBridge.metaEvent("CompletedRegistration", { method });
    void pushCoachNameToAccount();
    onAuthed();
  };

  // Native Sign in with Apple listener
  useEffect(() => {
    const onApple = async (e: Event) => {
      const detail = (e as CustomEvent).detail as AppleSessionDetail | undefined;
      setLoading(false);
      if (!detail) {
        setErr("Sign in with Apple didn't return a session. Tap Use email below.");
        return;
      }
      const res = await applyAppleSession(detail);
      if (!res.ok) {
        const msg = friendlyGateError(res.error);
        if (msg) setErr(msg);
      } else {
        finishAuth("apple");
      }
    };
    window.addEventListener("pb-apple-session", onApple as EventListener);
    return () => window.removeEventListener("pb-apple-session", onApple as EventListener);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Resend countdown timer
  useEffect(() => {
    if (view !== "checkEmail" || resendIn <= 0) return;
    const t = window.setTimeout(() => setResendIn((n) => Math.max(0, n - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [view, resendIn]);

  const startAppleSignIn = async () => {
    if (loading) return;
    haptic("medium");
    setErr(null);
    setInfo(null);
    if (NativeBridge.available) {
      setLoading(true);
      NativeBridge.signInWithApple();
      return;
    }
    setLoading(true);
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "apple",
      options: { redirectTo: window.location.origin },
    });
    setLoading(false);
    if (error) {
      const msg = friendlyGateError(error.message);
      if (msg) setErr(msg);
    }
  };

  const submitEmail = async () => {
    if (loading) return;
    const addr = email.trim();
    if (!/^\S+@\S+\.\S+$/.test(addr)) {
      setErr("Enter a valid email address.");
      return;
    }
    if (pass.length < 6) {
      setErr("Password needs at least 6 characters.");
      return;
    }
    haptic("medium");
    setLoading(true);
    setErr(null);
    setInfo(null);

    if (name.trim()) {
      setCoachName(name.trim());
    }

    // Try sign-in first so existing coaches never hit a dead end even in Sign up mode.
    const signIn = await supabase.auth.signInWithPassword({ email: addr, password: pass });
    if (!signIn.error && signIn.data.session) {
      setLoading(false);
      finishAuth("email");
      return;
    }
    if (signIn.error && /email not confirmed/i.test(signIn.error.message)) {
      setLoading(false);
      pendingRef.current = { email: addr, pass };
      setResendIn(0);
      setView("checkEmail");
      return;
    }
    if (mode === "login") {
      setLoading(false);
      setErr(friendlyEmailAuthError(signIn.error?.message ?? "Invalid login credentials"));
      return;
    }

    const storedName = getCoachName();
    const display = coachDisplayName(storedName);
    const signUp = await supabase.auth.signUp({
      email: addr,
      password: pass,
      options: {
        emailRedirectTo: "https://playbook-pink.vercel.app",
        ...(display ? { data: { coach_name: storedName, coach_first_name: display } } : {}),
      },
    });
    setLoading(false);
    if (signUp.error) {
      setErr(friendlyEmailAuthError(signUp.error.message));
      return;
    }
    if (!signUp.data.session && signUp.data.user && (signUp.data.user.identities?.length ?? 0) === 0) {
      setErr("That email already has an account. Check your password or tap Forgot password.");
      return;
    }
    if (signUp.data.session) {
      finishAuth("email");
    } else {
      track("sign_up_completed", { method: "email", confirmation_pending: true });
      pendingRef.current = { email: addr, pass };
      setResendIn(30);
      setView("checkEmail");
    }
  };

  const tryConfirmedSignIn = async () => {
    const p = pendingRef.current;
    if (!p || loading) return;
    haptic("light");
    setLoading(true);
    setErr(null);
    const r = await supabase.auth.signInWithPassword({ email: p.email, password: p.pass });
    setLoading(false);
    if (!r.error && r.data.session) {
      finishAuth("email");
      return;
    }
    setErr(
      r.error && /email not confirmed/i.test(r.error.message)
        ? "Not confirmed yet. Open the email we sent, tap the link, then tap here again."
        : friendlyEmailAuthError(r.error?.message ?? "")
    );
  };

  const resendConfirmation = async () => {
    const p = pendingRef.current;
    if (!p || resendIn > 0 || loading) return;
    haptic("light");
    setLoading(true);
    setErr(null);
    const { error } = await supabase.auth.resend({
      type: "signup",
      email: p.email,
      options: { emailRedirectTo: "https://playbook-pink.vercel.app" },
    });
    setLoading(false);
    if (error) setErr(friendlyEmailAuthError(error.message));
    else {
      setResendIn(30);
      setInfo(`Sent again to ${p.email}.`);
    }
  };

  const sendPasswordReset = async () => {
    const addr = email.trim();
    if (!/^\S+@\S+\.\S+$/.test(addr)) {
      setErr("Enter your email address first, then tap Forgot password.");
      return;
    }
    haptic("light");
    setLoading(true);
    setErr(null);
    const { error } = await supabase.auth.resetPasswordForEmail(addr, {
      redirectTo: "https://playbook-pink.vercel.app",
    });
    setLoading(false);
    if (error) setErr(friendlyEmailAuthError(error.message));
    else setInfo(`Password reset link sent to ${addr}.`);
  };

  const handleClose = () => {
    haptic("selection");
    track("signup_gate_dismissed", { trigger });
    onClose();
  };

  const inputStyle: React.CSSProperties = {
    width: "100%",
    height: 48,
    padding: "0 14px",
    borderRadius: 10,
    border: `1.5px solid ${C.border}`,
    background: C.white,
    color: C.ink,
    fontSize: 16,
    fontFamily: C.sans,
    boxSizing: "border-box",
    outline: "none",
  };

  return (
    <div
      data-testid="signup-gate"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sg-title"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 420,
        background: C.chalk,
        color: C.ink,
        fontFamily: C.sans,
        display: "flex",
        flexDirection: "column",
        overscrollBehavior: "none",
      }}
    >
      {/* Top bar: back (if in email subview) + close X */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "calc(10px + var(--pb-safe-top, env(safe-area-inset-top, 0px))) 16px 0",
          minHeight: 48,
        }}
      >
        {view !== "options" ? (
          <button
            type="button"
            data-testid="sg-back"
            aria-label="Back"
            onClick={() => {
              haptic("selection");
              setErr(null);
              setInfo(null);
              setView("options");
            }}
            style={{
              width: 44,
              height: 44,
              borderRadius: 22,
              border: "none",
              background: "none",
              color: C.ink,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
              <path d="M12.5 4.5L7 10L12.5 15.5" stroke={C.ink} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ) : (
          <div style={{ width: 44 }} />
        )}

        <button
          type="button"
          data-testid="sg-close"
          aria-label="Close"
          onClick={handleClose}
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            border: "none",
            background: "rgba(11,36,20,0.07)",
            color: C.ink,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
          }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5" stroke={C.ink} strokeWidth="1.9" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      {/* Main body — TikTok "Sign up for ..." vertical structure */}
      <div
        style={{
          flex: 1,
          overflowY: "auto",
          padding: "28px 24px 20px",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <h1
          id="sg-title"
          data-testid="sg-title"
          style={{
            margin: 0,
            fontSize: 26,
            fontWeight: 700,
            letterSpacing: "-0.02em",
            textAlign: "center",
            color: C.ink,
          }}
        >
          {view === "checkEmail"
            ? "Check your email"
            : mode === "signup"
            ? "Sign up for PlaySave"
            : "Log in to PlaySave"}
        </h1>

        <p
          style={{
            margin: "8px auto 0",
            maxWidth: 300,
            fontSize: 15,
            lineHeight: 1.4,
            color: C.sub,
            textAlign: "center",
          }}
        >
          {view === "checkEmail"
            ? `We sent a link to ${pendingRef.current?.email ?? email}. Open it, then tap below.`
            : TRIGGER_SUBTITLE[trigger]}
        </p>

        {view === "options" && (
          <div style={{ marginTop: 28, display: "flex", flexDirection: "column", gap: 14 }}>
            {/* Primary CTA — Continue with Apple */}
            <button
              type="button"
              data-testid="sg-apple"
              disabled={loading}
              onClick={startAppleSignIn}
              style={{
                width: "100%",
                height: 50,
                borderRadius: 10,
                border: "none",
                background: C.orange,
                color: C.white,
                fontSize: 16,
                fontWeight: 600,
                fontFamily: C.sans,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 10,
                cursor: "pointer",
                opacity: loading ? 0.7 : 1,
              }}
            >
              <svg width="16" height="19" viewBox="0 0 17 20" fill="#fff" aria-hidden="true">
                <path d="M14.04 10.57c-.02-2.15 1.75-3.18 1.83-3.23-1-1.46-2.55-1.66-3.1-1.68-1.32-.14-2.58.78-3.25.78-.67 0-1.7-.76-2.8-.74C5.1 5.72 3.6 6.67 2.77 8.12 1.08 11.06 2.33 15.41 4 17.6c.83 1.18 1.82 2.5 3.12 2.45 1.25-.05 1.72-.8 3.23-.8 1.5 0 1.93.8 3.24.78 1.35-.02 2.2-1.2 3.02-2.39a10.8 10.8 0 001.38-2.75c-.03-.01-2.67-1.02-2.69-4.05z" />
                <path d="M11.72 3.44c.68-.83 1.14-1.98 1.01-3.13-1 .04-2.2.67-2.9 1.49-.63.72-1.19 1.88-1.04 2.99 1.11.08 2.25-.56 2.93-1.35z" />
              </svg>
              <span>{loading ? "Opening Apple…" : "Continue with Apple"}</span>
            </button>

            {/* Centered "or" divider matching TikTok */}
            <div style={{ textAlign: "center", fontSize: 13, color: C.dove, margin: "2px 0" }}>
              or
            </div>

            {/* Outlined Use email button */}
            <button
              type="button"
              data-testid="sg-use-email"
              onClick={() => {
                haptic("selection");
                setErr(null);
                setInfo(null);
                setView("email");
              }}
              style={{
                width: "100%",
                height: 48,
                borderRadius: 10,
                border: `1.5px solid ${C.border}`,
                background: C.white,
                color: C.ink,
                fontSize: 16,
                fontWeight: 600,
                fontFamily: C.sans,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                position: "relative",
                cursor: "pointer",
              }}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 20 20"
                fill="none"
                aria-hidden="true"
                style={{ position: "absolute", left: 16 }}
              >
                <rect x="2.5" y="4.5" width="15" height="11" rx="2" stroke={C.ink} strokeWidth="1.6" />
                <path d="M3.5 5.8L10 10.6L16.5 5.8" stroke={C.ink} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>Use email</span>
            </button>

            {err && (
              <div
                role="alert"
                data-testid="sg-error"
                style={{
                  fontSize: 14,
                  lineHeight: 1.4,
                  color: "#B42318",
                  textAlign: "center",
                  padding: "8px 12px",
                  borderRadius: 10,
                  background: "rgba(180,35,24,0.08)",
                }}
              >
                {err}
              </div>
            )}
          </div>
        )}

        {view === "email" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitEmail();
            }}
            style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 12 }}
          >
            {mode === "signup" && (
              <input
                data-testid="sg-name"
                type="text"
                autoComplete="name"
                placeholder="Your name (optional, e.g. Will Massey)"
                value={name}
                maxLength={40}
                onChange={(e) => {
                  typingHaptic();
                  setName(e.target.value);
                }}
                style={inputStyle}
              />
            )}
            <input
              data-testid="sg-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              placeholder="Email address"
              value={email}
              onChange={(e) => {
                typingHaptic();
                setEmail(e.target.value);
              }}
              style={inputStyle}
            />
            <div style={{ position: "relative" }}>
              <input
                data-testid="sg-password"
                type={showPass ? "text" : "password"}
                autoComplete={mode === "signup" ? "new-password" : "current-password"}
                placeholder="Password (6+ characters)"
                value={pass}
                onChange={(e) => {
                  typingHaptic();
                  setPass(e.target.value);
                }}
                style={{ ...inputStyle, paddingRight: 64 }}
              />
              <button
                type="button"
                onClick={() => {
                  haptic("selection");
                  setShowPass((v) => !v);
                }}
                style={{
                  position: "absolute",
                  right: 6,
                  top: 2,
                  height: 44,
                  padding: "0 10px",
                  border: "none",
                  background: "none",
                  color: C.sub,
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {showPass ? "Hide" : "Show"}
              </button>
            </div>

            {err && (
              <div
                role="alert"
                data-testid="sg-error"
                style={{
                  fontSize: 14,
                  lineHeight: 1.4,
                  color: "#B42318",
                  padding: "8px 12px",
                  borderRadius: 10,
                  background: "rgba(180,35,24,0.08)",
                }}
              >
                {err}
              </div>
            )}
            {info && (
              <div
                role="status"
                style={{
                  fontSize: 14,
                  lineHeight: 1.4,
                  color: C.field,
                  padding: "8px 12px",
                  borderRadius: 10,
                  background: "rgba(26,115,56,0.09)",
                }}
              >
                {info}
              </div>
            )}

            <button
              type="submit"
              data-testid="sg-submit-email"
              disabled={loading}
              style={{
                width: "100%",
                height: 50,
                marginTop: 4,
                borderRadius: 10,
                border: "none",
                background: C.orange,
                color: C.white,
                fontSize: 16,
                fontWeight: 600,
                fontFamily: C.sans,
                cursor: "pointer",
                opacity: loading ? 0.7 : 1,
              }}
            >
              {loading ? "Signing in…" : mode === "signup" ? "Continue" : "Log in"}
            </button>

            <button
              type="button"
              onClick={() => void sendPasswordReset()}
              style={{
                minHeight: 44,
                background: "none",
                border: "none",
                color: C.sub,
                fontSize: 14,
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              Forgot password?
            </button>
          </form>
        )}

        {view === "checkEmail" && (
          <div style={{ marginTop: 28, display: "flex", flexDirection: "column", gap: 12 }}>
            {err && (
              <div role="alert" style={{ fontSize: 14, color: "#B42318", textAlign: "center" }}>
                {err}
              </div>
            )}
            {info && (
              <div role="status" style={{ fontSize: 14, color: C.field, textAlign: "center" }}>
                {info}
              </div>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={() => void tryConfirmedSignIn()}
              style={{
                width: "100%",
                height: 50,
                borderRadius: 10,
                border: "none",
                background: C.orange,
                color: C.white,
                fontSize: 16,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {loading ? "Checking…" : "I've confirmed my email"}
            </button>
            <button
              type="button"
              disabled={resendIn > 0 || loading}
              onClick={() => void resendConfirmation()}
              style={{
                minHeight: 44,
                background: "none",
                border: "none",
                color: C.sub,
                fontSize: 14,
                fontWeight: 500,
                cursor: resendIn > 0 ? "default" : "pointer",
              }}
            >
              {resendIn > 0 ? `Resend email in ${resendIn}s` : "Resend confirmation email"}
            </button>
          </div>
        )}
      </div>

      {/* Footer — legal + Already have an account? Log in (matches TikTok) */}
      <div
        style={{
          flexShrink: 0,
          padding: "12px 24px calc(16px + var(--pb-safe-bottom, env(safe-area-inset-bottom, 0px)))",
          borderTop: "1px solid rgba(11,36,20,0.08)",
          textAlign: "center",
        }}
      >
        <div style={{ fontSize: 12, lineHeight: 1.5, color: C.dove, marginBottom: 12 }}>
          By continuing, you agree to PlaySave&apos;s{" "}
          <button
            type="button"
            onClick={() => openExternal(termsUrl)}
            style={{ background: "none", border: "none", padding: 0, color: C.ink, fontWeight: 600, fontSize: 12, cursor: "pointer" }}
          >
            Terms of Service
          </button>{" "}
          and{" "}
          <button
            type="button"
            onClick={() => openExternal(privacyUrl)}
            style={{ background: "none", border: "none", padding: 0, color: C.ink, fontWeight: 600, fontSize: 12, cursor: "pointer" }}
          >
            Privacy Policy
          </button>
          .
        </div>

        <button
          type="button"
          data-testid="sg-toggle-mode"
          onClick={() => {
            haptic("selection");
            setErr(null);
            setInfo(null);
            setMode((m) => (m === "signup" ? "login" : "signup"));
          }}
          style={{
            minHeight: 44,
            background: "none",
            border: "none",
            fontSize: 15,
            color: C.sub,
            fontFamily: C.sans,
            cursor: "pointer",
          }}
        >
          {mode === "signup" ? (
            <>
              Already have an account? <strong style={{ color: C.orange }}>Log in</strong>
            </>
          ) : (
            <>
              Don&apos;t have an account? <strong style={{ color: C.orange }}>Sign up</strong>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
