/**
 * play-rtdn — Google Play Real-time Developer Notifications (Pub/Sub push).
 *
 * Pub/Sub POSTs { message: { data: base64(DeveloperNotification), messageId } }.
 * Auth: the push subscription must be configured with
 *   ?token=<PLAY_RTDN_TOKEN>  (secret), or an OIDC token; we require the shared
 *   secret query param. verify_jwt is off because Pub/Sub sends no Supabase JWT.
 *
 * For subscription notifications we re-fetch purchases.subscriptionsv2.get and
 * update the stored row (renewals extend expiry; cancel keeps access until
 * expiry; expire / revoke / hold remove it). Unknown tokens are logged only,
 * except a replacement token whose linkedPurchaseToken is known.
 *
 * Setup (follow-up, needs the GCP project): create a Pub/Sub topic, grant
 * publish to Google Play's service account, add a push subscription pointing at
 *   https://riwjijzjqfdsfocnzria.supabase.co/functions/v1/play-rtdn?token=<PLAY_RTDN_TOKEN>
 * and set the topic in Play Console → Monetization setup → Real-time developer notifications.
 */
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { getAccessToken, loadServiceAccount, PACKAGE_NAME } from "../_shared/google_play.ts";
import { checkToken, type Deps } from "../verify-play-subscription/index.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const SUB_TYPES: Record<number, string> = {
  1: "RECOVERED", 2: "RENEWED", 3: "CANCELED", 4: "PURCHASED", 5: "ON_HOLD", 6: "IN_GRACE_PERIOD",
  7: "RESTARTED", 8: "PRICE_CHANGE_CONFIRMED", 9: "DEFERRED", 10: "PAUSED", 11: "PAUSE_SCHEDULE_CHANGED",
  12: "REVOKED", 13: "EXPIRED", 17: "ITEMS_CHANGED", 18: "CANCELLATION_SCHEDULED", 19: "PRICE_CHANGE_UPDATED",
  20: "PENDING_PURCHASE_CANCELED", 22: "PRICE_STEP_UP_CONSENT_UPDATED",
};

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export function makeRtdnHandler(deps: Deps, secret: () => string | undefined) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const want = secret();
    const got = new URL(req.url).searchParams.get("token") ?? "";
    if (!want || !timingSafeEqual(got, want)) return json({ error: "unauthorized" }, 401);

    let env: { message?: { data?: string; messageId?: string; message_id?: string } };
    try {
      env = await req.json();
    } catch {
      return json({ error: "bad_json" }, 400);
    }
    const messageId = env.message?.messageId ?? env.message?.message_id;
    if (!env.message?.data || !messageId) return json({ ok: true, ignored: "no_message" });

    let n: Record<string, unknown>;
    try {
      n = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(env.message.data), (c) => c.charCodeAt(0))));
    } catch {
      return json({ ok: true, ignored: "bad_data" });
    }
    if (n.packageName !== PACKAGE_NAME) return json({ ok: true, ignored: "wrong_package" });

    const subN = n.subscriptionNotification as { notificationType?: number; purchaseToken?: string } | undefined;
    const voided = n.voidedPurchaseNotification as { purchaseToken?: string; productType?: number } | undefined;
    const token = subN?.purchaseToken ?? voided?.purchaseToken;
    const type = subN ? "SUBSCRIPTION_" + (SUB_TYPES[subN.notificationType ?? 0] ?? String(subN.notificationType))
      : voided ? "VOIDED_PURCHASE" : n.testNotification ? "TEST" : "OTHER";

    let matched = false;
    if (token) {
      try {
        const at = await deps.accessToken();
        const out = await checkToken(deps, at, null, token, null, "notification");
        matched = out.reason !== "unknown";
        if (voided && out.reason !== "invalid_token") {
          // A voided (refunded/charged back) purchase must not entitle even if Google still reports a state.
          await deps.admin.rpc("invalidate_play_subscription", { p_purchase_token: token, p_state: "VOIDED" });
        }
      } catch (e) {
        console.error("play-rtdn:", e instanceof Error ? e.message : e);
        return json({ error: "retry" }, 500); // Pub/Sub retries on non-2xx
      }
    }
    const eventMs = Number(n.eventTimeMillis);
    await deps.admin.from("play_notifications").upsert({
      message_id: messageId,
      notification_type: type,
      package_name: String(n.packageName ?? ""),
      matched,
      event_at: Number.isFinite(eventMs) ? new Date(eventMs).toISOString() : null,
    });
    return json({ ok: true, type, matched });
  };
}

if (import.meta.main) {
  const admin: SupabaseClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  let vaultRtdn: string | undefined;
  const handler = makeRtdnHandler({
    admin,
    getUser: async () => null,
    accessToken: async () => {
      const sa = await loadServiceAccount(Deno.env.get("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"), admin);
      if (!sa) throw new Error("Google Play service account missing");
      return getAccessToken(sa);
    },
  }, () => Deno.env.get("PLAY_RTDN_TOKEN") ?? vaultRtdn);
  Deno.serve(async (req) => {
    if (!Deno.env.get("PLAY_RTDN_TOKEN") && !vaultRtdn) {
      const { data } = await admin.rpc("get_play_rtdn_token");
      if (typeof data === "string" && data) vaultRtdn = data;
    }
    return handler(req);
  });
}
