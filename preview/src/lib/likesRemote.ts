import { supabase } from "./supabase";
import { canonicalizeSourceUrl } from "./urls";

export function canonicalLikeUrl(sourceUrl: string): string {
  try { return canonicalizeSourceUrl(sourceUrl); } catch { return sourceUrl; }
}

/** Batch like counts for feed URLs. Missing / zero counts are omitted. */
export async function fetchLikeCounts(urls: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const unique = [...new Set(urls.map(canonicalLikeUrl).filter(Boolean))];
  if (!unique.length) return out;
  // PLA-52: play_like_counts is aggregate-only (zero PII), readable while logged out.
  const { data, error } = await supabase.rpc("feed_like_counts", { p_urls: unique });
  if (error || !data) return out;
  for (const row of data as { source_url: string; like_count: number }[]) {
    if (row?.source_url && row.like_count > 0) out.set(row.source_url, row.like_count);
  }
  return out;
}

/** Source URLs the signed-in coach has liked (owner-only RLS). */
export async function fetchOwnLikedUrls(): Promise<string[]> {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) return [];
  const { data, error } = await supabase.from("play_likes").select("source_url");
  if (error || !data) return [];
  return (data as { source_url: string }[]).map(r => r.source_url).filter(Boolean);
}

export async function setRemoteLike(
  sourceUrl: string,
  liked: boolean,
): Promise<{ ok: boolean; error?: string }> {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) return { ok: false, error: "Not signed in" };
  const url = canonicalLikeUrl(sourceUrl);
  if (liked) {
    const { error } = await supabase.from("play_likes").upsert(
      { user_id: sessionData.session.user.id, source_url: url },
      // PLA-62: ignore duplicates (ON CONFLICT DO NOTHING). Merging needs an UPDATE policy,
      // which play_likes doesn't have, so re-liking an already liked clip failed with 403.
      { onConflict: "user_id,source_url", ignoreDuplicates: true },
    );
    if (error) return { ok: false, error: error.message };
  } else {
    const { error } = await supabase.from("play_likes").delete().eq("source_url", url);
    if (error) return { ok: false, error: error.message };
  }
  return { ok: true };
}
