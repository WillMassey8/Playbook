/**
 * PLA-63: TikTok-instant 720p feed preloading, sharp poster caching, and
 * across-launch persistence (WebKit / iOS WKWebView safe — no Service Worker
 * media range interception, avoiding WebKit bug 197608).
 *
 * Nothing is re-hosted on PlaySave servers: all bytes live strictly in the
 * browser's on-device Cache API + localStorage.
 */

export type VideoDims = { w: number; h: number; ratio: number };

export type NextOpenClip = {
  id: string;
  sourceUrl: string;
  tweetId: string;
  videoUrl: string;
  posterUrl: string | null;
  videoDims: VideoDims | null;
  fullCached?: boolean;
};

export type NextOpenBundle = {
  savedAt: number;
  seed: number;
  clips: NextOpenClip[];
};

const MEDIA_CACHE = "playsave-media-v1";
const PRELOAD_CACHE = "playsave-preload-v1";
const NEXT_OPEN_CACHE = "playsave-nextopen-v1";
const NEXT_OPEN_KEY = "pb.nextOpen.v1";
const NEXT_OPEN_TTL_MS = 12 * 3600e3;

// Byte-range sizes for 720p H.264 (~200 KB/s):
// ~3s = 600 KB, ~2s = 400 KB.
const RANGE_NEXT_1_BYTES = 614_400;
const RANGE_NEXT_2_BYTES = 409_600;
const RANGE_PREV_1_BYTES = 409_600;

// Full-clip threshold for next-open local blob playback (most 5-14s football
// plays at 720p are 1.5-3.2 MB). Larger clips still cache their first ~3s range.
const NEXT_OPEN_FULL_MAX_BYTES = 3_500_000;

const MAX_PRELOAD_ENTRIES = 16;
const MAX_MEDIA_ENTRIES = 24;

export const NEXT_OPEN_HYDRATED_EVENT = "pb-nextopen-hydrated";

// Synchronous in-memory blob URL maps hydrated from Cache API at boot.
const posterBlobMap = new Map<string, string>();
const videoBlobMap = new Map<string, string>();
const rangeCachedBytes = new Map<string, number>();

const hasCaches = () => typeof window !== "undefined" && typeof caches !== "undefined";

/** Parse WxH dimensions embedded in X MP4 URLs (e.g. /1280x720/ or /720x1280/). */
export function parseVideoDims(url: string | null | undefined): VideoDims | null {
  if (!url) return null;
  const m = url.match(/\/(\d{2,5})x(\d{2,5})\//);
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!w || !h) return null;
  return { w, h, ratio: w / h };
}

/** True when the poster's aspect ratio differs from the video's by > 8% (would jump on swap). */
export function isAspectMismatch(
  posterW: number,
  posterH: number,
  videoW: number,
  videoH: number,
): boolean {
  if (!posterW || !posterH || !videoW || !videoH) return false;
  const pr = posterW / posterH;
  const vr = videoW / videoH;
  return Math.abs(pr - vr) / Math.max(pr, vr) > 0.08;
}

/** Synchronous lookup of a hydrated local blob URL for a poster image. */
export function peekCachedPosterUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  return posterBlobMap.get(url) ?? null;
}

/** Synchronous lookup of a hydrated local blob URL for a persisted next-open 720p clip. */
export function peekCachedVideoUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  return videoBlobMap.get(url) ?? null;
}

function cacheKeyUrl(kind: "poster" | "range" | "full", url: string): string {
  // Same-origin synthetic key avoids Cache API quirks with cross-origin Range requests.
  const base = typeof location !== "undefined" ? location.origin : "https://playbook-pink.vercel.app";
  return `${base}/__pb_cache/${kind}?u=${encodeURIComponent(url)}`;
}

async function trimCache(cacheName: string, maxEntries: number): Promise<void> {
  if (!hasCaches()) return;
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= maxEntries) return;
    const drop = keys.slice(0, keys.length - maxEntries);
    await Promise.all(drop.map(k => cache.delete(k)));
  } catch { /* ignore quota / private mode */ }
}

/** Fetch and store a sharp poster image in Cache API and hydrate a blob URL in RAM. */
export async function cachePosterImage(url: string | null | undefined, signal?: AbortSignal): Promise<string | null> {
  if (!url) return null;
  const existing = posterBlobMap.get(url);
  if (existing) return existing;
  if (!hasCaches()) return null;
  try {
    const cache = await caches.open(MEDIA_CACHE);
    const key = cacheKeyUrl("poster", url);
    let hit = await cache.match(key);
    if (!hit) {
      const res = await fetch(url, {
        mode: "cors",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal,
      });
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      const ct = res.headers.get("content-type") || "image/jpeg";
      hit = new Response(buf, { status: 200, headers: { "Content-Type": ct } });
      await cache.put(key, hit.clone());
      void trimCache(MEDIA_CACHE, MAX_MEDIA_ENTRIES);
    }
    const blob = await hit.blob();
    const blobUrl = URL.createObjectURL(blob);
    posterBlobMap.set(url, blobUrl);
    return blobUrl;
  } catch {
    return null;
  }
}

/** Buffered seconds ahead of currentTime for an active <video>. */
export function bufferedAheadSeconds(v: HTMLVideoElement | null): number {
  if (!v || !v.buffered || v.buffered.length === 0) return 0;
  const t = v.currentTime || 0;
  for (let i = 0; i < v.buffered.length; i++) {
    const start = v.buffered.start(i);
    const end = v.buffered.end(i);
    if (t >= start - 0.1 && t <= end + 0.1) return Math.max(0, end - t);
  }
  return 0;
}

/** True when the active clip is playing smoothly enough to spare bandwidth for preloads. */
export function isActivePlaybackSmooth(v: HTMLVideoElement | null): boolean {
  if (!v || !v.isConnected) return true;
  if (v.readyState < 3) return false;
  const ahead = bufferedAheadSeconds(v);
  if (ahead >= 1.5) return true;
  // Near end of a short clip (already buffered to the end): smooth.
  if (v.duration && isFinite(v.duration) && v.buffered.length > 0) {
    const lastEnd = v.buffered.end(v.buffered.length - 1);
    if (lastEnd >= v.duration - 0.5) return true;
  }
  return false;
}

async function waitForSmoothPlayback(
  getActiveVideo: () => HTMLVideoElement | null,
  signal: AbortSignal,
): Promise<boolean> {
  const deadline = Date.now() + 5000;
  while (!signal.aborted) {
    if (isActivePlaybackSmooth(getActiveVideo())) return true;
    if (Date.now() >= deadline) return false;
    await new Promise<void>(resolve => {
      const t = window.setTimeout(resolve, 200);
      signal.addEventListener("abort", () => { window.clearTimeout(t); resolve(); }, { once: true });
    });
  }
  return false;
}

/** Fetch bytes=0-(targetBytes-1) of a 720p MP4 into Cache API (wrapped as 200 so Cache.put succeeds). */
async function fetchRangeToCache(
  url: string,
  targetBytes: number,
  cacheName: string,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!hasCaches() || !/^https:\/\/video\.twimg\.com\//.test(url)) return false;
  if ((rangeCachedBytes.get(url) ?? 0) >= targetBytes) return true;
  try {
    const cache = await caches.open(cacheName);
    const key = cacheKeyUrl("range", url);
    const existing = await cache.match(key);
    if (existing) {
      const len = Number(existing.headers.get("X-PB-Byte-Length") || 0);
      if (len >= targetBytes) {
        rangeCachedBytes.set(url, len);
        return true;
      }
    }
    const res = await fetch(url, {
      mode: "cors",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      headers: { Range: `bytes=0-${targetBytes - 1}` },
      signal,
    });
    if (!res.ok && res.status !== 206) return false;
    const buf = await res.arrayBuffer();
    if (signal?.aborted) return false;
    const wrapped = new Response(buf, {
      status: 200,
      headers: {
        "Content-Type": "video/mp4",
        "X-PB-Byte-Length": String(buf.byteLength),
        "X-PB-Cached-At": String(Date.now()),
      },
    });
    await cache.put(key, wrapped);
    rangeCachedBytes.set(url, buf.byteLength);
    if (cacheName === PRELOAD_CACHE) void trimCache(PRELOAD_CACHE, MAX_PRELOAD_ENTRIES);
    return true;
  } catch {
    return false;
  }
}

// ─── Step 2: Sequential 720p byte-range preloader ─────────────────────────────
let preloadAbort: AbortController | null = null;

export type PreloadTarget = {
  videoUrl: string | null;
  posterUrl: string | null;
};

/**
 * Cancel any previous preload and sequentially fetch:
 *  - next clip (+1): first ~3s (600 KB) + poster
 *  - next+1 (+2):    first ~2s (400 KB) + poster
 *  - prev (-1):      first ~2s (400 KB) + poster
 * One at a time, paused while the active clip's buffer is low, cancelled on swipe.
 */
export function scheduleFeedBytePreload(
  targets: { next1?: PreloadTarget; next2?: PreloadTarget; prev1?: PreloadTarget },
  getActiveVideo: () => HTMLVideoElement | null,
): void {
  if (preloadAbort) preloadAbort.abort();
  const ctl = new AbortController();
  preloadAbort = ctl;
  const { signal } = ctl;

  const jobs: Array<{ target: PreloadTarget; bytes: number }> = [];
  if (targets.next1) jobs.push({ target: targets.next1, bytes: RANGE_NEXT_1_BYTES });
  if (targets.next2) jobs.push({ target: targets.next2, bytes: RANGE_NEXT_2_BYTES });
  if (targets.prev1) jobs.push({ target: targets.prev1, bytes: RANGE_PREV_1_BYTES });
  if (!jobs.length) return;

  void (async () => {
    for (const job of jobs) {
      if (signal.aborted) return;
      const smooth = await waitForSmoothPlayback(getActiveVideo, signal);
      if (!smooth || signal.aborted) return;
      if (job.target.posterUrl) {
        await cachePosterImage(job.target.posterUrl, signal);
      }
      if (signal.aborted) return;
      if (job.target.videoUrl) {
        const stillSmooth = await waitForSmoothPlayback(getActiveVideo, signal);
        if (!stillSmooth || signal.aborted) return;
        await fetchRangeToCache(job.target.videoUrl, job.bytes, PRELOAD_CACHE, signal);
      }
    }
  })();
}

export function cancelFeedBytePreload(): void {
  if (preloadAbort) {
    preloadAbort.abort();
    preloadAbort = null;
  }
}

// ─── Step 3: Persist next-open clips across launches ──────────────────────────

export function readNextOpenBundle(): NextOpenBundle | null {
  try {
    const raw = localStorage.getItem(NEXT_OPEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as NextOpenBundle;
    if (!parsed || !Array.isArray(parsed.clips) || !parsed.clips.length) return null;
    if (!parsed.savedAt || Date.now() - parsed.savedAt > NEXT_OPEN_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearNextOpenBundle(): void {
  try { localStorage.removeItem(NEXT_OPEN_KEY); } catch { /* ignore */ }
}

let hydratePromise: Promise<void> | null = null;

/**
 * Call in main.tsx before React mounts: opens Cache API immediately so the
 * persisted next-open posters and 720p clips become synchronous blob URLs in RAM
 * before (or within milliseconds of) the first FeedCard render.
 */
export function hydrateNextOpenMedia(): Promise<void> {
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    const bundle = readNextOpenBundle();
    if (!bundle || !hasCaches()) return;
    try {
      const [nextCache, mediaCache] = await Promise.all([
        caches.open(NEXT_OPEN_CACHE),
        caches.open(MEDIA_CACHE),
      ]);
      await Promise.all(bundle.clips.map(async clip => {
        if (clip.posterUrl && !posterBlobMap.has(clip.posterUrl)) {
          const pKey = cacheKeyUrl("poster", clip.posterUrl);
          const pHit = (await nextCache.match(pKey)) || (await mediaCache.match(pKey));
          if (pHit) {
            const blob = await pHit.blob();
            posterBlobMap.set(clip.posterUrl, URL.createObjectURL(blob));
          }
        }
        if (clip.videoUrl && !videoBlobMap.has(clip.videoUrl)) {
          const fKey = cacheKeyUrl("full", clip.videoUrl);
          const fHit = await nextCache.match(fKey);
          if (fHit) {
            const blob = await fHit.blob();
            if (blob.size > 50_000) {
              videoBlobMap.set(clip.videoUrl, URL.createObjectURL(blob));
            }
          }
        }
      }));
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(NEXT_OPEN_HYDRATED_EVENT));
      }
    } catch { /* Cache API unavailable */ }
  })();
  return hydratePromise;
}

let persistInFlight = false;

/**
 * Persist the freshly-chosen next-open order (up to 3 clips) + their posters
 * and 720p bytes to Cache API + localStorage. Safe to call on visibilitychange
 * (hidden), pagehide, or opportunistically after the active clip is smooth.
 */
export async function persistNextOpenBundle(seed: number, clips: NextOpenClip[]): Promise<void> {
  const picked = clips.slice(0, 3);
  if (!picked.length) return;
  const bundle: NextOpenBundle = {
    savedAt: Date.now(),
    seed,
    clips: picked,
  };
  // Write manifest synchronously first so even an immediate tab close records the fresh order.
  try {
    localStorage.setItem(NEXT_OPEN_KEY, JSON.stringify(bundle));
  } catch { /* storage full */ }

  if (!hasCaches() || persistInFlight) return;
  persistInFlight = true;
  try {
    const cache = await caches.open(NEXT_OPEN_CACHE);
    const keepKeys = new Set<string>();
    const updatedClips: NextOpenClip[] = [];

    // 1) Cache all 3 sharp posters FIRST in parallel (~200-400ms even on 4G)
    //    so reopen always has an instant local poster even if iOS suspends early.
    await Promise.all(picked.map(async clip => {
      if (!clip.posterUrl) return;
      const pKey = cacheKeyUrl("poster", clip.posterUrl);
      keepKeys.add(pKey);
      const existingP = await cache.match(pKey);
      if (!existingP) {
        try {
          const pr = await fetch(clip.posterUrl, { mode: "cors", credentials: "omit", referrerPolicy: "no-referrer" });
          if (pr.ok) {
            const pBuf = await pr.arrayBuffer();
            await cache.put(pKey, new Response(pBuf, {
              status: 200,
              headers: { "Content-Type": pr.headers.get("content-type") || "image/jpeg" },
            }));
          }
        } catch { /* ignore */ }
      }
    }));

    for (const clip of picked) {
      let fullCached = Boolean(clip.fullCached);
      // 2) Cache 720p video: full clip if <= 3.5 MB (enables instant local blob playback
      //    on cold reopen with zero SW bug 197608), otherwise first ~3s (600 KB) range.
      if (clip.videoUrl && /^https:\/\/video\.twimg\.com\//.test(clip.videoUrl)) {
        const fKey = cacheKeyUrl("full", clip.videoUrl);
        const rKey = cacheKeyUrl("range", clip.videoUrl);
        const existingF = await cache.match(fKey);
        if (existingF) {
          keepKeys.add(fKey);
          fullCached = true;
        } else {
          let totalLen = 0;
          try {
            const hr = await fetch(clip.videoUrl, { method: "HEAD", mode: "cors", credentials: "omit", referrerPolicy: "no-referrer" });
            if (hr.ok) totalLen = Number(hr.headers.get("content-length") || 0);
          } catch { /* fallback to range */ }

          if (totalLen > 0 && totalLen <= NEXT_OPEN_FULL_MAX_BYTES) {
            try {
              const vr = await fetch(clip.videoUrl, { mode: "cors", credentials: "omit", referrerPolicy: "no-referrer" });
              if (vr.ok) {
                const vBuf = await vr.arrayBuffer();
                await cache.put(fKey, new Response(vBuf, {
                  status: 200,
                  headers: { "Content-Type": "video/mp4", "X-PB-Byte-Length": String(vBuf.byteLength) },
                }));
                keepKeys.add(fKey);
                fullCached = true;
              }
            } catch { /* fallback to range below */ }
          }

          if (!fullCached) {
            await fetchRangeToCache(clip.videoUrl, RANGE_NEXT_1_BYTES, NEXT_OPEN_CACHE);
            keepKeys.add(rKey);
          }
        }
      }
      updatedClips.push({ ...clip, fullCached });
    }

    // Update manifest with fullCached flags
    try {
      localStorage.setItem(NEXT_OPEN_KEY, JSON.stringify({ ...bundle, clips: updatedClips }));
    } catch { /* ignore */ }

    // Evict old next-open entries
    const allKeys = await cache.keys();
    await Promise.all(allKeys.filter(k => !keepKeys.has(k.url)).map(k => cache.delete(k)));
  } catch { /* ignore */ } finally {
    persistInFlight = false;
  }
}
