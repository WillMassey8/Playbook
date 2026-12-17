/**
 * PLA-37: which feed clips this coach has already watched. localStorage answers
 * instantly; the signed-in account (feed_views via mark_feed_seen / feed_seen) keeps
 * it across reinstalls and devices. Never blocks the feed.
 */
import { supabase } from "./supabase";
import type { SeenEntry } from "./feedRank";

const KEY = "pb.feedSeen.v1";
const MAX = 4000;
let seen: Map<string, SeenEntry> | null = null;
let pending: { k: string; ms: number; t: number }[] = [];
let saveTimer = 0;
let flushTimer = 0;
let installed = false;

/** Stable key for a clip: "x:<tweet id>" for X posts, else the URL without query/hash. */
export function clipKey(url: string): string {
  if (!url) return "";
  const m = url.match(/(?:twitter\.com|x\.com)\/(?:[\w]+\/)?status(?:es)?\/(\d+)/i);
  if (m) return "x:" + m[1];
  return url.trim().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.|m\.)?/i, "").toLowerCase();
}

function load(): Map<string, SeenEntry> {
  if (seen) return seen;
  seen = new Map();
  try {
    const raw = localStorage.getItem(KEY);
    const o = raw ? (JSON.parse(raw) as Record<string, [number, number]>) : {};
    for (const [k, v] of Object.entries(o)) if (Array.isArray(v)) seen.set(k, { t: Number(v[0]) || 0, n: Number(v[1]) || 1 });
  } catch { /* private mode / corrupt */ }
  return seen;
}

function persistSoon() {
  if (saveTimer) return;
  saveTimer = window.setTimeout(() => {
    saveTimer = 0;
    const m = load();
    let entries = [...m.entries()];
    if (entries.length > MAX) {
      entries.sort((a, b) => b[1].t - a[1].t);
      entries = entries.slice(0, MAX);
      seen = new Map(entries);
    }
    const o: Record<string, [number, number]> = {};
    for (const [k, v] of entries) o[k] = [v.t, v.n];
    try { localStorage.setItem(KEY, JSON.stringify(o)); } catch { /* full */ }
  }, 400);
}

export function getSeen(): Map<string, SeenEntry> { return load(); }

export function markSeen(key: string, watchedMs = 0) {
  if (!key) return;
  const m = load();
  const cur = m.get(key);
  const t = Date.now();
  m.set(key, { t, n: (cur?.n ?? 0) + 1 });
  persistSoon();
  pending.push({ k: key, ms: Math.round(watchedMs), t });
  installFlush();
  if (!flushTimer) flushTimer = window.setTimeout(() => { flushTimer = 0; void flushSeen(); }, 8000);
}

export async function flushSeen() {
  if (!pending.length) return;
  const batch = pending.slice(0, 200);
  pending = pending.slice(200);
  try {
    const { data } = await supabase.auth.getSession();
    if (!data.session) return;
    const { error } = await supabase.rpc("mark_feed_seen", { items: batch });
    if (error) pending = [...batch, ...pending].slice(-600);
  } catch { pending = [...batch, ...pending].slice(-600); }
}

function installFlush() {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void flushSeen(); });
  window.addEventListener("pagehide", () => { void flushSeen(); });
}

/** Merge the account's history (other devices, reinstall). Newest time wins. */
export async function syncSeenFromAccount(): Promise<boolean> {
  try {
    const { data } = await supabase.auth.getSession();
    if (!data.session) return false;
    const { data: rows, error } = await supabase.rpc("feed_seen", { max_rows: 3000 });
    if (error || !Array.isArray(rows)) return false;
    const m = load();
    for (const r of rows as { clip_key: string; last_seen_at: string; views: number }[]) {
      const t = Date.parse(r.last_seen_at) || 0;
      const cur = m.get(r.clip_key);
      if (!cur || cur.t < t) m.set(r.clip_key, { t, n: Math.max(cur?.n ?? 0, r.views || 1) });
    }
    persistSoon();
    return true;
  } catch { return false; }
}
