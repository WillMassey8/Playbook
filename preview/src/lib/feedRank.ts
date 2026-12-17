/**
 * PLA-37 feed ranker (pure, no React). Reels/TikTok-style session ordering for coaches:
 *  1. Tiers: just-added own clips → unseen → seen → starter demo clips.
 *  2. Unseen: weighted random sample (Gumbel-top-k) on recency + engagement + category
 *     affinity + a coach-share boost, seeded per session so every open / refresh differs.
 *  3. Seen: least-recently-seen first (with jitter) so a coach who has seen everything
 *     still gets a fresh-feeling reel.
 *  4. Diversity pass: never the same account inside a 3-clip window, avoid the same
 *     category back-to-back, and a coach share at least every few clips while any remain.
 */
export type FeedKind = "fresh" | "share" | "auto" | "starter";
export type RankMeta = {
  key: string;
  account: string | null;
  category: string;
  kind: FeedKind;
  createdAt: number;
  saves: number;
  likes: number;
};
export type SeenEntry = { t: number; n: number };
export type RankOptions = {
  seed: number;
  now?: number;
  /** 0..1 coach affinity for a category id. */
  categoryBoost?: (category: string) => number;
  /** No repeat of an account inside this many clips (default 3). */
  accountGap?: number;
  /** A coach share at least every N clips while unseen shares remain (default 5). */
  shareEvery?: number;
  /** How far ahead the diversity pass may reach (default 40). */
  lookahead?: number;
};

export function newSeed(): number {
  try {
    const a = new Uint32Array(1);
    crypto.getRandomValues(a);
    return a[0] || 1;
  } catch { return (Math.random() * 2 ** 32) >>> 0 || 1; }
}

/** Small, fast, seedable PRNG. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const gumbel = (r: () => number) => -Math.log(-Math.log(Math.min(Math.max(r(), 1e-9), 1 - 1e-9)));
const DAY = 86400000;

type Cand<T> = { item: T; m: RankMeta; tier: number; score: number };

export function rankFeed<T>(items: T[], meta: (t: T) => RankMeta, seen: Map<string, SeenEntry>, opts: RankOptions): T[] {
  const now = opts.now ?? Date.now();
  const rnd = mulberry32(opts.seed);
  const gap = Math.max(1, opts.accountGap ?? 3);
  const shareEvery = Math.max(2, opts.shareEvery ?? 5);
  const look = Math.max(4, opts.lookahead ?? 40);
  const boost = opts.categoryBoost ?? (() => 0);

  const keys = new Set<string>();
  const cands: Cand<T>[] = [];
  for (const item of items) {
    const m = meta(item);
    if (!m.key || keys.has(m.key)) continue;
    keys.add(m.key);
    const s = seen.get(m.key);
    let tier: number;
    let score: number;
    if (m.kind === "starter") {
      tier = 3;
      score = (s ? -(s.t / DAY) : 0) + gumbel(rnd) * 0.5;
    } else if (!s) {
      tier = m.kind === "fresh" ? 0 : 1;
      const ageDays = Math.max(0, (now - m.createdAt) / DAY);
      const recency = Math.exp(-ageDays / 10);                       // ~10-day decay
      const engagement = Math.min(1, Math.log1p(m.saves * 2 + m.likes) / Math.log(10));
      const cat = Math.min(1, Math.max(0, boost(m.category)));
      score = 0.5 * recency + 0.25 * engagement + 0.2 * cat + (m.kind === "share" ? 0.2 : 0)
        + gumbel(rnd) * 0.3;                                           // session randomness
    } else {
      tier = 2;
      score = 0; // set below from how long ago it was seen
    }
    cands.push({ item, m, tier, score });
  }
  // Seen clips: least recently seen first (by rank, so it works whether the gaps are
  // minutes or weeks), fewer views first, plus jitter so it is never the same list.
  const seenC = cands.filter(c => c.tier === 2).sort((a, b) => seen.get(a.m.key)!.t - seen.get(b.m.key)!.t);
  seenC.forEach((c, i) => {
    const oldness = seenC.length > 1 ? 1 - i / (seenC.length - 1) : 1;
    c.score = oldness * 4 - Math.min(seen.get(c.m.key)!.n, 10) * 0.05 + gumbel(rnd) * 0.3;
  });
  cands.sort((a, b) => a.tier - b.tier || b.score - a.score);
  return diversify(cands, gap, shareEvery, look).map(c => c.item);
}

function diversify<T>(list: Cand<T>[], gap: number, shareEvery: number, look: number): Cand<T>[] {
  const out: Cand<T>[] = [];
  const rest = list.slice();
  let sinceShare = 0;
  while (rest.length) {
    const head = rest[0];
    const recentAcc = new Set(out.slice(-gap + 1 || out.length).map(c => c.m.account).filter(Boolean));
    if (gap <= 1) recentAcc.clear();
    const lastCat = out.length ? out[out.length - 1].m.category : null;
    const lim = Math.min(rest.length, look);
    const accountOk = (c: Cand<T>) => !c.m.account || !recentAcc.has(c.m.account);
    let pick = -1;
    // Coach shares stay in the mix: one at least every shareEvery clips (same tier only).
    if (sinceShare >= shareEvery - 1 && head.tier <= 1) {
      for (let i = 0; i < rest.length; i++) {
        const c = rest[i];
        if (c.tier !== head.tier) break;
        if (c.m.kind === "share" && accountOk(c)) { pick = i; break; }
      }
    }
    if (pick < 0) {
      for (let i = 0; i < lim; i++) {
        const c = rest[i];
        if (c.tier !== head.tier) break;
        if (accountOk(c) && c.m.category !== lastCat) { pick = i; break; }
      }
    }
    if (pick < 0) {
      for (let i = 0; i < lim; i++) {
        const c = rest[i];
        if (c.tier !== head.tier) break;
        if (accountOk(c)) { pick = i; break; }
      }
    }
    if (pick < 0) {
      // Same tier is all one account: borrow from the next tier rather than repeat.
      for (let i = 0; i < lim; i++) if (accountOk(rest[i])) { pick = i; break; }
    }
    if (pick < 0) pick = 0;
    const [c] = rest.splice(pick, 1);
    out.push(c);
    sinceShare = c.m.kind === "share" ? 0 : sinceShare + 1;
  }
  return out;
}
