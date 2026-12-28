import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

/**
 * send-push — APNs sender for PlaySave.
 *
 *  { type: "play_saved", play_id }   called by the plays insert trigger.
 *     Safe to call publicly: it only acts on a real play created in the last
 *     10 minutes that has not been announced yet (plays.push_sent_at).
 *     → owner gets "Saved to your Playbook" (pref: saves)
 *     → other coaches get "New play in the feed" (pref: feed, max 1 per 6h)
 *
 *  { type: "broadcast", title, body }  PlaySave updates (pref: updates).
 *     Requires Authorization: Bearer <service role key>.
 *
 * Secrets (supabase secrets set ...): APNS_KEY_ID, APNS_TEAM_ID,
 * APNS_PRIVATE_KEY (contents of the AuthKey_XXXX.p8), APNS_BUNDLE_ID (default com.wymas.Playbook).
 * Without them the function returns { skipped: "apns_not_configured" }.
 */

const url = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(url, serviceKey);

// Config: edge-function env secrets win; otherwise read from Supabase Vault
// via public.get_apns_config() (service_role only).
let KEY_ID = Deno.env.get("APNS_KEY_ID");
let TEAM_ID = Deno.env.get("APNS_TEAM_ID") ?? "QDC2GGJ44D";
let PRIVATE_KEY = Deno.env.get("APNS_PRIVATE_KEY");
let BUNDLE_ID = Deno.env.get("APNS_BUNDLE_ID") ?? "com.wymas.Playbook";
let configLoaded = false;
async function loadConfig() {
  if (configLoaded || (KEY_ID && PRIVATE_KEY)) { configLoaded = true; return; }
  const { data } = await admin.rpc("get_apns_config");
  const m = new Map((data ?? []).map((r: { name: string; value: string }) => [r.name, r.value]));
  KEY_ID = KEY_ID ?? m.get("apns_key_id");
  PRIVATE_KEY = PRIVATE_KEY ?? m.get("apns_private_key");
  TEAM_ID = m.get("apns_team_id") ?? TEAM_ID;
  BUNDLE_ID = m.get("apns_bundle_id") ?? BUNDLE_ID;
  configLoaded = !!(KEY_ID && PRIVATE_KEY);
}
const FEED_THROTTLE_MS = 6 * 60 * 60 * 1000;

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

function b64url(buf: ArrayBuffer | Uint8Array | string) {
  const bytes = typeof buf === "string" ? new TextEncoder().encode(buf) : new Uint8Array(buf);
  let s = ""; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

let cachedJwt: { token: string; at: number } | null = null;
async function apnsJwt(): Promise<string> {
  if (cachedJwt && Date.now() - cachedJwt.at < 40 * 60 * 1000) return cachedJwt.token;
  const pem = PRIVATE_KEY!.replace(/\\n/g, "\n").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const head = b64url(JSON.stringify({ alg: "ES256", kid: KEY_ID }));
  const claims = b64url(JSON.stringify({ iss: TEAM_ID, iat: Math.floor(Date.now() / 1000) }));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${head}.${claims}`));
  const token = `${head}.${claims}.${b64url(sig)}`;
  cachedJwt = { token, at: Date.now() };
  return token;
}

type Msg = { title: string; body: string; data?: Record<string, unknown> };

async function sendToUsers(userIds: string[], msg: Msg) {
  if (!userIds.length) return { sent: 0, failed: 0 };
  const { data: tokens } = await admin.from("device_tokens").select("token, environment").in("user_id", userIds);
  const jwt = await apnsJwt();
  let sent = 0, failed = 0;
  for (const t of tokens ?? []) {
    const host = t.environment === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
    const res = await fetch(`https://${host}/3/device/${t.token}`, {
      method: "POST",
      headers: {
        authorization: `bearer ${jwt}`,
        "apns-topic": BUNDLE_ID,
        "apns-push-type": "alert",
        "apns-priority": "10",
      },
      body: JSON.stringify({ aps: { alert: { title: msg.title, body: msg.body }, sound: "default" }, ...(msg.data ?? {}) }),
    });
    if (res.ok) { sent++; continue; }
    failed++;
    const reason = (await res.json().catch(() => ({})))?.reason;
    if (res.status === 410 || reason === "BadDeviceToken" || reason === "Unregistered") {
      await admin.from("device_tokens").delete().eq("token", t.token);
    }
  }
  return { sent, failed };
}

async function prefsFor(userIds: string[]) {
  const { data } = await admin.from("notification_prefs").select("*").in("user_id", userIds);
  const m = new Map((data ?? []).map((p) => [p.user_id, p]));
  return (id: string) => m.get(id) ?? { saves: true, feed: true, updates: true, last_feed_push_at: null };
}


// ─── PLA-66 DRAFT: day-1 / day-3 / day-7 return reminders (A/B wording) ─────────
// Flag key "playsave-return-reminder-copy"; variant R1/R2/R3 is a stable hash of the user id,
// so a coach sees the same wording style on day 1, 3 and 7 and opens can be compared per variant.
// Nothing here runs until the draft migration is applied, the kill switch is turned on,
// and the paused cron is resumed — all need Will's OK.
type ReminderVariant = "R1" | "R2" | "R3";
const REMINDER_FLAG_KEY = "playsave-return-reminder-copy";

function reminderVariant(userId: string): ReminderVariant {
  let h = 0x811c9dc5;
  const id = `${REMINDER_FLAG_KEY}:${userId}`;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return (["R1", "R2", "R3"] as ReminderVariant[])[h % 3];
}

function coachLabelFrom(raw: string): string {
  const full = String(raw ?? "").replace(/^\s*(head\s+)?coach\b[\s.,:;-]*/i, "").replace(/\s+/g, " ").trim().slice(0, 24);
  const suffixes = new Set(["jr", "sr", "ii", "iii", "iv"]);
  const words = full.split(" ").filter(Boolean);
  if (words.length >= 2) { while (words.length > 1 && suffixes.has(words[words.length - 1].replace(/[.,]+$/, "").toLowerCase())) words.pop(); }
  let n = words.length >= 2 ? words[words.length - 1].replace(/,+$/, "") : (words[0] ?? "");
  if (n && n === n.toLowerCase()) n = n.charAt(0).toUpperCase() + n.slice(1);
  return n ? `Coach ${n}` : "Coach";
}

const REMINDER_COPY: Record<number, Record<ReminderVariant, (coach: string) => { title: string; body: string }>> = {
  1: {
    R1: () => ({ title: "New plays for you", body: "Coaches added new plays since yesterday. Come see what's in the feed." }),
    R2: (c) => ({ title: `${c}, your feed has new plays`, body: "Tap to watch them and save the ones you like." }),
    R3: () => ({ title: "Don't miss the new plays", body: "Fresh football plays are waiting in your PlaySave feed." }),
  },
  3: {
    R1: () => ({ title: "New plays for you", body: "It's been a few days. New plays from other coaches are in your feed." }),
    R2: (c) => ({ title: `${c}, new plays just dropped`, body: "Come back and save a few for this week's practice." }),
    R3: () => ({ title: "Your playbook could use a new play", body: "See what coaches are saving and add one to your Playbook." }),
  },
  7: {
    R1: () => ({ title: "New plays for you", body: "A week of new plays is waiting in your feed." }),
    R2: (c) => ({ title: `${c}, check out this week's new plays`, body: "Open PlaySave and save the ones that fit your team." }),
    R3: () => ({ title: "This week's new plays are in", body: "Last reminder: see what's new and save a play." }),
  },
};

async function runReturnReminders(dryRun: boolean) {
  const { data: settings } = await admin.from("push_reminder_settings").select("enabled").maybeSingle();
  if (!settings?.enabled && !dryRun) return json({ skipped: "reminders_disabled" });
  const { data: due, error } = await admin.rpc("push_reminder_candidates");
  if (error) return json({ error: error.message }, 500);
  const plan = (due ?? []).map((r: { user_id: string; day: number; coach_name: string }) => {
    const variant = reminderVariant(r.user_id);
    const coach = coachLabelFrom(r.coach_name);
    const copy = REMINDER_COPY[r.day][variant](coach);
    return { user_id: r.user_id, day: r.day, variant, ...copy };
  });
  if (dryRun) return json({ dry_run: true, due: plan.map((p: { user_id: string; day: number; variant: string; title: string; body: string }) => ({ ...p, user_id: p.user_id.slice(0, 8) })) });
  const out: unknown[] = [];
  for (const p of plan) {
    // Claim first (unique user_id+day) so a coach never gets the same day's reminder twice.
    const { error: claimErr } = await admin.from("push_reminder_log").insert({ user_id: p.user_id, day: p.day, variant: p.variant, title: p.title, body: p.body });
    if (claimErr) continue;
    const res = await sendToUsers([p.user_id], {
      title: p.title, body: p.body,
      data: { kind: "reminder", pk: "reminder", pv: p.variant, pd: String(p.day), variant: p.variant, day: p.day,
        url: `playsave://feed?pk=reminder&pv=${p.variant}&pd=${p.day}` },
    });
    await admin.from("push_reminder_log").update({ delivered: res.sent, failed: res.failed }).eq("user_id", p.user_id).eq("day", p.day);
    await admin.from("notification_prefs").upsert({ user_id: p.user_id, last_any_push_at: new Date().toISOString() }, { onConflict: "user_id" });
    out.push({ user_id: p.user_id.slice(0, 8), day: p.day, variant: p.variant, ...res });
  }
  return json({ sent: out.length, results: out });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const payload = await req.json().catch(() => ({}));
  await loadConfig();
  if (!KEY_ID || !PRIVATE_KEY) return json({ skipped: "apns_not_configured" });
  if (payload.type === "config_check") {
    // Signs a JWT locally to prove the key parses; reveals nothing secret.
    try { await apnsJwt(); return json({ configured: true, key_id: KEY_ID, team_id: TEAM_ID, bundle_id: BUNDLE_ID }); }
    catch (e) { return json({ configured: false, error: String(e) }); }
  }

  if (payload.type === "broadcast") {
    if (req.headers.get("Authorization") !== `Bearer ${serviceKey}`) return json({ error: "forbidden" }, 403);
    if (!payload.title || !payload.body) return json({ error: "title and body required" }, 400);
    const { data: rows } = await admin.from("device_tokens").select("user_id");
    const ids = [...new Set((rows ?? []).map((r) => r.user_id))];
    const pref = await prefsFor(ids);
    return json(await sendToUsers(ids.filter((id) => pref(id).updates), { title: payload.title, body: payload.body }));
  }

  if (payload.type === "return_reminders") {
    // Service role, or the cron secret header (checked against the vault by the DB).
    const auth = req.headers.get("Authorization") === `Bearer ${serviceKey}`;
    let cronOk = false;
    const cronHeader = req.headers.get("x-cron-secret") ?? "";
    if (!auth && cronHeader) {
      const { data: secret } = await admin.rpc("x_feed_cron_secret");
      cronOk = !!secret && String(secret) === cronHeader;
    }
    if (!auth && !cronOk) return json({ error: "forbidden" }, 403);
    return await runReturnReminders(payload.dry_run === true);
  }

  if (payload.type === "play_saved" && typeof payload.play_id === "string") {
    // Claim the play atomically so it's announced at most once.
    const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const { data: play } = await admin.from("plays")
      .update({ push_sent_at: new Date().toISOString() })
      .eq("id", payload.play_id).is("push_sent_at", null).gte("created_at", since)
      .select("id, user_id, title, source_platform").maybeSingle();
    if (!play) return json({ skipped: "not_eligible" });

    const title = (play.title ?? "").trim().slice(0, 80) || "New clip";
    const results: Record<string, unknown> = {};

    const ownerPref = (await prefsFor([play.user_id]))(play.user_id);
    if (ownerPref.saves) {
      // "Saved to your Playbook, Coach Will" — name from the account's user_metadata.coach_name
      // (set by the app); plain "Coach" when the coach skipped it.
      let coach = "Coach";
      try {
        const { data: u } = await admin.auth.admin.getUserById(play.user_id);
        const full = String(u?.user?.user_metadata?.coach_name ?? "").replace(/^\s*(head\s+)?coach\b[\s.,:;-]*/i, "").replace(/\s+/g, " ").trim().slice(0, 24);
        // Same rule as the app (coachDisplayName): 2+ words -> last name, skipping Jr/Sr/II/III/IV.
        const suffixes = new Set(["jr", "sr", "ii", "iii", "iv"]);
        const words = full.split(" ").filter(Boolean);
        if (words.length >= 2) { while (words.length > 1 && suffixes.has(words[words.length - 1].replace(/[.,]+$/, "").toLowerCase())) words.pop(); }
        let n = words.length >= 2 ? words[words.length - 1].replace(/,+$/, "") : (words[0] ?? "");
        if (n && n === n.toLowerCase()) n = n.charAt(0).toUpperCase() + n.slice(1);
        if (n) coach = `Coach ${n}`;
      } catch { /* keep the plain greeting */ }
      results.owner = await sendToUsers([play.user_id], {
        title: `Saved to your Playbook, ${coach}`, body: title, data: { play_id: play.id, kind: "saved", pk: "saved", url: `playsave://playbook?pk=saved` },
      });
    }

    const { data: rows } = await admin.from("device_tokens").select("user_id").neq("user_id", play.user_id);
    const others = [...new Set((rows ?? []).map((r) => r.user_id))];
    const pref = await prefsFor(others);
    const now = Date.now();
    const due = others.filter((id) => {
      const p = pref(id);
      return p.feed && (!p.last_feed_push_at || now - new Date(p.last_feed_push_at).getTime() > FEED_THROTTLE_MS);
    });
    if (due.length) {
      await admin.from("notification_prefs").upsert(
        due.map((id) => ({ user_id: id, last_feed_push_at: new Date(now).toISOString() })),
        { onConflict: "user_id", ignoreDuplicates: false },
      );
      results.feed = await sendToUsers(due, {
        title: "New play in the feed", body: title, data: { play_id: play.id, kind: "feed", pk: "feed", url: `playsave://feed?pk=feed` },
      });
    }
    return json(results);
  }
  return json({ error: "unknown type" }, 400);
});
