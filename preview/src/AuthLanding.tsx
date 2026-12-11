import { useEffect, useState } from "react";
import { supabase } from "./lib/supabase";
import { NativeBridge, haptic } from "./lib/nativeBridge";
import { clearCachedSession, withExplicitSignOut } from "./lib/session";
import { friendlyEmailAuthError, type AuthLink } from "./lib/emailAuth";

const C = { ink: "#0B2414", chalk: "#F3F8F1", field: "#1A7338", rust: "#B84400", graphite: "#55705E", dove: "#8FA898",
  serif: "'Playfair Display', 'Georgia', serif", sans: "'Inter', system-ui, -apple-system, sans-serif" };

/** A reset/confirm link opened in Safari must not leave a signed-in web session behind. */
async function dropWebSession() {
  try { await withExplicitSignOut(() => supabase.auth.signOut({ scope: "local" })); } catch { /* already out */ }
  clearCachedSession({ forgetDevice: true });
}

type Phase = "working" | "form" | "saving" | "done" | "confirmed" | "expired";

/**
 * Where the emails from PlaySave land. Opens in Safari (links in Mail don't open
 * the app), so every ending tells the coach to go back to the PlaySave app.
 *  - password reset: sign the link's session in, let them pick a new password
 *  - confirm email: the link already confirmed it, say so
 *  - expired / used link: say so plainly and how to get a new one
 */
export function AuthLanding({ link, onDone }: { link: AuthLink; onDone: () => void }) {
  const [phase, setPhase] = useState<Phase>(link.kind === "error" ? "expired" : "working");
  const [pw, setPw] = useState("");
  const [show, setShow] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const inApp = NativeBridge.available;

  useEffect(() => {
    if (link.kind === "error") return;
    let alive = true;
    (async () => {
      try {
        if (link.tokenHash) {
          // Prefetch-safe template: the token is only spent when this page loads in a real browser.
          const type = link.kind === "signup" ? "signup" : link.kind === "recovery" ? "recovery" : link.kind === "email_change" ? "email_change" : "magiclink";
          const { error } = await supabase.auth.verifyOtp({ token_hash: link.tokenHash, type });
          if (error) throw error;
        } else if (link.kind === "recovery" && link.accessToken && link.refreshToken) {
          const { error } = await supabase.auth.setSession({ access_token: link.accessToken, refresh_token: link.refreshToken });
          if (error) throw error;
        }
        if (!alive) return;
        if (link.kind === "recovery") { setPhase("form"); return; }
        // Confirmed. Don't keep a web session around from a confirm link; the coach signs in in the app.
        if (!inApp && link.tokenHash) await dropWebSession();
        haptic("success");
        setPhase("confirmed");
      } catch {
        if (alive) setPhase("expired");
      }
    })();
    return () => { alive = false; };
  }, [link, inApp]);

  async function save() {
    if (phase === "saving") return;
    if (pw.length < 6) { setMsg("Password needs at least 6 characters."); return; }
    setPhase("saving"); setMsg(null);
    const { error } = await supabase.auth.updateUser({ password: pw });
    if (error) {
      const text = friendlyEmailAuthError(error.message);
      if (/expired or was already used/.test(text)) { setPhase("expired"); return; }
      setMsg(text); setPhase("form"); return;
    }
    haptic("success");
    if (!inApp) await dropWebSession();
    setPhase("done");
  }

  const wrap: React.CSSProperties = { height: "100%", display: "flex", flexDirection: "column", justifyContent: "center",
    padding: "0 28px 40px", background: C.chalk, fontFamily: C.sans, color: C.ink, boxSizing: "border-box" };
  const title: React.CSSProperties = { fontSize: 28, fontFamily: C.serif, fontWeight: 400, letterSpacing: "-0.025em", margin: "0 0 10px" };
  const sub: React.CSSProperties = { fontSize: 16, lineHeight: 1.45, color: C.graphite, margin: "0 0 28px", letterSpacing: "-0.009em" };
  const btn: React.CSSProperties = { width: "100%", background: C.ink, color: "#fff", border: "none", borderRadius: 999, padding: "16px 0",
    fontSize: 16, fontWeight: 500, minHeight: 52, cursor: "pointer", fontFamily: C.sans };
  const check = (
    <div style={{ width: 64, height: 64, borderRadius: 32, background: C.field, display: "flex", alignItems: "center", justifyContent: "center", marginBottom: 22 }}>
      <svg width="30" height="30" viewBox="0 0 24 24" fill="none"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </div>
  );
  const goBack = inApp
    ? <button type="button" style={btn} onClick={onDone}>Continue</button>
    : <button type="button" onClick={() => window.location.replace(window.location.pathname)}
        style={{ background: "none", border: "none", color: C.graphite, fontSize: 14, textDecoration: "underline", textUnderlineOffset: 3, minHeight: 44, width: "100%", cursor: "pointer", fontFamily: C.sans }}>
        Continue on the web instead
      </button>;

  if (phase === "working") {
    return <div data-testid="auth-landing" style={{ ...wrap, alignItems: "center", textAlign: "center" }}><div style={{ color: C.graphite, fontSize: 16 }}>One moment…</div></div>;
  }

  if (phase === "confirmed") {
    return (
      <div data-testid="auth-landing" data-state="confirmed" style={wrap}>
        {check}
        <h1 style={title}>Email confirmed</h1>
        <p style={sub}>{inApp ? "You're all set, Coach." : "You're all set, Coach. Go back to the PlaySave app and sign in with your email and password."}</p>
        {goBack}
      </div>
    );
  }

  if (phase === "done") {
    return (
      <div data-testid="auth-landing" data-state="done" style={wrap}>
        {check}
        <h1 style={title}>Password updated</h1>
        <p style={sub}>{inApp ? "Sign in with your new password." : "Go back to the PlaySave app and sign in with your new password."}</p>
        {goBack}
      </div>
    );
  }

  if (phase === "expired") {
    return (
      <div data-testid="auth-landing" data-state="expired" style={wrap}>
        <h1 style={title}>That link has expired</h1>
        <p style={sub}>
          Each link works once and runs out after a while. Open the PlaySave app, tap Sign In, then tap Forgot password to get a new one.
          Still stuck? Email admin@noshotapp.io.
        </p>
        {goBack}
      </div>
    );
  }

  // form / saving
  return (
    <div data-testid="password-reset" data-state="form" style={wrap}>
      <h1 style={title}>Set a new password</h1>
      <p style={sub}>Choose a password you'll remember, Coach. At least 6 characters.</p>
      <div style={{ position: "relative", marginBottom: 12 }}>
        <input aria-label="New password" type={show ? "text" : "password"} value={pw} autoComplete="new-password"
          autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go"
          onChange={e => setPw(e.target.value)} onKeyDown={e => { if (e.key === "Enter") void save(); }}
          placeholder="New password"
          style={{ width: "100%", boxSizing: "border-box", background: C.chalk, border: `1px solid ${C.dove}`, borderRadius: 16,
            padding: "15px 76px 15px 16px", fontSize: 16, color: C.ink, outline: "none", fontFamily: C.sans }} />
        <button type="button" onClick={() => setShow(v => !v)} aria-label={show ? "Hide password" : "Show password"}
          style={{ position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)", minHeight: 44, minWidth: 60,
            background: "none", border: "none", color: C.ink, fontSize: 14, fontWeight: 600, cursor: "pointer", fontFamily: C.sans }}>
          {show ? "Hide" : "Show"}
        </button>
      </div>
      {msg && <div role="alert" style={{ fontSize: 14, color: "#c0392b", marginBottom: 12, lineHeight: 1.4 }}>{msg}</div>}
      <button type="button" style={{ ...btn, opacity: phase === "saving" ? 0.6 : 1 }} disabled={phase === "saving"} onClick={() => { void save(); }}>
        {phase === "saving" ? "Saving…" : "Save password"}
      </button>
    </div>
  );
}
