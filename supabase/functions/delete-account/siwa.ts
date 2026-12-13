/**
 * Sign in with Apple server calls (token exchange + revoke) for App Store Guideline 5.1.1(v).
 * The client secret is an ES256 JWT signed with the team's Sign in with Apple key, read from
 * Supabase Vault through the service-role-only RPC public.siwa_config() (siwa_* secrets, falling
 * back to the APNs key when that key also has Sign in with Apple enabled). Never log tokens/keys.
 */
// deno-lint-ignore no-explicit-any
type Admin = any;

export type SiwaConfig = { keyId: string; teamId: string; clientId: string; privateKey: string };

export async function siwaConfig(admin: Admin): Promise<SiwaConfig | null> {
  const { data, error } = await admin.rpc("siwa_config");
  if (error || !data) return null;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.key_id || !row?.team_id || !row?.private_key) return null;
  return {
    keyId: row.key_id,
    teamId: row.team_id,
    clientId: row.client_id || "com.wymas.Playbook",
    privateKey: row.private_key,
  };
}

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const enc = new TextEncoder();

export async function clientSecret(cfg: SiwaConfig): Promise<string> {
  const pem = cfg.privateKey.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"],
  );
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(enc.encode(JSON.stringify({ alg: "ES256", kid: cfg.keyId, typ: "JWT" })));
  const payload = b64url(enc.encode(JSON.stringify({
    iss: cfg.teamId, iat: now, exp: now + 300, aud: "https://appleid.apple.com", sub: cfg.clientId,
  })));
  const sig = new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${header}.${payload}`),
  ));
  return `${header}.${payload}.${b64url(sig)}`;
}

async function post(path: string, form: Record<string, string>) {
  const res = await fetch(`https://appleid.apple.com${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = text ? JSON.parse(text) : {}; } catch { /* non-JSON */ }
  return { status: res.status, json };
}

/** Exchange a one-time authorization code (valid 5 min) for Apple refresh/access tokens. */
export async function exchangeCode(cfg: SiwaConfig, code: string) {
  const { status, json } = await post("/auth/token", {
    client_id: cfg.clientId,
    client_secret: await clientSecret(cfg),
    code,
    grant_type: "authorization_code",
  });
  return {
    status,
    refreshToken: typeof json.refresh_token === "string" ? json.refresh_token : undefined,
    accessToken: typeof json.access_token === "string" ? json.access_token : undefined,
    error: typeof json.error === "string" ? json.error : undefined,
  };
}

/** Revoke a refresh (preferred) or access token. Apple answers 200 with an empty body on success. */
export async function revokeToken(cfg: SiwaConfig, token: string, hint: "refresh_token" | "access_token") {
  const { status, json } = await post("/auth/revoke", {
    client_id: cfg.clientId,
    client_secret: await clientSecret(cfg),
    token,
    token_type_hint: hint,
  });
  return { status, error: typeof json.error === "string" ? json.error : undefined };
}

export async function logAppleEvent(
  admin: Admin, userId: string, kind: string, status: number | null, detail: string | null,
) {
  try {
    await admin.from("apple_auth_events").insert({ user_id: userId, kind, status, detail });
  } catch { /* logging must never break the flow */ }
}

export function isAppleUser(user: { app_metadata?: Record<string, unknown>; identities?: { provider: string }[] }) {
  const providers = (user.app_metadata?.providers as string[] | undefined) ?? [];
  return providers.includes("apple") || !!user.identities?.some((i) => i.provider === "apple");
}
