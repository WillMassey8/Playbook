/**
 * app-store-notifications — App Store Server Notifications V2 endpoint.
 *
 * Apple POSTs { signedPayload }. We verify it (and the embedded
 * signedTransactionInfo) against Apple Root CA - G3 and update the matching
 * public.app_store_subscriptions row: renewals extend expires_at, refunds and
 * revocations set revoked_at. Rows are created by verify-subscription (which
 * knows the PlaySave user); a notification for an unknown originalTransactionId
 * is only logged. No auth header (Apple sends none) — the signature is the auth.
 *
 * URL for App Store Connect → App Information → App Store Server Notifications
 * (Version 2, Production and Sandbox):
 *   https://riwjijzjqfdsfocnzria.supabase.co/functions/v1/app-store-notifications
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { BUNDLE_ID, JwsError, toSubscriptionTx, verifyAppleJws } from "./apple_jws.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  let signedPayload: unknown;
  try {
    signedPayload = (await req.json())?.signedPayload;
  } catch {
    return json({ error: "bad_json" }, 400);
  }
  if (typeof signedPayload !== "string") return json({ error: "missing signedPayload" }, 400);

  let n: Record<string, unknown>;
  try {
    n = await verifyAppleJws(signedPayload);
  } catch (e) {
    return json({ error: e instanceof JwsError ? e.message : "invalid" }, 400);
  }
  const data = (n.data ?? {}) as Record<string, unknown>;
  if (data.bundleId !== BUNDLE_ID) return json({ error: "wrong bundleId" }, 400);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  let originalTransactionId: string | null = null;
  let matched = false;
  if (typeof data.signedTransactionInfo === "string") {
    try {
      const tx = toSubscriptionTx(await verifyAppleJws(data.signedTransactionInfo));
      originalTransactionId = tx.originalTransactionId;
      const { data: ok, error } = await admin.rpc("record_verified_transaction", {
        p_user: null,
        p_original_transaction_id: tx.originalTransactionId,
        p_transaction_id: tx.transactionId,
        p_product_id: tx.productId,
        p_environment: tx.environment,
        p_purchased_at: tx.purchasedAt,
        p_expires_at: tx.expiresAt,
        p_revoked_at: tx.revokedAt,
        p_source: "notification",
      });
      if (error) {
        console.error("app-store-notifications: db", error.message);
        return json({ error: "db" }, 500); // Apple retries non-2xx.
      }
      matched = ok === true;
    } catch (e) {
      if (!(e instanceof JwsError)) throw e;
      console.warn("app-store-notifications: transaction rejected:", e.message);
    }
  }

  const { error: logError } = await admin.from("app_store_notifications").upsert({
    notification_uuid: String(n.notificationUUID ?? crypto.randomUUID()),
    notification_type: String(n.notificationType ?? ""),
    subtype: n.subtype == null ? null : String(n.subtype),
    environment: data.environment == null ? null : String(data.environment),
    original_transaction_id: originalTransactionId,
    matched,
    signed_date: typeof n.signedDate === "number" ? new Date(n.signedDate).toISOString() : null,
  }, { onConflict: "notification_uuid", ignoreDuplicates: true });
  if (logError) console.error("app-store-notifications: log", logError.message);
  return json({ ok: true, matched });
});
