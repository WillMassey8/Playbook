import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import * as HL from "../_shared/playHighlights.ts";
import { factsFor } from "../_shared/highlightLineFacts.ts";

/**
 * send-push — APNs sender for PlaySave.
 *
 *  { type: "play_saved", play_id }   called by the plays insert trigger.
 *     Safe to call publicly: it only acts on a real play created in the last
 *     10 minutes that has not been announced yet (plays.push_sent_at).
 *     → owner gets "Saved to your Playbook" (pref: saves)
 *     → v2: the "New play in the feed" broadcast is retired (Will, Dec 28).
 *
 *  { type: "staff_play" | "join_request" | "join_approved" | "staff_saved_yours", ... }
 *     DRAFT staff/playbook pushes, A/B wording N1/N2. See runStaffEvent.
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

// v2 (Will, Dec 28): reminders are about the coach's Playbook and staff, not the feed.
// Modeled on Duolingo's reminder wording (ScreensDesign flow 114989: "I'll remind you to practice...")
// and on person-first sharing copy ("A design is shared with you", Canva screen 277452, flow 71261).
const REMINDER_COPY: Record<number, Record<ReminderVariant, (coach: string) => { title: string; body: string }>> = {
  1: {
    R1: (c) => ({ title: c + ", your Playbook is ready", body: "Add a play and your staff can see it in the staff Playbook." }),
    R2: () => ({ title: "Build your Playbook", body: "Save a play today so it's ready for your staff this week." }),
    R3: () => ({ title: "Got a play for your staff?", body: "Save it to your Playbook and your staff gets it too." }),
  },
  3: {
    R1: (c) => ({ title: c + ", your Playbook is waiting", body: "Come back and add a play for your staff." }),
    R2: () => ({ title: "Add a play for your staff", body: "Your staff Playbook is ready whenever you are." }),
    R3: () => ({ title: "Your staff Playbook", body: "Save one play and everyone on your staff can use it." }),
  },
  7: {
    R1: (c) => ({ title: c + ", your plays are saved", body: "Open your Playbook and add one more for your staff." }),
    R2: () => ({ title: "Your Playbook is waiting", body: "Come back and save a play for your staff." }),
    R3: () => ({ title: "Keep your staff Playbook growing", body: "Save a play this week so your staff has it." }),
  },
};

// v3: personal reminders for coaches who are not on a staff with anyone else.
const NO_STAFF_REMINDER_COPY: Record<number, Record<ReminderVariant, (coach: string) => { title: string; body: string }>> = {
  1: {
    R1: (c) => ({ title: c + ", your Playbook is ready", body: "Save a play to your Playbook to get it ready for practice." }),
    R2: () => ({ title: "Build your Playbook", body: "Save a play today so it's ready for your next practice." }),
    R3: () => ({ title: "Got a play you like?", body: "Save it to your Playbook so you can find it later." }),
  },
  3: {
    R1: (c) => ({ title: c + ", your Playbook is waiting", body: "Come back and save another play to your Playbook." }),
    R2: () => ({ title: "Save a play for this week", body: "Your Playbook is ready whenever you want to add a play." }),
    R3: () => ({ title: "Keep your plays together", body: "Save one play today to keep building your Playbook." }),
  },
  7: {
    R1: (c) => ({ title: c + ", your Playbook is here", body: "Open your Playbook and save a play you've been wanting to run." }),
    R2: () => ({ title: "Your Playbook is waiting", body: "Come back and save a play to your Playbook." }),
    R3: () => ({ title: "Keep your Playbook growing", body: "Save a play this week so you have it on game day." }),
  },
};

type Membership = { staff_id: string; user_id: string };

/** Recipients who belong to at least one staff with another coach. Unknown or failed lookups → no staff. */
async function recipientsWithStaff(userIds: string[]): Promise<Set<string>> {
  const result = new Set<string>();
  try {
    const PAGE = 500;
    async function memberships(column: "user_id" | "staff_id", ids: string[]): Promise<Membership[]> {
      const rows: Membership[] = [];
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100);
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await admin.from("staff_members").select("staff_id, user_id")
            .in(column, chunk).order("staff_id").order("user_id").range(from, from + PAGE - 1);
          if (error || !data) throw new Error(error?.message ?? "staff lookup failed");
          rows.push(...(data as Membership[]));
          if (data.length < PAGE) break;
        }
      }
      return rows;
    }
    const mine = await memberships("user_id", [...new Set(userIds)]);
    const staffIds = [...new Set(mine.map((m) => m.staff_id))];
    if (!staffIds.length) return result;
    const all = await memberships("staff_id", staffIds);
    const byStaff = new Map<string, Set<string>>();
    for (const m of all) {
      if (!m.user_id) continue;
      const set = byStaff.get(m.staff_id) ?? new Set<string>();
      set.add(m.user_id);
      byStaff.set(m.staff_id, set);
    }
    for (const m of mine) {
      const set = byStaff.get(m.staff_id);
      if (set?.has(m.user_id) && set.size > 1) result.add(m.user_id);
    }
    return result;
  } catch (e) {
    console.error("send-push: staff lookup failed; using personal reminder copy", e instanceof Error ? e.message : String(e));
    return new Set<string>();
  }
}

async function runReturnReminders(dryRun: boolean) {
  const { data: settings } = await admin.from("push_reminder_settings").select("enabled").maybeSingle();
  if (!settings?.enabled && !dryRun) return json({ skipped: "reminders_disabled" });
  const { data: due, error } = await admin.rpc("push_reminder_candidates");
  if (error) return json({ error: error.message }, 500);
  const candidates = (due ?? []) as { user_id: string; day: number; coach_name: string }[];
  const withStaff = candidates.length ? await recipientsWithStaff(candidates.map((r) => r.user_id)) : new Set<string>();
  const tzByUser = new Map<string, string | null>();
  if (candidates.length) {
    const { data: tzRows } = await admin.from("notification_prefs").select("user_id, tz").in("user_id", candidates.map((r) => r.user_id));
    for (const row of tzRows ?? []) tzByUser.set(row.user_id as string, (row.tz as string | null) ?? null);
  }
  const reminderNow = new Date();
  const awake = candidates.filter((r) => !HL.inQuietHours(HL.localTime(reminderNow, tzByUser.get(r.user_id) ?? null).minutes));
  const quietSkipped = candidates.length - awake.length;
  const plan = awake.map((r) => {
    const variant = reminderVariant(r.user_id);
    const coach = coachLabelFrom(r.coach_name);
    const has_staff = withStaff.has(r.user_id);
    const copy = (has_staff ? REMINDER_COPY : NO_STAFF_REMINDER_COPY)[r.day][variant](coach);
    let title = HL.stripEmoji(copy.title);
    if (title.startsWith("Coach ") && title.length > 38) title = title.replace(/^Coach [^,]+,/, "Coach,");
    return { user_id: r.user_id, day: r.day, variant, has_staff, ...copy,
      title: HL.withTitleEmoji(title, "🏈"), body: HL.stripEmoji(copy.body) };
  });
  if (dryRun) return json({ dry_run: true, quiet_skipped: quietSkipped, due: plan.map((p: { user_id: string; day: number; variant: string; title: string; body: string; has_staff: boolean }) => ({ ...p, user_id: p.user_id.slice(0, 8) })) });
  const out: unknown[] = [];
  for (const p of plan) {
    // Claim first (unique user_id+day) so a coach never gets the same day's reminder twice.
    const { error: claimErr } = await admin.from("push_reminder_log").insert({ user_id: p.user_id, day: p.day, variant: p.variant, has_staff: p.has_staff, title: p.title, body: p.body });
    if (claimErr) continue;
    const res = await sendToUsers([p.user_id], {
      title: p.title, body: p.body,
      data: { kind: "reminder", pk: "reminder", pv: p.variant, pd: String(p.day), variant: p.variant, day: p.day,
        has_staff: p.has_staff, phs: p.has_staff ? "1" : "0",
        url: `playsave://playbook?pk=reminder&pv=${p.variant}&pd=${p.day}&phs=${p.has_staff ? "1" : "0"}` },
    });
    await admin.from("push_reminder_log").update({ delivered: res.sent, failed: res.failed }).eq("user_id", p.user_id).eq("day", p.day);
    console.log(JSON.stringify({ event: "return_reminder_sent", day: p.day, variant: p.variant, has_staff: p.has_staff, delivered: res.sent, failed: res.failed }));
    await admin.from("notification_prefs").upsert({ user_id: p.user_id, last_any_push_at: new Date().toISOString() }, { onConflict: "user_id" });
    out.push({ user_id: p.user_id.slice(0, 8), day: p.day, variant: p.variant, has_staff: p.has_staff, ...res });
  }
  return json({ sent: out.length, results: out });
}


// ─── PLA-66 v2 DRAFT: playbook + staff pushes (A/B wording N1 / N2) ─────────────
// Will, Dec 28 1:07 PM: notifications should be about coaches and plays (the Playbook and staff),
// not the feed. Flag key "playsave-staff-push-copy"; N1 / N2 is a stable hash of the recipient's
// user id, so each coach always gets the same wording style and opens can be compared per variant.
//   staff_play         staff_plays insert            → the other coaches on that staff
//   join_request       staff_join_requests insert    → the staff owner
//   join_approved      request status → approved     → the coach who asked
//   staff_saved_yours  play_likes insert             → staffmates who have that clip saved
// Nothing here sends until 20261228180000_push_staff_events_DRAFT.sql is applied, the
// staff_pushes_enabled switch is turned on, and send-push is deployed — all need Will's OK.
type StaffKind = "staff_play" | "join_request" | "join_approved" | "staff_saved_yours";
type StaffVariant = "N1" | "N2";
const STAFF_FLAG_KEY = "playsave-staff-push-copy";
const STAFF_PLAY_THROTTLE_MS = 60 * 60 * 1000;

function staffVariant(userId: string): StaffVariant {
  let h = 0x811c9dc5;
  const id = STAFF_FLAG_KEY + ":" + userId;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h % 2 === 0 ? "N1" : "N2";
}

/** "Coach Widdon" from a stored coach name; "A coach" when unknown. Never the full name. */
function actorLabel(raw: string | null | undefined): string {
  const c = coachLabelFrom(String(raw ?? ""));
  return c === "Coach" ? "A coach" : c;
}

async function coachNameOf(userId: string, staffId?: string): Promise<string> {
  if (staffId) {
    const { data } = await admin.from("staff_members").select("coach_name").eq("staff_id", staffId).eq("user_id", userId).maybeSingle();
    if (data?.coach_name && data.coach_name !== "Coach") return data.coach_name;
  }
  try {
    const { data: u } = await admin.auth.admin.getUserById(userId);
    const n = String(u?.user?.user_metadata?.coach_name ?? "");
    if (n) return n;
  } catch { /* ignore */ }
  const { data: m } = await admin.from("staff_members").select("coach_name").eq("user_id", userId).limit(1).maybeSingle();
  return m?.coach_name ?? "";
}

function staffOn(p: Record<string, unknown>): boolean {
  if (typeof p.staff === "boolean") return p.staff;
  return p.feed !== false;
}

async function staffPushesOn(): Promise<boolean> {
  const { data } = await admin.from("push_reminder_settings").select("staff_pushes_enabled").maybeSingle();
  return !!data?.staff_pushes_enabled;
}

type StaffMsg = { title: string; body: string };
const clip = (t: string | null | undefined, fallback: string) => (t ?? "").trim().slice(0, 80) || fallback;

async function deliverStaff(kind: StaffKind, recipients: string[], refId: string, actorId: string | null,
  copy: (v: StaffVariant, recipient: string) => StaffMsg | Promise<StaffMsg>, url: string) {
  const pref = await prefsFor(recipients);
  const out: unknown[] = [];
  for (const uid of recipients) {
    if (!staffOn(pref(uid) as Record<string, unknown>)) continue;
    if (kind === "staff_play") {
      const since = new Date(Date.now() - STAFF_PLAY_THROTTLE_MS).toISOString();
      const { data: recent } = await admin.from("push_event_log").select("id").eq("user_id", uid).eq("kind", "staff_play").gte("sent_at", since).limit(1);
      if (recent?.length) continue;
    }
    const variant = staffVariant(uid);
    const raw = await copy(variant, uid);
    const staffEmoji: Record<StaffKind, string> = {
      staff_play: "🔥", join_request: "🤝", join_approved: "✅", staff_saved_yours: "🎯",
    };
    const shortTitles: Record<StaffKind, string> = {
      staff_play: "New play in your staff Playbook", join_request: "New join request",
      join_approved: "Request approved", staff_saved_yours: "A coach saved your play",
    };
    const msg = { ...raw, title: HL.withTitleEmoji(raw.title, staffEmoji[kind], shortTitles[kind]), body: HL.stripEmoji(raw.body) };
    const { data: log } = await admin.from("push_event_log")
      .insert({ user_id: uid, kind, variant, ref_id: refId, actor_id: actorId, title: msg.title, body: msg.body })
      .select("id").maybeSingle();
    const res = await sendToUsers([uid], {
      title: msg.title, body: msg.body,
      data: { kind, pk: kind, pv: variant, variant, flag: STAFF_FLAG_KEY, url: url + (url.includes("?") ? "&" : "?") + "pk=" + kind + "&pv=" + variant },
    });
    if (log?.id) await admin.from("push_event_log").update({ delivered: res.sent, failed: res.failed }).eq("id", log.id);
    out.push({ user_id: uid.slice(0, 8), variant, ...res });
  }
  return json({ kind, recipients: out.length, results: out });
}

async function runStaffEvent(payload: Record<string, unknown>) {
  if (!(await staffPushesOn())) return json({ skipped: "staff_pushes_disabled" });
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();

  if (payload.type === "staff_play" && typeof payload.staff_play_id === "string") {
    const { data: sp } = await admin.from("staff_plays")
      .update({ push_sent_at: new Date().toISOString() })
      .eq("id", payload.staff_play_id).is("push_sent_at", null).gte("staff_added_at", since)
      .select("id, staff_id, saved_by, saved_by_name, title").maybeSingle();
    if (!sp) return json({ skipped: "not_eligible" });
    const { data: staff } = await admin.from("staffs").select("name").eq("id", sp.staff_id).maybeSingle();
    const { data: members } = await admin.from("staff_members").select("user_id").eq("staff_id", sp.staff_id).neq("user_id", sp.saved_by);
    const ids = [...new Set((members ?? []).map((m) => m.user_id))];
    const actor = actorLabel(sp.saved_by_name && sp.saved_by_name !== "Coach" ? sp.saved_by_name : await coachNameOf(sp.saved_by, sp.staff_id));
    const staffName = (staff?.name ?? "").trim() || "staff";
    const play = clip(sp.title, "New play");
    return await deliverStaff("staff_play", ids, sp.id, sp.saved_by, (v) => v === "N1"
      ? { title: actor + " added a play", body: play + " is now in the " + staffName + " Playbook." }
      : { title: "New play in the " + staffName + " Playbook", body: actor + " added " + play + "." },
      "playsave://playbook");
  }

  if ((payload.type === "join_request" || payload.type === "join_approved") && typeof payload.request_id === "string") {
    const approved = payload.type === "join_approved";
    const col = approved ? "push_resolved_sent_at" : "push_sent_at";
    let q = admin.from("staff_join_requests").update({ [col]: new Date().toISOString() }).eq("id", payload.request_id).is(col, null);
    q = approved ? q.eq("status", "approved").gte("resolved_at", since) : q.eq("status", "pending").gte("created_at", since);
    const { data: rq } = await q.select("id, staff_id, user_id, coach_name").maybeSingle();
    if (!rq) return json({ skipped: "not_eligible" });
    const { data: staff } = await admin.from("staffs").select("name, owner_id").eq("id", rq.staff_id).maybeSingle();
    if (!staff) return json({ skipped: "no_staff" });
    const staffName = (staff.name ?? "").trim() || "staff";
    if (!approved) {
      if (staff.owner_id === rq.user_id) return json({ skipped: "self" });
      const actor = actorLabel(rq.coach_name && rq.coach_name !== "Coach" ? rq.coach_name : await coachNameOf(rq.user_id));
      return await deliverStaff("join_request", [staff.owner_id], rq.id, rq.user_id, (v) => v === "N1"
        ? { title: actor + " wants to join your staff", body: "Open PlaySave to approve or decline." }
        : { title: "New join request", body: actor + " asked to join the " + staffName + " staff." },
        "playsave://playbook");
    }
    return await deliverStaff("join_approved", [rq.user_id], rq.id, staff.owner_id, (v) => v === "N1"
      ? { title: "You're on the " + staffName + " staff", body: "Your request was approved. The staff Playbook is ready for you." }
      : { title: "Request approved", body: "You joined the " + staffName + " staff. See the plays your staff saved." },
      "playsave://playbook");
  }

  if (payload.type === "staff_saved_yours" && typeof payload.user_id === "string" && typeof payload.source_url === "string") {
    const { data: like } = await admin.from("play_likes")
      .update({ push_sent_at: new Date().toISOString() })
      .eq("user_id", payload.user_id).eq("source_url", payload.source_url).is("push_sent_at", null).gte("created_at", since)
      .select("user_id, source_url").maybeSingle();
    if (!like) return json({ skipped: "not_eligible" });
    const { data: owners } = await admin.from("plays").select("user_id, title").eq("source_url", like.source_url).neq("user_id", like.user_id);
    if (!owners?.length) return json({ skipped: "no_other_owner" });
    const { data: mine } = await admin.from("staff_members").select("staff_id").eq("user_id", like.user_id);
    const staffIds = (mine ?? []).map((m) => m.staff_id);
    if (!staffIds.length) return json({ skipped: "liker_has_no_staff" });
    const { data: mates } = await admin.from("staff_members").select("user_id, staff_id").in("staff_id", staffIds).neq("user_id", like.user_id);
    const mateIds = new Set((mates ?? []).map((m) => m.user_id));
    const targets = owners.filter((o) => mateIds.has(o.user_id));
    if (!targets.length) return json({ skipped: "no_staffmate_owner" });
    const sharedStaff = (mates ?? []).find((m) => m.user_id === targets[0].user_id)?.staff_id;
    const actor = actorLabel(await coachNameOf(like.user_id, sharedStaff));
    const titleByOwner = new Map(targets.map((o) => [o.user_id, o.title as string | null]));
    return await deliverStaff("staff_saved_yours", [...titleByOwner.keys()], like.source_url, like.user_id, (v, uid) => {
      const play = clip(titleByOwner.get(uid), "your play");
      return v === "N1"
        ? { title: actor + " saved your play", body: play + " is now in " + (actor === "A coach" ? "a staff coach's" : actor + "'s") + " Playbook too." }
        : { title: "A coach on your staff saved your play", body: actor + " saved " + play + "." };
    }, "playsave://playbook");
  }
  return json({ error: "bad staff event" }, 400);
}



/** Rule-based lines for visible feed clips that do not have a cached line yet. No AI key required. */
async function ensureHighlightLines(): Promise<number> {
  const { data: clips, error } = await admin.from("x_feed_clips")
    .select("id, source_url, category_name, post_text")
    .eq("hidden", false)
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error || !clips?.length) return 0;
  const ids = clips.map((c: { id: string }) => c.id);
  const have = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data: existing } = await admin.from("push_highlight_lines").select("clip_id").in("clip_id", ids.slice(i, i + 200));
    for (const row of existing ?? []) have.add(row.clip_id as string);
  }
  const rows = [];
  for (const c of clips) {
    if (have.has(c.id)) continue;
    const facts = factsFor(String(c.post_text ?? ""), (c.category_name as string | null) ?? null);
    const w1 = HL.buildHighlightCopy("W1", facts);
    const w2 = HL.buildHighlightCopy("W2", facts);
    const w3 = HL.buildHighlightCopy("W3", facts, "Coach {last_name}");
    rows.push({
      clip_id: c.id, source_url: c.source_url, category_name: c.category_name, post_text: c.post_text,
      team: facts.team, play_name: facts.play, quality: facts.quality, model: "rules",
      w1_title: w1.title, w1_body: w1.body, w2_title: w2.title, w2_body: w2.body, w3_title: w3.title, w3_body: w3.body,
    });
  }
  if (!rows.length) return 0;
  const { error: insErr } = await admin.from("push_highlight_lines").upsert(rows, { onConflict: "clip_id", ignoreDuplicates: true });
  if (insErr) console.error("highlight lines fallback failed", insErr.message);
  return insErr ? 0 : rows.length;
}

// ─── PLA-67 DRAFT: play highlight pushes (A/B: frequency F1/F2/F3 x wording W1/W2/W3) ──
// Will, Dec 28 (call): several short hype notifications a day from feed plays, each opening that
// exact clip. Logic lives in ../_shared/playHighlights.ts. Sends nothing until the DRAFT migration
// 20261228210000 is applied, send-push is deployed, highlight_pushes_enabled is on and the paused
// cron is resumed — all need Will's OK. dry_run returns the plan and never sends.
async function runPlayHighlights(dryRun: boolean, nowOverride?: string) {
  const { data: settings } = await admin.from("push_reminder_settings").select("highlight_pushes_enabled").maybeSingle();
  if (!settings?.highlight_pushes_enabled && !dryRun) return json({ skipped: "highlights_disabled" });
  const now = dryRun && nowOverride ? new Date(nowOverride) : new Date();

  const { data: coaches, error } = await admin.rpc("push_highlight_coaches");
  if (error) return json({ error: error.message }, 500);
  const ids: string[] = (coaches ?? []).map((c: { user_id: string }) => c.user_id);
  if (!ids.length) return json({ dry_run: dryRun, planned: 0, results: [] });

  try { await ensureHighlightLines(); } catch (e) { console.error("highlight lines fallback failed", e instanceof Error ? e.message : String(e)); }

  const since = new Date(now.getTime() - 36 * 3600 * 1000).toISOString();
  const [{ data: hlog }, { data: elog }, { data: rlog }, { data: saved }, { data: lines }] = await Promise.all([
    admin.from("push_highlight_log").select("user_id, clip_id, local_day, slot_min, sent_at").in("user_id", ids),
    admin.from("push_event_log").select("user_id, sent_at").in("user_id", ids).gte("sent_at", since),
    admin.from("push_reminder_log").select("user_id, sent_at").in("user_id", ids).gte("sent_at", since),
    admin.from("plays").select("user_id, source_url").in("user_id", ids),
    admin.from("push_highlight_lines").select("clip_id, source_url, category_name, team, play_name, quality, w1_title, w1_body, w2_title, w2_body, w3_title, w3_body, approved, x_feed_clips!inner(posted_at, hidden)")
      .eq("approved", true).order("generated_at", { ascending: false }).limit(300),
  ]);
  const clips: HL.HighlightClip[] = (lines ?? [])
    .filter((l: Record<string, unknown>) => !(l.x_feed_clips as { hidden?: boolean } | null)?.hidden)
    .map((l: Record<string, unknown>) => ({
      clipId: l.clip_id as string, sourceUrl: l.source_url as string, category: (l.category_name as string) ?? null,
      postedAt: ((l.x_feed_clips as { posted_at?: string } | null)?.posted_at) ?? new Date(0).toISOString(), quality: Number(l.quality ?? 0),
    }));
  const lineById = new Map((lines ?? []).map((l: Record<string, unknown>) => [l.clip_id as string, l]));

  const plan: Record<string, unknown>[] = [];
  const skips: Record<string, number> = {};
  for (const c of coaches ?? []) {
    const mine = (hlog ?? []).filter((h: { user_id: string }) => h.user_id === c.user_id);
    const sentSlots: Record<string, number[]> = {};
    for (const h of mine) (sentSlots[String(h.local_day)] ??= []).push(Number(h.slot_min));
    const pushesToday = [
      ...mine.map((h: { sent_at: string }) => h.sent_at),
      ...(elog ?? []).filter((e: { user_id: string }) => e.user_id === c.user_id).map((e: { sent_at: string }) => e.sent_at),
      ...(rlog ?? []).filter((e: { user_id: string }) => e.user_id === c.user_id).map((e: { sent_at: string }) => e.sent_at),
    ];
    const state: HL.CoachState = {
      userId: c.user_id, tz: c.tz, hasToken: true, highlightsOn: c.highlights !== false, lastActiveAt: c.last_active_at,
      coachName: c.coach_name, sentSlots, pushesToday,
      pushedClipIds: mine.map((h: { clip_id: string }) => h.clip_id),
      savedSourceUrls: (saved ?? []).filter((s: { user_id: string }) => s.user_id === c.user_id).map((s: { source_url: string }) => s.source_url),
    };
    const arms = HL.assignArms(c.user_id);
    const d = HL.decide(state, now, arms);
    if (!d.send) { skips[d.reason] = (skips[d.reason] ?? 0) + 1; continue; }
    const clip = HL.pickClip(clips, state, now, d.slot);
    if (!clip) { skips.no_clip = (skips.no_clip ?? 0) + 1; continue; }
    const l = lineById.get(clip.clipId) as Record<string, string>;
    const k = d.copy.toLowerCase();
    const facts = { category: (l.category_name as string | null) ?? null, team: (l.team as string | null) ?? null, play: (l.play_name as string | null) ?? null };
    const msg = HL.fillCoach({ title: l[k + "_title"], body: l[k + "_body"] }, c.coach_name, facts, d.copy);
    plan.push({ user_id: c.user_id, slot: d.slot, local_day: d.localDay, freq: d.freq, copy: d.copy, clip_id: clip.clipId, source_url: clip.sourceUrl, ...msg });
  }
  if (dryRun) return json({ dry_run: true, coaches: ids.length, clips_available: clips.length, planned: plan.length, skips,
    plan: plan.map((p) => ({ ...p, user_id: String(p.user_id).slice(0, 8) })) });

  const out: unknown[] = [];
  for (const p of plan) {
    // Claim first: unique (user, clip) and (user, day, slot) stop repeats even if two runs overlap.
    const { data: row, error: claimErr } = await admin.from("push_highlight_log").insert({
      user_id: p.user_id, clip_id: p.clip_id, source_url: p.source_url, freq_arm: p.freq, copy_arm: p.copy,
      local_day: p.local_day, slot_min: p.slot, title: p.title, body: p.body,
    }).select("id").maybeSingle();
    if (claimErr || !row) continue;
    const res = await sendToUsers([p.user_id as string], {
      title: p.title as string, body: p.body as string,
      data: HL.highlightPayload({ clipId: p.clip_id as string, sourceUrl: p.source_url as string }, p.freq as HL.FreqArm, p.copy as HL.CopyArm, String(row.id)),
    });
    await admin.from("push_highlight_log").update({ delivered: res.sent, failed: res.failed }).eq("id", row.id);
    if (res.sent > 0) {
      try {
        const host = Deno.env.get("POSTHOG_HOST") ?? "https://us.i.posthog.com";
        await fetch(host.replace(/\/$/, "") + "/capture/", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            api_key: Deno.env.get("POSTHOG_KEY") ?? "phc_sV4c4RE8hgk5mSfPevgBZnNRyuqBet4PJHxYPDyBn3RA",
            event: "highlight_push_sent",
            properties: {
              distinct_id: p.user_id, flag: HL.HIGHLIGHT_FLAG_KEY,
              variant: HL.variantLabel(p.freq as HL.FreqArm, p.copy as HL.CopyArm),
              freq_arm: p.freq, copy_arm: p.copy, clip_id: p.clip_id, send_id: String(row.id), delivered: res.sent,
            },
          }),
        });
      } catch { /* analytics must not stop sending */ }
    }
    await admin.from("notification_prefs").upsert({ user_id: p.user_id, last_any_push_at: new Date().toISOString() }, { onConflict: "user_id" });
    out.push({ user_id: String(p.user_id).slice(0, 8), variant: HL.variantLabel(p.freq as HL.FreqArm, p.copy as HL.CopyArm), ...res });
  }
  return json({ sent: out.length, skips, results: out });
}


/** Dry-run only: recent staff events and the copy each recipient would get. Never claims, logs, or sends. */
async function previewStaffEvents() {
  const since = new Date(Date.now() - 14 * 24 * 3600 * 1000).toISOString();
  const previews: Record<string, unknown>[] = [];
  const emoji: Record<string, string> = { staff_play: "🔥", join_request: "🤝", join_approved: "✅", staff_saved_yours: "🎯" };
  const short: Record<string, string> = {
    staff_play: "New play in your staff Playbook", join_request: "New join request",
    join_approved: "Request approved", staff_saved_yours: "A coach saved your play",
  };
  const finish = (kind: string, uid: string, raw: { title: string; body: string }) => {
    const variant = staffVariant(uid);
    return {
      user_id: uid.slice(0, 8), variant,
      title: HL.withTitleEmoji(raw.title, emoji[kind], short[kind]),
      body: HL.stripEmoji(raw.body),
    };
  };

  const { data: plays } = await admin.from("staff_plays")
    .select("id, staff_id, saved_by, saved_by_name, title, staff_added_at, created_at")
    .gte("staff_added_at", since).order("staff_added_at", { ascending: false }).limit(8);
  for (const sp of plays ?? []) {
    const { data: staff } = await admin.from("staffs").select("name").eq("id", sp.staff_id).maybeSingle();
    const { data: members } = await admin.from("staff_members").select("user_id").eq("staff_id", sp.staff_id).neq("user_id", sp.saved_by);
    const ids = [...new Set((members ?? []).map((m: { user_id: string }) => m.user_id))];
    const actor = actorLabel(sp.saved_by_name && sp.saved_by_name !== "Coach" ? sp.saved_by_name : await coachNameOf(sp.saved_by, sp.staff_id));
    const staffName = (staff?.name ?? "").trim() || "staff";
    const play = clip(sp.title, "New play");
    const copiedOld = new Date(sp.created_at).getTime() < new Date(sp.staff_added_at).getTime() - 10 * 60 * 1000;
    previews.push({
      kind: "staff_play", staff: staffName, recipients: ids.length, skipped_as_backfill: copiedOld,
      messages: ids.map((uid) => finish("staff_play", uid, staffVariant(uid) === "N1"
        ? { title: actor + " added a play", body: play + " is now in the " + staffName + " Playbook." }
        : { title: "New play in the " + staffName + " Playbook", body: actor + " added " + play + "." })),
    });
  }

  const { data: reqs } = await admin.from("staff_join_requests")
    .select("id, staff_id, user_id, coach_name, status").order("created_at", { ascending: false }).limit(8);
  for (const rq of reqs ?? []) {
    const { data: staff } = await admin.from("staffs").select("name, owner_id").eq("id", rq.staff_id).maybeSingle();
    if (!staff) continue;
    const staffName = (staff.name ?? "").trim() || "staff";
    if (rq.status === "pending" && staff.owner_id !== rq.user_id) {
      const actor = actorLabel(rq.coach_name && rq.coach_name !== "Coach" ? rq.coach_name : await coachNameOf(rq.user_id));
      const uid = staff.owner_id as string;
      previews.push({ kind: "join_request", staff: staffName, recipients: 1, messages: [finish("join_request", uid, staffVariant(uid) === "N1"
        ? { title: actor + " wants to join your staff", body: "Open PlaySave to approve or decline." }
        : { title: "New join request", body: actor + " asked to join the " + staffName + " staff." })] });
    } else if (rq.status === "approved") {
      const uid = rq.user_id as string;
      previews.push({ kind: "join_approved", staff: staffName, recipients: 1, messages: [finish("join_approved", uid, staffVariant(uid) === "N1"
        ? { title: "You're on the " + staffName + " staff", body: "Your request was approved. The staff Playbook is ready for you." }
        : { title: "Request approved", body: "You joined the " + staffName + " staff. See the plays your staff saved." })] });
    }
  }
  return json({ dry_run: true, staff_pushes_enabled: await staffPushesOn(), events: previews.length, previews });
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

  if (payload.type === "play_highlights") {
    // Service role, or the cron secret header (same check as return_reminders).
    const auth = req.headers.get("Authorization") === "Bearer " + serviceKey;
    let cronOk = false;
    const cronHeader = req.headers.get("x-cron-secret") ?? "";
    if (!auth && cronHeader) {
      const { data: secret } = await admin.rpc("x_feed_cron_secret");
      cronOk = !!secret && String(secret) === cronHeader;
    }
    if (!auth && !cronOk) return json({ error: "forbidden" }, 403);
    return await runPlayHighlights(payload.dry_run === true, typeof payload.now === "string" ? payload.now : undefined);
  }

  if (payload.type === "staff_preview") {
    const auth = req.headers.get("Authorization") === "Bearer " + serviceKey;
    let cronOk = false;
    const cronHeader = req.headers.get("x-cron-secret") ?? "";
    if (!auth && cronHeader) {
      const { data: secret } = await admin.rpc("x_feed_cron_secret");
      cronOk = !!secret && String(secret) === cronHeader;
    }
    if (!auth && !cronOk) return json({ error: "forbidden" }, 403);
    return await previewStaffEvents();
  }

  if (["staff_play", "join_request", "join_approved", "staff_saved_yours"].includes(payload.type)) {
    // Called by the DRAFT staff triggers. Safe to call publicly: each event is claimed once
    // (push_sent_at) and must be less than 10 minutes old, same pattern as play_saved.
    return await runStaffEvent(payload);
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

    // v2 (Will, Dec 28): the "New play in the feed" broadcast to every other coach is retired.
    // Staff and playbook events replace it (see runStaffEvent).
    results.feed = { retired: true };
    return json(results);
  }
  return json({ error: "unknown type" }, 400);
});
