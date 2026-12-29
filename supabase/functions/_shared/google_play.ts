/**
 * Google Play Developer API helpers for PlaySave Android subscriptions.
 *
 * Auth: a GCP service account (JSON key) stored ONLY as the Supabase function
 * secret GOOGLE_PLAY_SERVICE_ACCOUNT_JSON. Never commit it (the repo is public).
 * The service account signs a JWT (RS256) which is exchanged for an OAuth2
 * access token with scope https://www.googleapis.com/auth/androidpublisher.
 */

export const PACKAGE_NAME = "com.wymas.playbook";
export const PLAY_PRODUCTS = [
  "com.wymas.playbook.sub.individual.weekly",
  "com.wymas.playbook.sub.individual.annual",
] as const;

export interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export function parseServiceAccount(raw: string | undefined): ServiceAccount | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw);
    if (typeof j.client_email === "string" && typeof j.private_key === "string") return j as ServiceAccount;
  } catch { /* fallthrough */ }
  return null;
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlStr = (s: string) => b64url(new TextEncoder().encode(s));

function pemToPkcs8(pem: string): ArrayBuffer {
  const body = pem.replace(/-----BEGIN [A-Z ]+-----/, "").replace(/-----END [A-Z ]+-----/, "").replace(/\s+/g, "");
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export async function signServiceAccountJwt(sa: ServiceAccount, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  const header = b64urlStr(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const aud = sa.token_uri || "https://oauth2.googleapis.com/token";
  const claims = b64urlStr(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/androidpublisher",
    aud,
    iat: nowSec,
    exp: nowSec + 3600,
  }));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(header + "." + claims)));
  return header + "." + claims + "." + b64url(sig);
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

let cachedToken: { token: string; exp: number } | null = null;

export async function getAccessToken(sa: ServiceAccount, fetcher: FetchLike = fetch): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.exp - 60 > now) return cachedToken.token;
  const assertion = await signServiceAccountJwt(sa, now);
  const res = await fetcher(sa.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || typeof body.access_token !== "string") {
    throw new PlayApiError("auth_failed", res.status, String(body.error ?? ""));
  }
  cachedToken = { token: body.access_token, exp: now + Number(body.expires_in ?? 3600) };
  return body.access_token;
}

export class PlayApiError extends Error {
  constructor(public kind: "auth_failed" | "invalid_token" | "permission" | "google_error", public status: number, detail = "") {
    super(kind + ":" + status + (detail ? ":" + detail : ""));
  }
}

export interface SubscriptionV2 {
  subscriptionState?: string;
  acknowledgementState?: string;
  latestOrderId?: string;
  startTime?: string;
  linkedPurchaseToken?: string;
  testPurchase?: unknown;
  lineItems?: Array<{
    productId?: string;
    expiryTime?: string;
    offerDetails?: { basePlanId?: string; offerId?: string };
  }>;
}

const API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";

/** purchases.subscriptionsv2.get */
export async function getSubscriptionV2(accessToken: string, token: string, fetcher: FetchLike = fetch): Promise<SubscriptionV2> {
  const url = `${API}/${PACKAGE_NAME}/purchases/subscriptionsv2/tokens/${encodeURIComponent(token)}`;
  const res = await fetcher(url, { headers: { Authorization: "Bearer " + accessToken } });
  const body = await res.json().catch(() => ({}));
  if (res.ok) return body as SubscriptionV2;
  const msg = String(body?.error?.message ?? "");
  if (res.status === 400 || res.status === 404 || res.status === 410) throw new PlayApiError("invalid_token", res.status, msg);
  if (res.status === 401 || res.status === 403) throw new PlayApiError("permission", res.status, msg);
  throw new PlayApiError("google_error", res.status, msg);
}

/** purchases.subscriptions.acknowledge (subscriptionId = product id). */
export async function acknowledgeSubscription(accessToken: string, productId: string, token: string, fetcher: FetchLike = fetch): Promise<boolean> {
  const url = `${API}/${PACKAGE_NAME}/purchases/subscriptions/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}:acknowledge`;
  const res = await fetcher(url, {
    method: "POST",
    headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
    body: "{}",
  });
  await res.text().catch(() => "");
  return res.ok;
}

/**
 * Service account JSON: function secret GOOGLE_PLAY_SERVICE_ACCOUNT_JSON first,
 * else Supabase Vault via public.get_play_service_account() (service role only).
 */
export async function loadServiceAccount(
  envValue: string | undefined,
  admin: { rpc: (fn: string) => PromiseLike<{ data: unknown; error: unknown }> },
): Promise<ServiceAccount | null> {
  const fromEnv = parseServiceAccount(envValue);
  if (fromEnv) return fromEnv;
  const { data, error } = await admin.rpc("get_play_service_account");
  if (error || typeof data !== "string") return null;
  return parseServiceAccount(data);
}
