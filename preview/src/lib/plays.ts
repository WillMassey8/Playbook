import { supabase } from "./supabase";
import { canonicalizeSourceUrl } from "./urls";
import { awaitEntitlementSync, isFreeLimitBody, announceFreeLimit, FREE_SAVED_EVENT } from "./freeLimit";

/** Coach-facing copy for a failed ingest. Hide raw supabase / HTTP errors. */
export function saveErrorMessage(error?: string | null): string {
  const raw = (error ?? "").trim();
  if (!raw) return "Couldn't save — try again.";
  if (raw === "free_limit_reached") return "You've used your free saves and shares";
  if (/^not signed in$/i.test(raw)) return "Not signed in";
  if (/already (saved|exists)|duplicate/i.test(raw)) return raw;
  if (/edge function|non-2xx|functions\/v1|failed to fetch|network error|internal server|status code/i.test(raw)) {
    return "Couldn't save — try again.";
  }
  if (raw.length > 120) return "Couldn't save — try again.";
  return raw;
}

/** Persist a shared URL to the logged-in user's plays table via edge function. */
export async function ingestPlayToAccount(
  sourceUrl: string,
  categoryId?: string | null,
  title?: string | null,
  categoryName?: string | null,
  opts?: { source?: "save" | "pending-share" },
): Promise<{ ok: boolean; error?: string; limitReached?: boolean; play?: Record<string, unknown> }> {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) {
    return { ok: false, error: "Not signed in" };
  }

  let normalized = sourceUrl;
  try { normalized = canonicalizeSourceUrl(sourceUrl); } catch { /* keep raw */ }
  const body: Record<string, unknown> = { source_url: normalized };
  if (categoryId) body.category_id = categoryId;
  if (categoryName) body.category_name = categoryName;
  if (title) body.title = title;

  await awaitEntitlementSync();
  const { data, error } = await supabase.functions.invoke("ingest-shared-url", { body });
  if (error) {
    // 402 free_limit_reached → the app shows the limit paywall instead of an error.
    let errBody: unknown = data;
    const ctx = (error as { context?: unknown }).context;
    if (!isFreeLimitBody(errBody) && ctx && typeof (ctx as Response).clone === "function") {
      try { errBody = await (ctx as Response).clone().json(); } catch { /* not JSON */ }
    }
    if (isFreeLimitBody(errBody)) {
      announceFreeLimit(opts?.source ?? "save", normalized);
      return { ok: false, error: "free_limit_reached", limitReached: true };
    }
    return { ok: false, error: error.message };
  }
  if (isFreeLimitBody(data)) {
    announceFreeLimit(opts?.source ?? "save", normalized);
    return { ok: false, error: "free_limit_reached", limitReached: true };
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(FREE_SAVED_EVENT));
  if (data && typeof data === "object" && "error" in data && (data as { error?: string }).error) {
    return { ok: false, error: String((data as { error: string }).error) };
  }
  return { ok: true, play: (data as { play?: Record<string, unknown> })?.play };
}

export type RemotePlayRow = {
  id: string;
  source_url: string;
  title: string | null;
  category_id: string | null;
  source_platform: string | null;
  embed_url: string | null;
  thumbnail_url: string | null;
  created_at: string;
};

/** Load the signed-in user's plays from Supabase (durable across devices). */
export async function fetchRemotePlays(): Promise<RemotePlayRow[]> {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) return [];

  const { data, error } = await supabase
    .from("plays")
    .select("id, source_url, title, category_id, source_platform, embed_url, thumbnail_url, created_at")
    .order("created_at", { ascending: false });

  if (error || !data) return [];
  return data as RemotePlayRow[];
}

export type RemoteCategoryRow = {
  id: string;
  name: string;
  parent_id: string | null;
  slug: string;
};

export async function fetchRemoteCategories(): Promise<RemoteCategoryRow[]> {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) return [];
  const { data, error } = await supabase
    .from("categories")
    .select("id, name, parent_id, slug")
    .order("sort_order", { ascending: true });
  if (error || !data) return [];
  return data as RemoteCategoryRow[];
}

export type FeedPlayRow = {
  id: string;
  source_url: string;
  source_platform: string | null;
  title: string | null;
  thumbnail_url: string | null;
  embed_url: string | null;
  category_name: string | null;
  created_at: string;
  /** "share" = a coach saved it; "x_auto" = pulled from an approved X account (PLA-36). */
  source_kind?: "share" | "x_auto" | null;
  /** PLA-37 feed_pool extras: X account (auto clips), coach saves and likes. */
  account_handle?: string | null;
  saves?: number | null;
  likes?: number | null;
};

const FEED_POOL_CACHE_KEY = "pb.feedPoolCache.v1";
const FEED_POOL_CACHE_TTL_MS = 12 * 3600e3;
let pendingFeedPool: Promise<FeedPlayRow[]> | null = null;

/** Synchronous read of cached feed rows for instant t=0 first render and offline opens. */
export function readCachedFeedPool(opts?: { allowStale?: boolean }): FeedPlayRow[] {
  try {
    const raw = localStorage.getItem(FEED_POOL_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { t?: number; rows?: FeedPlayRow[] };
    if (!parsed || !Array.isArray(parsed.rows) || !parsed.t) return [];
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    if (!opts?.allowStale && !offline && Date.now() - parsed.t > FEED_POOL_CACHE_TTL_MS) return [];
    return parsed.rows;
  } catch { return []; }
}

/** Save top feed rows locally so the next open (or an offline open) starts playing with zero RPC wait. */
export function writeCachedFeedPool(rows: FeedPlayRow[]): void {
  if (!rows.length) return;
  try {
    localStorage.setItem(FEED_POOL_CACHE_KEY, JSON.stringify({ t: Date.now(), rows: rows.slice(0, 120) }));
  } catch { /* storage full or private mode */ }
}

async function fetchGlobalFeedRaw(limit = 1000): Promise<FeedPlayRow[]> {
  // PLA-52: feed_pool & feed_plays are public (zero PII) so logged-out coaches can watch the live feed.
  // PLA-37: the whole candidate pool (the app ranks it per coach); older servers fall back.
  try {
    const pool = await supabase.rpc("feed_pool", { max_rows: limit });
    if (!pool.error && Array.isArray(pool.data) && pool.data.length) {
      const rows = pool.data as FeedPlayRow[];
      writeCachedFeedPool(rows);
      return rows;
    }
    const { data, error } = await supabase.rpc("feed_plays", { max_rows: Math.min(limit, 200) });
    if (!error && Array.isArray(data) && data.length) {
      const rows = data as FeedPlayRow[];
      writeCachedFeedPool(rows);
      return rows;
    }
  } catch { /* network/offline failure — fall back to cached feed */ }
  return readCachedFeedPool({ allowStale: true });
}

/** Kick off feed_pool before React mounts so cold opens don't wait for mount. */
export function warmFeedPool(limit = 1000): void {
  if (!pendingFeedPool) {
    pendingFeedPool = fetchGlobalFeedRaw(limit).finally(() => { pendingFeedPool = null; });
  }
}

/** Shared feed: every coach's saved clips (de-duped, no user ids). */
export async function fetchGlobalFeed(limit = 100): Promise<FeedPlayRow[]> {
  if (pendingFeedPool) return pendingFeedPool;
  return fetchGlobalFeedRaw(limit);
}

/** Update the signed-in coach's play category by canonical source URL. */
export async function updatePlayCategoryInAccount(
  sourceUrl: string,
  categoryName: string,
): Promise<{ ok: boolean; error?: string }> {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) return { ok: false, error: "Not signed in" };

  let normalized = sourceUrl;
  try { normalized = canonicalizeSourceUrl(sourceUrl); } catch { /* keep raw */ }

  const cats = await fetchRemoteCategories();
  const cat = cats.find(c => c.name.toLowerCase() === categoryName.trim().toLowerCase());
  // A category made in the app (inline create) may not exist on the server
  // yet: the ingest function matches-or-creates it by name and re-files the row.
  if (!cat && categoryName.trim()) {
    const res = await ingestPlayToAccount(normalized, null, null, categoryName.trim());
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  }

  const patch = { category_id: cat?.id ?? null, updated_at: new Date().toISOString() };
  const urls = normalized === sourceUrl ? [normalized] : [normalized, sourceUrl];
  const { error } = await supabase
    .from("plays")
    .update(patch)
    .in("source_url", urls);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/** Delete the signed-in coach's play row. Does not unlike the clip. */
export async function deletePlayFromAccount(
  sourceUrl: string,
): Promise<{ ok: boolean; error?: string }> {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) return { ok: false, error: "Not signed in" };

  let normalized = sourceUrl;
  try { normalized = canonicalizeSourceUrl(sourceUrl); } catch { /* keep raw */ }

  const { error } = await supabase
    .from("plays")
    .delete()
    .in("source_url", normalized === sourceUrl ? [sourceUrl] : [normalized, sourceUrl]);

  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
