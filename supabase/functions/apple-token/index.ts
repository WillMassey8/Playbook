import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { exchangeCode, isAppleUser, logAppleEvent, siwaConfig } from "./siwa.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

/**
 * PLA-35. Called by the app right after Sign in with Apple (shell build 20+ sends the one-time
 * authorizationCode). Exchanges it for Apple's refresh token and keeps it server-side so
 * delete-account can revoke it (Guideline 5.1.1(v)).
 *   { authorizationCode }  -> { ok, stored }
 *   { action: "status" }   -> { apple, hasToken }
 */
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Missing Authorization" }, 401);
    const userClient = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error } = await userClient.auth.getUser();
    if (error || !user) return json({ error: "Unauthorized" }, 401);
    const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    let body: { authorizationCode?: string; action?: string } = {};
    try { body = await req.json(); } catch { /* empty body */ }
    const apple = isAppleUser(user);

    if (body.action === "status") {
      const { data } = await admin.from("apple_auth_tokens").select("user_id").eq("user_id", user.id).maybeSingle();
      return json({ apple, hasToken: !!data });
    }

    const code = typeof body.authorizationCode === "string" ? body.authorizationCode.trim() : "";
    if (!code) return json({ error: "Missing authorizationCode" }, 400);
    if (!apple) return json({ ok: true, stored: false, reason: "not an Apple account" });

    const cfg = await siwaConfig(admin);
    if (!cfg) {
      await logAppleEvent(admin, user.id, "exchange", null, "siwa key not configured");
      return json({ ok: false, stored: false, error: "Sign in with Apple key not configured" }, 500);
    }
    const ex = await exchangeCode(cfg, code);
    await logAppleEvent(admin, user.id, "exchange", ex.status, ex.error ?? (ex.refreshToken ? "refresh_token" : "no refresh_token"));
    if (!ex.refreshToken) return json({ ok: false, stored: false, error: ex.error ?? "no refresh token" }, 200);
    const { error: upErr } = await admin.from("apple_auth_tokens").upsert({
      user_id: user.id, refresh_token: ex.refreshToken, updated_at: new Date().toISOString(),
    });
    if (upErr) return json({ ok: false, stored: false, error: upErr.message }, 500);
    return json({ ok: true, stored: true });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Unknown error" }, 500);
  }
});
