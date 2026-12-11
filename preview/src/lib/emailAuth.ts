/**
 * Email auth helpers: friendly error wording and the links Supabase emails
 * send (confirm email / reset password). Kept out of App.tsx so it can be unit
 * tested and so the two sign-in screens share one set of words.
 */

/** Plain-English wording for Supabase / network errors. Never shows a raw error. */
export function friendlyEmailAuthError(raw: string | undefined | null): string {
  const msg = (raw ?? "").trim();
  if (/email not confirmed/i.test(msg))
    return "Confirm your email first. Open the email we sent, tap the link, then come back and sign in.";
  if (/invalid login credentials/i.test(msg))
    return "That email and password don't match. Try again, or tap Forgot password.";
  if (/rate limit|too many requests|over_email_send_rate_limit|over_request_rate_limit|for security purposes/i.test(msg)) {
    const s = msg.match(/after (\d+) seconds?/i);
    return s
      ? `Please wait ${s[1]} seconds and try again.`
      : "We've sent a lot of emails to your address. Wait a few minutes, then try again.";
  }
  if (/already registered|already been registered|user_already_exists/i.test(msg))
    return "That email already has an account. Enter your password to sign in, or tap Forgot password.";
  if (/same.*password|different from the old/i.test(msg))
    return "Pick a password you haven't used before.";
  if (/weak|should be at least|too short|password.*(characters|length)/i.test(msg))
    return "Password needs at least 6 characters.";
  if (/auth session missing|session.*(missing|expired)|jwt expired|invalid.*(token|jwt)|otp.*expired|link.*expired|expired.*link|token has expired/i.test(msg))
    return "That link has expired or was already used. Go back to the PlaySave app and tap Forgot password for a new one.";
  if (/unable to validate email|invalid format|email address.*invalid|invalid email/i.test(msg))
    return "That email address doesn't look right. Check it and try again.";
  if (/failed to fetch|load failed|network|timed? ?out|offline|fetch/i.test(msg))
    return "No internet connection. Check your connection and try again.";
  if (/signups? (not allowed|are disabled)|signup.*disabled/i.test(msg))
    return "New accounts aren't available right now. Please try again later.";
  if (/database error|unexpected|internal|500|502|503|504|service/i.test(msg))
    return "Something went wrong on our end. Please try again in a minute.";
  // Never leak a raw backend string to a coach.
  return "Something went wrong. Please try again, or email admin@noshotapp.io.";
}

export type AuthLink =
  | { kind: "recovery"; accessToken?: string; refreshToken?: string; tokenHash?: string }
  | { kind: "signup"; accessToken?: string; refreshToken?: string; tokenHash?: string }
  | { kind: "email_change"; accessToken?: string; refreshToken?: string; tokenHash?: string }
  | { kind: "magiclink"; accessToken?: string; refreshToken?: string; tokenHash?: string }
  | { kind: "error"; code: string; description: string };

/**
 * Reads the link Supabase sent back to the site. Two shapes:
 *   #access_token=…&refresh_token=…&type=recovery|signup|…   (verify redirect)
 *   #error=access_denied&error_code=otp_expired&…              (expired / used link)
 *   ?token_hash=…&type=recovery|signup|…                       (prefetch-safe template)
 */
export function parseAuthLink(hash: string, search = ""): AuthLink | null {
  const h = new URLSearchParams(hash.replace(/^#/, ""));
  const q = new URLSearchParams(search.replace(/^\?/, ""));
  const err = h.get("error_code") || h.get("error") || q.get("error_code");
  if (err && (h.get("error_description") || h.get("error_code") || q.get("error_code"))) {
    return { kind: "error", code: h.get("error_code") || q.get("error_code") || err,
      description: (h.get("error_description") || q.get("error_description") || "").replace(/\+/g, " ") };
  }
  const type = (h.get("type") || q.get("type") || "").toLowerCase();
  const kind = type === "recovery" ? "recovery"
    : type === "signup" || type === "email" ? "signup"
    : type === "email_change" ? "email_change"
    : type === "magiclink" ? "magiclink" : null;
  if (!kind) return null;
  const accessToken = h.get("access_token") || undefined;
  const refreshToken = h.get("refresh_token") || undefined;
  const tokenHash = q.get("token_hash") || undefined;
  if (!(accessToken && refreshToken) && !tokenHash) return null;
  return { kind, accessToken, refreshToken, tokenHash };
}

/** Removes tokens from the address bar so a reload or share can't replay them. */
export function clearAuthLinkFromUrl(): void {
  try { window.history.replaceState(null, "", window.location.pathname); } catch { /* ignore */ }
}

/** The link in the address bar when the page loaded (email confirm / password reset), read once then removed from the URL. */
export const INITIAL_AUTH_LINK: AuthLink | null =
  typeof window === "undefined" ? null : parseAuthLink(window.location.hash, window.location.search);
if (INITIAL_AUTH_LINK) clearAuthLinkFromUrl();
