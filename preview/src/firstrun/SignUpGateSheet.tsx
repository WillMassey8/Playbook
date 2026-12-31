/**
 * Sign-up sheet shown when a logged-out coach taps Save, Share, Like, or
 * "Sign up or log in" on Profile. The pending action resumes after sign-in.
 *
 * Design reverse-engineered from Opal's "Sign Up" bottom sheet (Botsi flow
 * recording, recorded Jun 2026). Measurements in /workspace/pla52/signin-teardown.md:
 *  - sheet from ~33% of the screen height, corner radius ~40pt, 35pt round close
 *    button 24pt below the sheet top, 20pt from the left
 *  - hero art centred in the dimmed area above the sheet
 *  - centred bold title (~28pt) + 17pt subtitle
 *  - full-width pill buttons, 49pt tall, 20pt side margins, 16pt apart
 *  - primary "Continue with Apple" pill (high contrast), "or", secondary pills
 *  - "Already have an account?" text link
 *  - email step: same title/subtitle, pill inputs 54pt, pill Continue, back chevron
 * PlaySave colours: chalk sheet #F3F8F1, forest ink #0B2414, burnt orange #B84400.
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
  isAndroidShell,
} from "../lib/nativeBridge";
import {
  coachDisplayName,
  getCoachName,
  pushCoachNameToAccount,
  setCoachName,
} from "../lib/coachName";
import { friendlyEmailAuthError } from "../lib/emailAuth";
import { tagExperiment, track } from "../lib/analytics";
import { exposeSignupGate, trackSignupGateFunnel } from "../lib/signupGateExperiment";

export type SignUpTrigger = "save" | "share" | "like" | "playbook" | "profile";

const C = {
  chalk: "#F3F8F1",
  ink: "#0B2414",
  sub: "#55705E",
  dove: "#769080",
  orange: "#B84400",
  field: "#1A7338",
  white: "#FFFFFF",
  pill: "rgba(11,36,20,0.06)",
  pillBorder: "rgba(11,36,20,0.10)",
  sans: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif",
};

const META_PENDING_KEY = "playbook.metaRegPending.v1";

const COPY: Record<SignUpTrigger, { title: string; sub: string }> = {
  save: { title: "Keep this play", sub: "One tap to sign in free — this play saves straight to your playbook." },
  share: { title: "Share this play", sub: "Sign up free to share plays with your staff." },
  like: { title: "Like this play", sub: "Sign up free to like plays and tune your feed." },
  playbook: { title: "Your playbook", sub: "Sign up free to build and sync your playbook." },
  profile: { title: "Your account", sub: "Sign up free to sync your playbook." },
};

function friendlyGateError(msg: string): string | null {
  if (/AuthorizationError error 1001|cancel+ed/i.test(msg)) return null;
  if (/AuthorizationError error 1000|com\.apple\.AuthenticationServices|AuthorizationError/i.test(msg)) {
    return "Sign in with Apple isn't available on this device. Tap Use email below.";
  }
  if (/provider is not enabled|unsupported provider/i.test(msg)) {
    return "Sign in with Apple isn't available right now. Tap Use email below.";
  }
  if (!msg) return null;
  return friendlyEmailAuthError(msg);
}

/** True when the signed-in account was created in the last minute (a real new sign-up). */
async function isNewAccount(): Promise<boolean> {
  try {
    const { data } = await supabase.auth.getUser();
    const created = data.user?.created_at ? Date.parse(data.user.created_at) : NaN;
    return Number.isFinite(created) && Date.now() - created < 60_000;
  } catch {
    return false;
  }
}

function metaPending(v?: boolean): boolean {
  try {
    if (v === true) localStorage.setItem(META_PENDING_KEY, "1");
    else if (v === false) localStorage.removeItem(META_PENDING_KEY);
    return localStorage.getItem(META_PENDING_KEY) === "1";
  } catch {
    return false;
  }
}

export interface SignUpGateSheetProps {
  trigger: SignUpTrigger;
  /** PLA-70 arms B/C: the play is already saved on this device; the coach signs up to keep it. */
  playSaved?: boolean;
  /** Still of the play on screen (video frame or thumbnail), shown as the hero. */
  hero?: string | null;
  termsUrl: string;
  privacyUrl: string;
  onClose: () => void;
  onAuthed: () => void;
}

const AppleLogo = ({ fill }: { fill: string }) => (
  <svg width="17" height="20" viewBox="0 0 17 20" fill={fill} aria-hidden="true">
    <path d="M14.04 10.57c-.02-2.15 1.75-3.18 1.83-3.23-1-1.46-2.55-1.66-3.1-1.68-1.32-.14-2.58.78-3.25.78-.67 0-1.7-.76-2.8-.74C5.1 5.72 3.6 6.67 2.77 8.12 1.08 11.06 2.33 15.41 4 17.6c.83 1.18 1.82 2.5 3.12 2.45 1.25-.05 1.72-.8 3.23-.8 1.5 0 1.93.8 3.24.78 1.35-.02 2.2-1.2 3.02-2.39a10.8 10.8 0 001.38-2.75c-.03-.01-2.67-1.02-2.69-4.05z" />
    <path d="M11.72 3.44c.68-.83 1.14-1.98 1.01-3.13-1 .04-2.2.67-2.9 1.49-.63.72-1.19 1.88-1.04 2.99 1.11.08 2.25-.56 2.93-1.35z" />
  </svg>
);

/** PLA-58: a double tap on Save opens this sheet under the finger; the second tap
 *  landed on "Continue with Apple" while the sheet slid up and left the app.
 *  Ignore taps that arrive in the first moments after the sheet opens. */
const SG_GHOST_TAP_MS = 450;
function useGhostTapGuard() {
  const openedAt = useRef(performance.now());
  return (e: React.MouseEvent) => {
    if (performance.now() - openedAt.current < SG_GHOST_TAP_MS) { e.preventDefault(); e.stopPropagation(); }
  };
}

export default function SignUpGateSheet({
  trigger,
  playSaved = false,
  hero = null,
  termsUrl,
  privacyUrl,
  onClose,
  onAuthed,
}: SignUpGateSheetProps) {
  const swallowGhostTap = useGhostTapGuard();
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const androidShell = isAndroidShell();
  const [view, setView] = useState<"options" | "email" | "checkEmail">(androidShell ? "email" : "options");
  const [name, setName] = useState(() => getCoachName());
  const [email, setEmail] = useState("");
  const [pass, setPass] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [heroOk, setHeroOk] = useState(!!hero);
  const pendingRef = useRef<{ email: string; pass: string } | null>(null);
  const [pendingEmail, setPendingEmail] = useState("");
  const doneRef = useRef(false);

  const trackedGate = useRef<SignUpTrigger | null>(null);
  useEffect(() => {
    if (trackedGate.current !== trigger) {
      trackedGate.current = trigger;
      exposeSignupGate(trigger);
      trackSignupGateFunnel("gate_shown", { trigger, play_saved: playSaved });
    }
    track("signup_gate_viewed", { trigger });
    if (trigger === "save") {
      tagExperiment("experiment_exp03_signin_copy", "continuity_v1");
    }
  }, [trigger]);

  /**
   * Meta CompletedRegistration: only for a real new account.
   *  - newUser: this call created the account (email sign-up), or the account is < 60 s old.
   *  - confirmed later: an email sign-up that waited for the confirmation link.
   */
  const finishAuth = async (method: "apple" | "email", newUser: boolean, confirmedLater = false) => {
    if (doneRef.current) return;
    doneRef.current = true;
    haptic("success");
    const isNew = newUser || confirmedLater || (await isNewAccount());
    track("signup_gate_completed", { trigger, method, new_account: isNew });
    track("signin_completed", { method, trigger });
    trackSignupGateFunnel("signup_completed", { trigger, method, new_account: isNew });
    if (isNew) NativeBridge.metaEvent("CompletedRegistration", { method });
    if (confirmedLater || isNew) metaPending(false);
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
        void finishAuth("apple", false);
      }
    };
    window.addEventListener("pb-apple-session", onApple as EventListener);
    return () => window.removeEventListener("pb-apple-session", onApple as EventListener);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

    if (mode === "signup" && name.trim()) setCoachName(name.trim());

    // Try sign-in first so returning coaches never hit a dead end in Sign up mode.
    const signIn = await supabase.auth.signInWithPassword({ email: addr, password: pass });
    if (!signIn.error && signIn.data.session) {
      setLoading(false);
      void finishAuth("email", false);
      return;
    }
    if (signIn.error && /email not confirmed/i.test(signIn.error.message)) {
      setLoading(false);
      pendingRef.current = { email: addr, pass }; setPendingEmail(addr);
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
      void finishAuth("email", true);
    } else {
      track("sign_up_completed", { method: "email", confirmation_pending: true });
      metaPending(true);
      pendingRef.current = { email: addr, pass }; setPendingEmail(addr);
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
      void finishAuth("email", false, metaPending());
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
      setInfo("Sent again to " + p.email + ".");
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
    else setInfo("Password reset link sent to " + addr + ".");
  };

  const handleClose = () => {
    if (leaving) return;
    haptic("selection");
    exposeSignupGate(trigger);
    trackSignupGateFunnel("gate_dismissed", { trigger, play_saved: playSaved });
    track("signup_gate_dismissed", { trigger });
    track("signin_sheet_closed", { trigger });
    setLeaving(true);
    window.setTimeout(onClose, 240);
  };

  const goBack = () => {
    haptic("selection");
    setErr(null);
    setInfo(null);
    setView("options");
  };

  const copy = playSaved
    ? { ...COPY[trigger], sub: "Create your account to keep this play and every play you save." }
    : COPY[trigger];
  const title =
    view === "checkEmail" ? "Check your email" : mode === "login" ? "Log in" : view === "email" ? "Sign up with email" : copy.title;
  const subtitle =
    view === "checkEmail"
      ? "We sent a link to " + (pendingEmail || email) + ". Open it, then tap below."
      : mode === "login"
      ? "Welcome back, Coach."
      : copy.sub;

  const pillBtn: React.CSSProperties = {
    width: "100%",
    height: 50,
    borderRadius: 999,
    border: "none",
    fontSize: 17,
    fontWeight: 600,
    fontFamily: C.sans,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    cursor: "pointer",
    WebkitTapHighlightColor: "transparent",
  };
  const inputStyle: React.CSSProperties = {
    width: "100%",
    height: 54,
    padding: "0 22px",
    borderRadius: 999,
    border: "1px solid " + C.pillBorder,
    background: C.pill,
    color: C.ink,
    fontSize: 17,
    fontFamily: C.sans,
    boxSizing: "border-box",
    outline: "none",
  };
  const roundIcon: React.CSSProperties = {
    width: 36,
    height: 36,
    borderRadius: 18,
    border: "none",
    background: "rgba(11,36,20,0.07)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    padding: 0,
  };

  const alert = err ? (
    <div role="alert" data-testid="sg-error" style={{ fontSize: 15, lineHeight: 1.4, color: "#B42318", textAlign: "center", padding: "10px 14px", borderRadius: 14, background: "rgba(180,35,24,0.08)" }}>
      {err}
    </div>
  ) : null;
  const note = info ? (
    <div role="status" style={{ fontSize: 15, lineHeight: 1.4, color: C.field, textAlign: "center", padding: "10px 14px", borderRadius: 14, background: "rgba(26,115,56,0.09)" }}>
      {info}
    </div>
  ) : null;

  return (
    <div
      data-testid="signup-gate"
      onClickCapture={swallowGhostTap}
      role="dialog"
      aria-modal="true"
      aria-labelledby="sg-title"
      style={{ position: "fixed", inset: 0, zIndex: 420, fontFamily: C.sans, color: C.ink, overflow: "hidden" }}
    >
      <style>{
        "@keyframes sgScrimIn{from{opacity:0}to{opacity:1}}" +
        "@keyframes sgSheetUp{from{transform:translate3d(0,100%,0)}to{transform:translate3d(0,0,0)}}" +
        "@keyframes sgSheetDown{from{transform:translate3d(0,0,0)}to{transform:translate3d(0,100%,0)}}" +
        "@keyframes sgHeroIn{from{opacity:0;transform:translate3d(0,14px,0) scale(.96)}to{opacity:1;transform:none}}" +
        ".sg-press:active{transform:scale(.98);opacity:.9}"
      }</style>

      {/* Dimmed feed behind */}
      <div
        aria-hidden="true"
        onClick={handleClose}
        style={{
          position: "absolute", inset: 0, background: "rgba(4,14,8,0.62)",
          animation: leaving ? "sgScrimIn .24s ease reverse forwards" : "sgScrimIn .28s ease both",
        }}
      />

      {/* Hero: the play being saved, as a tilted clip card (Opal puts its gem here) */}
      <div
        data-testid="sg-hero"
        aria-hidden="true"
        style={{
          position: "absolute", left: 0, right: 0, top: "calc(var(--pb-safe-top, env(safe-area-inset-top, 0px)) + 18px)",
          height: "calc(33% - 40px)", minHeight: 120,
          display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none",
          animation: "sgHeroIn .42s cubic-bezier(.32,.72,0,1) .08s both",
        }}
      >
        <div style={{ position: "relative", height: "100%", aspectRatio: "9 / 16", maxHeight: 210 }}>
          <div style={{
            position: "absolute", inset: 0, borderRadius: 22, overflow: "hidden",
            background: C.ink, border: "3px solid " + C.chalk,
            boxShadow: "0 18px 40px rgba(0,0,0,0.45)", transform: "rotate(-4deg)",
          }}>
            {hero && heroOk ? (
              <img src={hero} alt="" onError={() => setHeroOk(false)} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
            ) : (
              <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center",
                background: "linear-gradient(160deg, #1A7338 0%, #0B2414 100%)" }}>
                <span style={{ fontFamily: "'Playfair Display', Georgia, serif", color: C.chalk, fontSize: 22, fontWeight: 600 }}>PlaySave</span>
              </div>
            )}
            <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
              <div style={{ width: 34, height: 34, borderRadius: 17, background: "rgba(11,36,20,0.55)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                <svg width="12" height="14" viewBox="0 0 12 14" aria-hidden="true"><path d="M1.5 1.2v11.6L11 7z" fill="#fff" /></svg>
              </div>
            </div>
          </div>
          {/* Save badge */}
          <div style={{
            position: "absolute", right: -14, bottom: -8, width: 40, height: 40, borderRadius: 20,
            background: C.orange, border: "3px solid " + C.chalk, display: "flex", alignItems: "center", justifyContent: "center",
            boxShadow: "0 6px 16px rgba(0,0,0,0.35)",
          }}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 1.5v9M4.5 7l3.5 3.5L11.5 7" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M2.5 13.5h11" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </div>
        </div>
      </div>

      {/* Bottom sheet */}
      <div
        data-testid="sg-sheet"
        style={{
          position: "absolute", left: 0, right: 0, bottom: 0,
          maxHeight: "86%", display: "flex", flexDirection: "column",
          background: C.chalk, borderRadius: "40px 40px 0 0",
          boxShadow: "0 -10px 40px rgba(0,0,0,0.25)",
          animation: leaving ? "sgSheetDown .24s cubic-bezier(.32,.72,0,1) forwards" : "sgSheetUp .38s cubic-bezier(.32,.72,0,1) both",
        }}
      >
        {/* Close / back */}
        <div style={{ position: "relative", height: 76, flexShrink: 0 }}>
          {view !== "options" ? (
            <button type="button" data-testid="sg-back" aria-label="Back" onClick={goBack} style={{ ...roundIcon, position: "absolute", left: 20, top: 24 }}>
              <svg width="18" height="18" viewBox="0 0 20 20" fill="none"><path d="M12.5 4.5L7 10L12.5 15.5" stroke={C.ink} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
          ) : (
            <button type="button" data-testid="sg-close" aria-label="Close" onClick={handleClose} style={{ ...roundIcon, position: "absolute", left: 20, top: 24 }}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5" stroke={C.ink} strokeWidth="2" strokeLinecap="round" /></svg>
            </button>
          )}
        </div>

        <div style={{ flex: 1, overflowY: "auto", overscrollBehavior: "contain", padding: "14px 20px 0" }}>
          <h1 id="sg-title" data-testid="sg-title" style={{ margin: 0, fontSize: 28, lineHeight: 1.15, fontWeight: 700, letterSpacing: "-0.02em", textAlign: "center", color: C.ink }}>
            {title}
          </h1>
          <p style={{ margin: "10px auto 0", maxWidth: 310, fontSize: 17, lineHeight: 1.35, color: C.sub, textAlign: "center" }}>
            {subtitle}
          </p>

          {view === "options" && (
            <div style={{ marginTop: 32, display: "flex", flexDirection: "column", gap: 16 }}>
              <button type="button" data-testid="sg-apple" className="sg-press" disabled={loading} onClick={startAppleSignIn}
                style={{ ...pillBtn, background: C.ink, color: C.chalk, opacity: loading ? 0.75 : 1 }}>
                <AppleLogo fill={C.chalk} />
                <span>{loading ? "Opening Apple…" : "Continue with Apple"}</span>
              </button>

              <div style={{ textAlign: "center", fontSize: 17, color: C.sub, margin: "-2px 0" }}>or</div>

              <button type="button" data-testid="sg-use-email" className="sg-press"
                onClick={() => { haptic("selection"); setErr(null); setInfo(null); setView("email"); }}
                style={{ ...pillBtn, background: C.pill, color: C.ink, border: "1px solid " + C.pillBorder }}>
                <svg width="19" height="19" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <rect x="2.5" y="4.5" width="15" height="11" rx="2.2" stroke={C.ink} strokeWidth="1.6" />
                  <path d="M3.5 5.8L10 10.6L16.5 5.8" stroke={C.ink} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>{mode === "login" ? "Log in with email" : "Sign up with email"}</span>
              </button>
              {alert}
            </div>
          )}

          {view === "email" && (
            <form onSubmit={(e) => { e.preventDefault(); void submitEmail(); }} style={{ marginTop: 28, display: "flex", flexDirection: "column", gap: 14 }}>
              {mode === "signup" && (
                <input data-testid="sg-name" type="text" autoComplete="name" placeholder="Your name (optional)" value={name} maxLength={40}
                  onChange={(e) => { typingHaptic(); setName(e.target.value); }} style={inputStyle} />
              )}
              <input data-testid="sg-email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" placeholder="Your email" value={email}
                onChange={(e) => { typingHaptic(); setEmail(e.target.value); }} style={inputStyle} />
              <div style={{ position: "relative" }}>
                <input data-testid="sg-password" type={showPass ? "text" : "password"} autoComplete={mode === "signup" ? "new-password" : "current-password"}
                  placeholder="Your password" value={pass} onChange={(e) => { typingHaptic(); setPass(e.target.value); }} style={{ ...inputStyle, paddingRight: 78 }} />
                <button type="button" onClick={() => { haptic("selection"); setShowPass((v) => !v); }}
                  style={{ position: "absolute", right: 10, top: 5, height: 44, padding: "0 12px", border: "none", background: "none", color: C.sub, fontSize: 15, fontWeight: 600, cursor: "pointer" }}>
                  {showPass ? "Hide" : "Show"}
                </button>
              </div>
              {alert}
              {note}
              <button type="submit" data-testid="sg-submit-email" className="sg-press" disabled={loading}
                style={{ ...pillBtn, background: C.orange, color: C.white, opacity: loading ? 0.75 : 1 }}>
                {loading ? "Please wait…" : "Continue"}
              </button>
              {!androidShell && (
                <>
                  <div style={{ textAlign: "center", fontSize: 17, color: C.sub, margin: "-2px 0" }}>or</div>
                  <button type="button" data-testid="sg-apple-email" className="sg-press" disabled={loading} onClick={startAppleSignIn}
                    style={{ ...pillBtn, background: C.pill, color: C.ink, border: "1px solid " + C.pillBorder }}>
                    <AppleLogo fill={C.ink} />
                    <span>Continue with Apple</span>
                  </button>
                </>
              )}
              <button type="button" onClick={() => void sendPasswordReset()}
                style={{ minHeight: 44, background: "none", border: "none", color: C.sub, fontSize: 15, fontWeight: 500, cursor: "pointer" }}>
                Forgot password?
              </button>
            </form>
          )}

          {view === "checkEmail" && (
            <div style={{ marginTop: 28, display: "flex", flexDirection: "column", gap: 14 }}>
              {alert}
              {note}
              <button type="button" className="sg-press" disabled={loading} onClick={() => void tryConfirmedSignIn()}
                style={{ ...pillBtn, background: C.orange, color: C.white }}>
                {loading ? "Checking…" : "I've confirmed my email"}
              </button>
              <button type="button" disabled={resendIn > 0 || loading} onClick={() => void resendConfirmation()}
                style={{ minHeight: 44, background: "none", border: "none", color: C.sub, fontSize: 15, fontWeight: 500, cursor: resendIn > 0 ? "default" : "pointer" }}>
                {resendIn > 0 ? "Resend email in " + resendIn + "s" : "Resend confirmation email"}
              </button>
            </div>
          )}
        </div>

        {/* Footer */}
        <div style={{ flexShrink: 0, padding: "10px 20px calc(18px + var(--pb-safe-bottom, env(safe-area-inset-bottom, 0px)))", textAlign: "center" }}>
          <button type="button" data-testid="sg-toggle-mode"
            onClick={() => { haptic("selection"); setErr(null); setInfo(null); setMode((m) => (m === "signup" ? "login" : "signup")); }}
            style={{ minHeight: 44, background: "none", border: "none", fontSize: 17, fontWeight: 600, color: C.ink, fontFamily: C.sans, cursor: "pointer" }}>
            {mode === "signup" ? "Already have an account?" : "New here? Sign up"}
          </button>
          <div style={{ fontSize: 12, lineHeight: 1.5, color: C.dove, marginTop: 4 }}>
            By continuing, you agree to PlaySave&apos;s{" "}
            <button type="button" onClick={() => openExternal(termsUrl)} style={{ background: "none", border: "none", padding: 0, color: C.sub, fontWeight: 600, fontSize: 12, cursor: "pointer", textDecoration: "underline" }}>Terms of Service</button>
            {" "}and{" "}
            <button type="button" onClick={() => openExternal(privacyUrl)} style={{ background: "none", border: "none", padding: 0, color: C.sub, fontWeight: 600, fontSize: 12, cursor: "pointer", textDecoration: "underline" }}>Privacy Policy</button>
            .
          </div>
        </div>
      </div>
    </div>
  );
}
