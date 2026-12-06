export type SearchableCategory = { id: string; name: string; parentId: string | null };
export type SearchablePlay = {
  id: string;
  title: string;
  platform: string;
  sourceUrl: string;
  savedAt: string | null;
  categoryId: string;
  notes?: string | null;
};

const PLATFORM_ALIASES: Record<string, string> = {
  twitter: "twitter x tweet",
  instagram: "instagram ig insta",
  tiktok: "tiktok",
  facebook: "facebook fb",
};

/** Client-side search over a coach's own clips. */
export function searchPlays<T extends SearchablePlay>(
  plays: T[],
  query: string,
  categories: SearchableCategory[],
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return plays;
  const tokens = q.split(/\s+/).filter(Boolean);
  const byId = new Map(categories.map(c => [c.id, c]));
  return plays.filter(p => {
    const cat = byId.get(p.categoryId);
    const parent = cat?.parentId ? byId.get(cat.parentId) : undefined;
    const hay = [
      p.title,
      p.notes ?? "",
      p.savedAt ?? "",
      cat?.name ?? "",
      parent?.name ?? "",
      p.platform,
      PLATFORM_ALIASES[p.platform] ?? "",
    ].join(" ").toLowerCase();
    return tokens.every(t => hay.includes(t));
  });
}
