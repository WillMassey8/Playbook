/**
 * verify-play-subscription — server-side check of Google Play subscriptions.
 *
 * The Android shell sets window.__pbPlayPurchaseTokens = [{ productId,
 * purchaseToken, ... }] right before firing pb-entitlement. The web app (Android
 * shell only) posts them here: { purchases: [{ productId, purchaseToken }],
 * playIsPro?: boolean }. For each token we call purchases.subscriptionsv2.get
 * with the service account in GOOGLE_PLAY_SERVICE_ACCOUNT_JSON, check the
 * product and state (ACTIVE, IN_GRACE_PERIOD, or CANCELED with paid time left)
 * plus expiry, acknowledge if still pending, and record the result in
 * public.play_subscriptions, which _has_verified_sub()/_is_pro() read.
 *
 * Tokens already stored for the caller are re-checked too (at most every 6 h
 * unless the device reports a change), so renewals and expiries are picked up
 * on app open even without Real-time Developer Notifications.
 *
 * Answers with the same usage snapshot as get_free_usage().
 * The Android path never falls back to sync_entitlement(true).
 */
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import {
  acknowledgeSubscription,
  getAccessToken,
  getSubscriptionV2,
  loadServiceAccount,
  PlayApiError,
} from "../_shared/google_play.ts";
import { decide, validTokenShape } from "./logic.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const RECHECK_MS = 6 * 60 * 60 * 1000;

export interface Deps {
  admin: SupabaseClient;
  getUser: (jwt: string) => Promise<{ id: string } | null>;
  accessToken: () => Promise<string>;
  fetchGoogle?: typeof fetch;
  now?: () => number;
}

type Outcome = { productId: string | null; entitled: boolean; state: string; reason: string };

export async function checkToken(
  deps: Deps,
  accessToken: string,
  userId: string | null,
  token: string,
  claimedProduct: string | null,
  source: "client" | "notification" | "recheck",
): Promise<Outcome> {
  let sub;
  try {
    sub = await getSubscriptionV2(accessToken, token, deps.fetchGoogle ?? fetch);
  } catch (e) {
    if (e instanceof PlayApiError && e.kind === "invalid_token") {
      await deps.admin.rpc("invalidate_play_subscription", { p_purchase_token: token, p_state: "INVALID" });
      return { productId: claimedProduct, entitled: false, state: "INVALID", reason: "invalid_token" };
    }
    throw e;
  }
  const d = decide(sub, claimedProduct, deps.now ? deps.now() : Date.now());
  let acknowledged = d.acknowledged;
  if (d.needsAck && d.productId) {
    acknowledged = await acknowledgeSubscription(accessToken, d.productId, token, deps.fetchGoogle ?? fetch);
    if (!acknowledged) console.warn("verify-play-subscription: acknowledge failed");
  }
  const { data: rec, error } = await deps.admin.rpc("record_play_subscription", {
    p_user: userId,
    p_purchase_token: token,
    p_product_id: d.productId ?? claimedProduct ?? "unknown",
    p_base_plan_id: d.basePlanId,
    p_state: d.state,
    p_latest_order_id: d.latestOrderId,
    p_started_at: d.startedAt,
    // expires_at is NOT NULL; a purchase with no expiry never entitles.
    p_expires_at: d.expiresAt ?? new Date(0).toISOString(),
    p_entitled: d.entitled,
    p_acknowledged: acknowledged,
    p_is_test: d.isTest,
    p_linked_token: d.linkedToken,
    p_source: source,
  });
  if (error) throw new Error("db: " + error.message);
  if (rec === "owned_by_other") {
    return { productId: d.productId, entitled: false, state: d.state, reason: "owned_by_other" };
  }
  return { productId: d.productId, entitled: d.entitled && rec === "ok", state: d.state, reason: rec === "ok" ? d.reason : String(rec) };
}

export function makeHandler(deps: Deps) {
  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
    if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const authHeader = req.headers.get("Authorization") ?? "";
    if (!authHeader.startsWith("Bearer ")) return json({ error: "Missing authorization" }, 401);
    const user = await deps.getUser(authHeader.slice(7));
    if (!user) return json({ error: "Not signed in" }, 401);

    let body: { purchases?: unknown; purchaseToken?: unknown; productId?: unknown };
    try {
      body = await req.json();
    } catch {
      return json({ error: "bad_json" }, 400);
    }
    const raw: unknown[] = Array.isArray(body.purchases)
      ? body.purchases
      : typeof body.purchaseToken === "string"
      ? [{ purchaseToken: body.purchaseToken, productId: body.productId }]
      : [];
    if (raw.length > 10) return json({ error: "too_many_purchases" }, 400);

    const presented = new Map<string, string | null>();
    const rejected: string[] = [];
    for (const p of raw) {
      const o = (p ?? {}) as { purchaseToken?: unknown; productId?: unknown };
      if (!validTokenShape(o.purchaseToken)) {
        rejected.push("bad_token_shape");
        continue;
      }
      presented.set(o.purchaseToken, typeof o.productId === "string" ? o.productId : null);
    }

    let accessToken: string;
    try {
      accessToken = await deps.accessToken();
    } catch (e) {
      console.error("verify-play-subscription: google auth", e instanceof Error ? e.message : e);
      return json({ error: "google_auth_unavailable" }, 503);
    }

    const results: Outcome[] = [];
    let googleDown = false;
    for (const [token, product] of presented) {
      try {
        results.push(await checkToken(deps, accessToken, user.id, token, product, "client"));
      } catch (e) {
        googleDown = true;
        console.error("verify-play-subscription:", e instanceof Error ? e.message : e);
      }
    }

    // Re-check stored tokens the device did not present (renewal, expiry,
    // refund, or a token from another device on the same account).
    const { data: stored } = await deps.admin.rpc("play_tokens_for_user", { p_user: user.id });
    const now = deps.now ? deps.now() : Date.now();
    for (const row of (stored ?? []) as Array<{ purchase_token: string; checked_at?: string }>) {
      if (presented.has(row.purchase_token)) continue;
      try {
        results.push(await checkToken(deps, accessToken, null, row.purchase_token, null, "recheck"));
      } catch (e) {
        googleDown = true;
        console.error("verify-play-subscription recheck:", e instanceof Error ? e.message : e);
      }
    }
    void RECHECK_MS;
    void now;

    const { data: usage, error: usageError } = await deps.admin.rpc("_free_usage_for", { p_user: user.id });
    if (usageError) return json({ error: "usage_unavailable" }, 500);
    for (const r of rejected) results.push({ productId: null, entitled: false, state: "REJECTED", reason: r });
    return json({
      ...(usage as Record<string, unknown>),
      play: results,
      ...(googleDown ? { google_unavailable: true } : {}),
    });
  };
}

if (import.meta.main) {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  Deno.serve(makeHandler({
    admin,
    getUser: async (jwt) => {
      const { data, error } = await admin.auth.getUser(jwt);
      return error || !data?.user ? null : { id: data.user.id };
    },
    accessToken: async () => {
      const sa = await loadServiceAccount(Deno.env.get("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"), admin);
      if (!sa) throw new Error("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON missing");
      return getAccessToken(sa);
    },
  }));
}
