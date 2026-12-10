/**
 * verify-subscription — server-side check of StoreKit 2 subscriptions.
 *
 * The iOS shell (build with shell-patches/verified-subscriptions) exposes the
 * Apple-signed JWS of each current entitlement as window.__pbStoreKitJWS; the web
 * app posts them here: { signedTransactions: string[], storekitIsPro?: boolean }.
 * Each JWS is verified against Apple Root CA - G3 (apple_jws.ts), checked for our
 * bundle/products, and stored in public.app_store_subscriptions for the caller.
 * Answers with the same usage snapshot as get_free_usage() plus counts.
 *
 * Old shells never send JWS; they keep using sync_entitlement(bool), which is
 * honoured while app_settings.entitlement_mode = 'legacy' (see migration
 * 20261209053000_verified_subscriptions.sql).
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { JwsError, toSubscriptionTx, verifyAppleJws } from "./apple_jws.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return json({ error: "Missing authorization" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  const { data: userData, error: userError } = await admin.auth.getUser(authHeader.slice(7));
  const user = userData?.user;
  if (userError || !user) return json({ error: "Not signed in" }, 401);

  let body: { signedTransactions?: unknown; storekitIsPro?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad_json" }, 400);
  }
  const list = body.signedTransactions;
  if (!Array.isArray(list) || list.length > 20 || !list.every((s) => typeof s === "string")) {
    return json({ error: "signedTransactions must be an array of up to 20 strings" }, 400);
  }

  let verified = 0;
  const rejected: string[] = [];
  for (const jws of list as string[]) {
    try {
      const tx = toSubscriptionTx(await verifyAppleJws(jws));
      const { error } = await admin.rpc("record_verified_transaction", {
        p_user: user.id,
        p_original_transaction_id: tx.originalTransactionId,
        p_transaction_id: tx.transactionId,
        p_product_id: tx.productId,
        p_environment: tx.environment,
        p_purchased_at: tx.purchasedAt,
        p_expires_at: tx.expiresAt,
        p_revoked_at: tx.revokedAt,
        p_source: "client",
      });
      if (error) throw new Error("db: " + error.message);
      verified++;
    } catch (e) {
      // Never log the JWS itself; the reason is enough.
      rejected.push(e instanceof JwsError ? e.message : "server_error");
      if (!(e instanceof JwsError)) console.error("verify-subscription:", e instanceof Error ? e.message : e);
    }
  }

  // The device's StoreKit says "no subscription" and sent nothing to verify:
  // clear the unverified legacy flag (only ever removes access).
  if (list.length === 0 && body.storekitIsPro === false) {
    await admin.rpc("clear_legacy_entitlement", { p_user: user.id });
  }

  const { data: usage, error: usageError } = await admin.rpc("_free_usage_for", { p_user: user.id });
  if (usageError) return json({ error: "usage_unavailable", verified, rejected }, 500);
  if (rejected.length) console.warn(`verify-subscription: user ${user.id} rejected ${JSON.stringify(rejected)}`);
  return json({ ...(usage as Record<string, unknown>), verified_count: verified, rejected });
});
