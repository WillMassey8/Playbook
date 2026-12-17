/**
 * PLA-36 x-feed-pull: fills the global feed with play clips from curated X accounts.
 *
 * Gating (both must hold before anything reaches the live feed):
 *   - x_source_accounts.approved = true for the account
 *   - x_feed_settings.enabled = true (starts OFF)
 * A dry run ({"dry_run": true}) never writes clips; {"candidates": true} also reads
 * accounts that are not approved yet, for review.
 *
 * Videos are never downloaded or stored: a row is the post URL plus a category.
 * The app resolves and streams the MP4 from video.twimg.com exactly as it does for
 * coach shares.
 *
 * X access, first that works:
 *   1. X API v2 recent search with X_BEARER_TOKEN (edge function secret), batched
 *      "from:a OR from:b ... has:videos -is:reply -is:retweet".
 *   2. mode "ingest": a trusted caller POSTs posts it already read from X.
 *   3. syndication timeline (no key; often rate-limited / stale) as a last resort.
 * Auth: header x-cron-secret must match vault secret x_feed_cron_secret.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { categorize, isFootballPlayClip, nonPlayReason } from "./classify.ts";

type Post = {
  id: string;
  handle: string;
  text: string;
  created_at: string;
  has_video: boolean;
  is_reply: boolean;
  is_retweet: boolean;
  is_quote_without_media?: boolean;
  // PLA-37: added by the box enrichment step (public syndication metadata + poster-frame colors).
  duration_ms?: number | null;
  thumb?: { green: number; white: number; turf: number; top3: number; ar: number } | null;
  enriched?: boolean;
};

type Account = { handle: string; x_user_id: string | null; approved: boolean; last_seen_id: string | null };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

function idGreater(a: string, b: string | null): boolean {
  if (!b) return true;
  try { return BigInt(a) > BigInt(b); } catch { return a > b; }
}

// ── X API v2 (bearer) ───────────────────────────────────────────────────────
async function fetchViaXApi(accounts: Account[], bearer: string, sinceIso: string): Promise<{ posts: Post[]; calls: number; errors: string[] }> {
  const posts: Post[] = [];
  const errors: string[] = [];
  let calls = 0;
  // Pack handles into queries under 512 chars (the recent-search limit on lower tiers).
  const suffix = " has:videos -is:reply -is:retweet";
  const groups: string[][] = [];
  let cur: string[] = [];
  for (const a of accounts) {
    const next = [...cur, a.handle];
    const q = "(" + next.map((h) => "from:" + h).join(" OR ") + ")" + suffix;
    if (q.length > 500 && cur.length) { groups.push(cur); cur = [a.handle]; } else cur = next;
  }
  if (cur.length) groups.push(cur);
  for (const g of groups) {
    const query = "(" + g.map((h) => "from:" + h).join(" OR ") + ")" + suffix;
    let token: string | undefined;
    let pages = 0;
    do {
      const u = new URL("https://api.x.com/2/tweets/search/recent");
      u.searchParams.set("query", query);
      u.searchParams.set("max_results", "100");
      u.searchParams.set("start_time", sinceIso);
      u.searchParams.set("tweet.fields", "created_at,text,note_tweet,referenced_tweets,attachments,author_id");
      u.searchParams.set("expansions", "attachments.media_keys,author_id");
      u.searchParams.set("media.fields", "type");
      u.searchParams.set("user.fields", "username");
      if (token) u.searchParams.set("next_token", token);
      calls++;
      const r = await fetch(u, { headers: { Authorization: "Bearer " + bearer } });
      if (!r.ok) { errors.push("x_api " + r.status + " " + (await r.text()).slice(0, 160)); break; }
      const body = await r.json();
      const media = new Map<string, string>((body.includes?.media ?? []).map((m: { media_key: string; type: string }) => [m.media_key, m.type]));
      const users = new Map<string, string>((body.includes?.users ?? []).map((x: { id: string; username: string }) => [x.id, x.username]));
      for (const t of body.data ?? []) {
        const refs: Array<{ type: string }> = t.referenced_tweets ?? [];
        const keys: string[] = t.attachments?.media_keys ?? [];
        posts.push({
          id: t.id,
          handle: users.get(t.author_id) ?? "",
          text: t.note_tweet?.text ?? t.text ?? "",
          created_at: t.created_at,
          has_video: keys.some((k) => media.get(k) === "video"),
          is_reply: refs.some((x) => x.type === "replied_to"),
          is_retweet: refs.some((x) => x.type === "retweeted"),
          is_quote_without_media: refs.some((x) => x.type === "quoted") && keys.length === 0,
        });
      }
      token = body.meta?.next_token;
      pages++;
    } while (token && pages < 3);
  }
  return { posts, calls, errors };
}

// ── Syndication timeline (no key) ───────────────────────────────────────────
async function fetchViaSyndication(accounts: Account[]): Promise<{ posts: Post[]; calls: number; errors: string[] }> {
  const posts: Post[] = [];
  const errors: string[] = [];
  let calls = 0;
  for (const a of accounts) {
    calls++;
    const r = await fetch("https://syndication.twitter.com/srv/timeline-profile/screen-name/" + encodeURIComponent(a.handle), {
      headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15", Accept: "text/html" },
    });
    if (!r.ok) { errors.push("syndication " + a.handle + " " + r.status); if (r.status === 429) break; continue; }
    const html = await r.text();
    const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
    if (!m) { errors.push("syndication " + a.handle + " no data"); continue; }
    let entries: Array<{ type?: string; content?: { tweet?: Record<string, unknown> } }> = [];
    try { entries = JSON.parse(m[1])?.props?.pageProps?.timeline?.entries ?? []; } catch { errors.push("syndication " + a.handle + " parse"); continue; }
    for (const e of entries) {
      const t = e.content?.tweet as Record<string, any> | undefined;
      if (!t?.id_str) continue;
      const media: Array<{ type?: string }> = t.extended_entities?.media ?? t.entities?.media ?? [];
      posts.push({
        id: String(t.id_str),
        handle: String(t.user?.screen_name ?? a.handle),
        text: String(t.full_text ?? t.text ?? ""),
        created_at: new Date(String(t.created_at)).toISOString(),
        has_video: media.some((x) => x.type === "video"),
        is_reply: Boolean(t.in_reply_to_status_id_str),
        is_retweet: Boolean(t.retweeted_status),
        is_quote_without_media: Boolean(t.is_quote_status) && media.length === 0,
      });
    }
  }
  return { posts, calls, errors };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  const { data: secret } = await admin.rpc("x_feed_cron_secret");
  if (!timingSafeEqual(req.headers.get("x-cron-secret") ?? "", String(secret ?? ""))) return json({ error: "Unauthorized" }, 401);

  const body = await req.json().catch(() => ({})) as {
    dry_run?: boolean; candidates?: boolean; mode?: "auto" | "x_api" | "syndication" | "ingest" | "probe" | "handles";
    posts?: Post[]; handles?: string[]; sample?: number;
  };
  const dryRun = body.dry_run !== false; // default to dry run unless explicitly false
  const mode = body.mode ?? "auto";

  const { data: settings } = await admin.from("x_feed_settings").select("*").eq("id", 1).single();
  if (mode === "handles") {
    // For the box routine (reads X with the x MCP tools): the approved handles + the newest tweet id already seen.
    const { data: hs } = await admin.from("x_source_accounts").select("handle, last_seen_id, last_pulled_at").eq("approved", true).eq("active", true).order("handle");
    let newest: string | null = null;
    for (const h of hs ?? []) if (h.last_seen_id && idGreater(h.last_seen_id, newest)) newest = h.last_seen_id;
    return json({ ok: true, enabled: Boolean(settings?.enabled), handles: (hs ?? []).map((h) => h.handle), newest_seen_id: newest, last_pulled_at: (hs ?? []).map((h) => h.last_pulled_at).filter(Boolean).sort().pop() ?? null });
  }
  const enabled = Boolean(settings?.enabled);
  if (!dryRun && !enabled) return json({ ok: true, skipped: "disabled (x_feed_settings.enabled = false)" });

  let q = admin.from("x_source_accounts").select("handle, x_user_id, approved, last_seen_id").eq("active", true);
  if (!(dryRun && body.candidates)) q = q.eq("approved", true);
  if (body.handles?.length) q = q.in("handle", body.handles);
  const { data: accRows, error: accErr } = await q;
  if (accErr) return json({ error: accErr.message }, 500);
  const accounts = (accRows ?? []) as Account[];
  if (!accounts.length) return json({ ok: true, skipped: "no eligible accounts", dry_run: dryRun });
  const byHandle = new Map(accounts.map((a) => [a.handle.toLowerCase(), a]));

  const maxAgeDays = Number(settings?.max_age_days ?? 21);
  const sinceIso = new Date(Date.now() - maxAgeDays * 864e5).toISOString();
  const bearer = Deno.env.get("X_BEARER_TOKEN") ?? "";

  if (mode === "probe") {
    const s = await fetchViaSyndication(accounts.slice(0, body.sample ?? 2));
    return json({ ok: true, has_bearer: Boolean(bearer), syndication: { calls: s.calls, posts: s.posts.length, errors: s.errors, newest: s.posts.map((p) => p.created_at).sort().slice(-3) } });
  }
  const { data: run } = await admin.from("x_feed_runs").insert({ dry_run: dryRun, source: mode, accounts: accounts.length }).select("id").single();

  let fetched: { posts: Post[]; calls: number; errors: string[] };
  let source: string = mode;
  if (mode === "ingest") {
    fetched = { posts: body.posts ?? [], calls: 0, errors: [] };
  } else if ((mode === "auto" || mode === "x_api") && bearer) {
    source = "x_api"; fetched = await fetchViaXApi(accounts, bearer, sinceIso);
  } else if (mode === "x_api") {
    return json({ error: "X_BEARER_TOKEN is not set" }, 400);
  } else if (mode === "auto") {
    // No X API token and not an ingest push: do nothing (the syndication feed is rate limited and
    // would only log 429s). The box routine pushes posts with mode "ingest".
    if (run?.id) await admin.from("x_feed_runs").delete().eq("id", run.id);
    return json({ ok: true, skipped: "no X_BEARER_TOKEN; clips arrive via mode=ingest" });
  } else {
    source = "syndication"; fetched = await fetchViaSyndication(accounts);
  }

  // Filter
  const reasons: Record<string, number> = {};
  const skip = (r: string) => { reasons[r] = (reasons[r] ?? 0) + 1; };
  const seenIds = new Set<string>();
  const candidates: Array<Post & { category: string | null; source_url: string }> = [];
  for (const p of fetched.posts) {
    const acc = byHandle.get((p.handle || "").toLowerCase());
    if (!acc) { skip("unknown_account"); continue; }
    if (seenIds.has(p.id)) { skip("duplicate_in_batch"); continue; }
    seenIds.add(p.id);
    if (p.is_retweet) { skip("retweet"); continue; }
    if (p.is_reply) { skip("reply"); continue; }
    if (!p.has_video) { skip("no_video"); continue; }
    if (p.is_quote_without_media) { skip("quote_no_media"); continue; }
    if (Date.parse(p.created_at) < Date.parse(sinceIso)) { skip("too_old"); continue; }
    if (!isFootballPlayClip(p.text)) { skip("not_football_play"); continue; }
    // PLA-37 (Will, Dec 14): only real play clips. Ingested posts must carry media metadata; without it we
    // cannot check duration / poster frame, so drop (strict: when unsure, drop).
    if (mode === "ingest" && p.enriched !== true) { skip("no_media_metadata"); continue; }
    const np = nonPlayReason(p.text, { duration_ms: p.duration_ms ?? null, thumb: p.thumb ?? null, handle: p.handle });
    if (np) { skip("non_play_" + np); continue; }
    const cat = categorize(p.text);
    candidates.push({ ...p, handle: acc.handle, category: cat?.name ?? null, source_url: "https://x.com/" + acc.handle + "/status/" + p.id });
  }

  // De-dupe against what is already stored (auto clips and coach shares).
  const urls = candidates.map((c) => c.source_url);
  const existing = new Set<string>();
  for (let i = 0; i < urls.length; i += 200) {
    const chunk = urls.slice(i, i + 200);
    const ids = candidates.slice(i, i + 200).map((c) => c.id);
    const [{ data: a }, { data: b }] = await Promise.all([
      admin.from("x_feed_clips").select("tweet_id").in("tweet_id", ids),
      admin.from("plays").select("source_url").in("source_url", chunk),
    ]);
    for (const r of a ?? []) existing.add("t:" + r.tweet_id);
    for (const r of b ?? []) existing.add("u:" + r.source_url);
  }
  const perAccount = new Map<string, number>();
  const maxPer = Number(settings?.max_new_per_account ?? 6);
  const fresh = candidates
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .filter((c) => {
      if (existing.has("t:" + c.id) || existing.has("u:" + c.source_url)) { skip("already_in_feed"); return false; }
      const n = perAccount.get(c.handle) ?? 0;
      if (n >= maxPer) { skip("per_account_cap"); return false; }
      perAccount.set(c.handle, n + 1);
      return true;
    });

  let inserted = 0;
  if (!dryRun && fresh.length) {
    const { error, count } = await admin.from("x_feed_clips").upsert(
      fresh.map((c) => ({ tweet_id: c.id, source_url: c.source_url, account_handle: c.handle, category_name: c.category, post_text: c.text.slice(0, 2000), posted_at: c.created_at })),
      { onConflict: "tweet_id", ignoreDuplicates: true, count: "exact" },
    );
    if (error) fetched.errors.push("insert " + error.message);
    inserted = count ?? 0;
    const newest = new Map<string, string>();
    for (const p of fetched.posts) { const a = byHandle.get((p.handle || "").toLowerCase()); if (a && idGreater(p.id, newest.get(a.handle) ?? a.last_seen_id)) newest.set(a.handle, p.id); }
    const now = new Date().toISOString();
    for (const a of accounts) await admin.from("x_source_accounts").update({ last_pulled_at: now, ...(newest.get(a.handle) ? { last_seen_id: newest.get(a.handle) } : {}) }).eq("handle", a.handle);
  }

  const byCategory: Record<string, number> = {};
  for (const c of fresh) byCategory[c.category ?? "General"] = (byCategory[c.category ?? "General"] ?? 0) + 1;
  const summary = {
    ok: true, dry_run: dryRun, enabled, source, accounts: accounts.length, x_calls: fetched.calls,
    fetched: fetched.posts.length, kept: fresh.length, inserted, skipped: reasons, by_category: byCategory,
    errors: fetched.errors.slice(0, 10),
    sample: fresh.slice(0, body.sample ?? 15).map((c) => ({ url: c.source_url, category: c.category ?? "General" })),
  };
  if (run?.id) await admin.from("x_feed_runs").update({ finished_at: new Date().toISOString(), source, fetched: fetched.posts.length, kept: fresh.length, inserted, details: { skipped: reasons, by_category: byCategory, errors: summary.errors } }).eq("id", run.id);
  return json(summary);
});
