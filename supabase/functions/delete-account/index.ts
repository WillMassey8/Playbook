import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { exchangeCode, isAppleUser, logAppleEvent, revokeToken, siwaConfig } from "./siwa.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

/**
 * Permanently deletes the authenticated user's account and cascaded data.
 * App Store Guideline 5.1.1(v): for Sign in with Apple accounts it first revokes the coach's
 * Apple token (https://appleid.apple.com/auth/revoke), using either a fresh authorizationCode
 * sent with this request (shell build 20+) or the refresh token stored at sign-in (apple-token).
 * Body (optional): { authorizationCode?: string }
 */
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Missing Authorization" }, 401);

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: userError } = await userClient.auth.getUser();
    if (userError || !user) return json({ error: "Unauthorized" }, 401);

    const admin = createClient(supabaseUrl, serviceRoleKey);

    let body: { authorizationCode?: string } = {};
    try { body = await req.json(); } catch { /* no body (older app builds) */ }

    // 1) Sign in with Apple: revoke the coach's Apple token before deleting.
    let appleRevoked: boolean | null = null;
    if (isAppleUser(user)) {
      appleRevoked = false;
      try {
        const cfg = await siwaConfig(admin);
        if (!cfg) {
          await logAppleEvent(admin, user.id, "revoke", null, "siwa key not configured");
        } else {
          let token: string | undefined;
          let hint: "refresh_token" | "access_token" = "refresh_token";
          const code = typeof body.authorizationCode === "string" ? body.authorizationCode.trim() : "";
          if (code) {
            const ex = await exchangeCode(cfg, code);
            await logAppleEvent(admin, user.id, "exchange", ex.status, ex.error ?? "delete");
            if (ex.refreshToken) token = ex.refreshToken;
            else if (ex.accessToken) { token = ex.accessToken; hint = "access_token"; }
          }
          if (!token) {
            const { data } = await admin.from("apple_auth_tokens")
              .select("refresh_token").eq("user_id", user.id).maybeSingle();
            if (data?.refresh_token) token = data.refresh_token;
          }
          if (token) {
            const rv = await revokeToken(cfg, token, hint);
            appleRevoked = rv.status === 200;
            await logAppleEvent(admin, user.id, "revoke", rv.status, rv.error ?? hint);
          } else {
            await logAppleEvent(admin, user.id, "revoke", null, "no apple token available");
          }
        }
      } catch (e) {
        await logAppleEvent(admin, user.id, "revoke", null, e instanceof Error ? e.message.slice(0, 200) : "error");
      }
    }

    // 2) Best-effort cleanup of storage objects under the user's prefix (coach uploads only).
    try {
      const { data: files } = await admin.storage
        .from("play-videos")
        .list(user.id, { limit: 1000 });
      if (files?.length) {
        await admin.storage
          .from("play-videos")
          .remove(files.map((f) => `${user.id}/${f.name}`));
      }
    } catch {
      // Storage may be empty or bucket missing — still delete the auth user.
    }

    // 3) Cascades to plays, categories and apple_auth_tokens via ON DELETE CASCADE.
    const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
    if (deleteError) return json({ error: deleteError.message }, 500);

    return json({ ok: true, appleRevoked });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Unknown error" }, 500);
  }
});
