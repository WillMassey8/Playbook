/**
 * On-device video cache for PlaySave (PLA-63).
 *
 * Three-tier local playback resolution:
 *   1. Native iOS shell (Build 24+, cap "videoCache"):
 *      Downloads >=720p MP4s into Library/Caches/PlaySaveVideoCache (400 MB LRU)
 *      with NWPathMonitor Wi-Fi vs cellular pacing, served via WKURLSchemeHandler
 *      ("playsave-cache://clip/<key>.mp4") with full HTTP 206 byte-range support.
 *   2. Browser / PWA with active Service Worker:
 *      Stores MP4 blobs in IndexedDB ("playsave-video-cache-v1", ~300 MB LRU),
 *      served via same-origin "/__pb_vcache/<key>.mp4" with HTTP 200/206 byte-range
 *      support in public/sw.js (zero blob: URLs, 100% offline capable).
 *   3. WKWebView without native videoCache and without SW controller (e.g. Build 23):
 *      Stores MP4 blobs in the same IndexedDB and serves LRU-managed blob: URLs.
 *
 * Never re-hosts or uploads social videos to any server — bytes stay strictly on
 * the coach's own device.
 */

import { NativeBridge, shellCan } from "./nativeBridge";

const DB_NAME = "playsave-video-cache-v1";
const DB_VERSION = 1;
const STORE_META = "meta";
const STORE_BLOBS = "blobs";

const DEFAULT_MAX_BYTES = 300 * 1024 * 1024; // 300 MB target cap
const MIN_CAP_BYTES = 60 * 1024 * 1024;      // 60 MB floor
const MAX_CAP_BYTES = 350 * 1024 * 1024;     // 350 MB ceiling
const MIN_CLIP_BYTES = 16 * 1024;            // ignore tiny HTML/error responses
const MAX_CLIP_BYTES = 80 * 1024 * 1024;     // skip absurdly large files
const MAX_BLOB_URLS = 24;

const TWEET_MAP_KEY = "pb.vcache.tweetMap.v1";
const SYNC_KEYS_STORAGE = "pb.vcache.keys.v1";

type MetaEntry = {
  key: string;
  url: string;
  size: number;
  lastAccess: number;
  pinned: boolean;
  createdAt: number;
};

export type PrefetchItem = {
  url: string;
  priority: number;
  pinned?: boolean;
};

export type PrefetchOptions = {
  proxyFor?: (url: string) => string;
  isDirectTwimg?: (url: string) => boolean;
};

/** Deterministic FNV-1a 64-bit hex hash (sync, URL-safe). */
export function cacheKeyForUrl(rawUrl: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < rawUrl.length; i++) {
    const c = rawUrl.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((i & 0xff) << 3);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const a = (h1 >>> 0).toString(16).padStart(8, "0");
  const b = (h2 >>> 0).toString(16).padStart(8, "0");
  return "v1_" + a + b;
}

export function isCachedVideoUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return (
    url.startsWith("playsave-cache://") ||
    url.startsWith("/__pb_vcache/") ||
    url.includes("/__pb_vcache/") ||
    url.startsWith("blob:")
  );
}

// ─── State ────────────────────────────────────────────────────────────────────
const nativeUrlByRaw = new Map<string, string>();
const metaByUrl = new Map<string, MetaEntry>();
const metaByKey = new Map<string, MetaEntry>();
/** Synchronous mirror of url→key persisted in localStorage so t=0 cold boot
 *  (online or offline) renders /__pb_vcache/<key>.mp4 on the very first frame
 *  without waiting ~10ms for IndexedDB to open. Reconciled against IDB in initIndex(). */
const syncKeyByUrl = new Map<string, string>();
try {
  const rawKeys = typeof localStorage !== "undefined" ? localStorage.getItem(SYNC_KEYS_STORAGE) : null;
  if (rawKeys) {
    const parsed = JSON.parse(rawKeys) as Record<string, string>;
    if (parsed && typeof parsed === "object") {
      for (const [u, k] of Object.entries(parsed)) {
        if (typeof u === "string" && typeof k === "string") syncKeyByUrl.set(u, k);
      }
    }
  }
} catch { /* ignore */ }

let syncKeysTimer = 0;
function persistSyncKeys() {
  if (typeof window === "undefined" || syncKeysTimer) return;
  syncKeysTimer = window.setTimeout(() => {
    syncKeysTimer = 0;
    try {
      const obj: Record<string, string> = {};
      for (const [u, k] of syncKeyByUrl) obj[u] = k;
      localStorage.setItem(SYNC_KEYS_STORAGE, JSON.stringify(obj));
    } catch { /* storage full */ }
  }, 300);
}
const blobUrlByUrl = new Map<string, string>();
const blobUrlOrder: string[] = [];
const blobHydrating = new Map<string, Promise<string | null>>();

const listeners = new Map<string, Set<(localUrl: string) => void>>();
const globalListeners = new Set<() => void>();

let dbPromise: Promise<IDBDatabase | null> | null = null;
let indexReadyResolve: (() => void) | null = null;
const indexReadyPromise = new Promise<void>((resolve) => {
  indexReadyResolve = resolve;
});

let totalBytes = 0;
let maxCacheBytes = DEFAULT_MAX_BYTES;
let directFetchBlocked = false;
let activeClipBuffering = false;

// Tweet ID → raw MP4 URL map so offline playback still resolves even if localStorage TTL expired
let tweetUrlMap: Record<string, string> = {};
try {
  const raw = typeof localStorage !== "undefined" ? localStorage.getItem(TWEET_MAP_KEY) : null;
  if (raw) {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") tweetUrlMap = parsed as Record<string, string>;
  }
} catch { /* ignore */ }

let tweetMapTimer = 0;
function persistTweetMap() {
  if (typeof window === "undefined" || tweetMapTimer) return;
  tweetMapTimer = window.setTimeout(() => {
    tweetMapTimer = 0;
    try {
      const entries = Object.entries(tweetUrlMap);
      const trimmed = entries.length > 250 ? Object.fromEntries(entries.slice(-250)) : tweetUrlMap;
      tweetUrlMap = trimmed;
      localStorage.setItem(TWEET_MAP_KEY, JSON.stringify(trimmed));
    } catch { /* storage full */ }
  }, 800);
}

export function rememberTweetVideoUrl(tweetId: string, rawUrl: string): void {
  if (!tweetId || !rawUrl || isCachedVideoUrl(rawUrl)) return;
  if (tweetUrlMap[tweetId] === rawUrl) return;
  tweetUrlMap[tweetId] = rawUrl;
  persistTweetMap();
}

export function getOfflineTweetVideoUrl(tweetId: string): string | null {
  return tweetUrlMap[tweetId] ?? null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function useNativeCache(): boolean {
  return typeof window !== "undefined" && NativeBridge.available && shellCan("videoCache");
}

function hasSwController(): boolean {
  return (
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    !!navigator.serviceWorker.controller
  );
}

/** Only use blob: URLs in WKWebView when neither native cache nor SW is available. */
function allowBlobFallback(): boolean {
  if (typeof window === "undefined") return false;
  if (useNativeCache()) return false;
  if (hasSwController()) return false;
  // In normal browsers (Chrome/Safari), SW activates within ~50ms via clients.claim()
  // so we prefer /__pb_vcache/<key>.mp4 over blob: URLs. In WKWebView (Build 23),
  // navigator.serviceWorker is absent, so blob: fallback unlocks immediate offline caching.
  return NativeBridge.available || !("serviceWorker" in navigator);
}

function swUrlForKey(key: string): string {
  return "/__pb_vcache/" + encodeURIComponent(key) + ".mp4";
}

function emitReady(rawUrl: string, localUrl: string) {
  const set = listeners.get(rawUrl);
  if (set) {
    for (const fn of set) {
      try { fn(localUrl); } catch { /* ignore */ }
    }
  }
  for (const fn of globalListeners) {
    try { fn(); } catch { /* ignore */ }
  }
}

export function subscribeVideoCache(
  rawUrl: string,
  listener: (localUrl: string) => void,
): () => void {
  let set = listeners.get(rawUrl);
  if (!set) {
    set = new Set();
    listeners.set(rawUrl, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) listeners.delete(rawUrl);
  };
}

export function onVideoCacheUpdate(listener: () => void): () => void {
  globalListeners.add(listener);
  return () => { globalListeners.delete(listener); };
}

// ─── IndexedDB ────────────────────────────────────────────────────────────────
function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === "undefined") {
    dbPromise = Promise.resolve(null);
    return dbPromise;
  }
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function initIndex() {
  try {
    if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      if (est.quota && est.quota > 0) {
        const fortyPct = Math.floor(est.quota * 0.4);
        maxCacheBytes = Math.max(MIN_CAP_BYTES, Math.min(MAX_CAP_BYTES, fortyPct));
      }
    }
  } catch { /* ignore */ }

  const db = await openDb();
  if (!db) {
    indexReadyResolve?.();
    return;
  }
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_META, "readonly");
      const store = tx.objectStore(STORE_META);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = (req.result ?? []) as MetaEntry[];
        let sum = 0;
        syncKeyByUrl.clear();
        for (const r of rows) {
          if (!r || !r.key || !r.url) continue;
          metaByUrl.set(r.url, r);
          metaByKey.set(r.key, r);
          syncKeyByUrl.set(r.url, r.key);
          sum += r.size || 0;
        }
        totalBytes = sum;
        persistSyncKeys();
        resolve();
      };
      req.onerror = () => resolve();
    });
  } catch { /* ignore */ }

  indexReadyResolve?.();

  // Notify any already-mounted cards that cached clips are ready.
  if (metaByUrl.size > 0) {
    for (const [url, meta] of metaByUrl) {
      const local = getCachedVideoUrlSync(url);
      if (local) emitReady(url, local);
      else if (allowBlobFallback()) void hydrateBlobUrl(url, meta.key);
    }
  }
}

export function whenVideoCacheIndexReady(): Promise<void> {
  return indexReadyPromise;
}

function touchEntry(meta: MetaEntry) {
  meta.lastAccess = Date.now();
  void openDb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(STORE_META, "readwrite");
      tx.objectStore(STORE_META).put(meta);
    } catch { /* ignore */ }
  });
}

async function readBlobFromDb(key: string): Promise<Blob | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise<Blob | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_BLOBS, "readonly");
      const req = tx.objectStore(STORE_BLOBS).get(key);
      req.onsuccess = () => {
        const rec = req.result as { key: string; blob?: Blob } | undefined;
        resolve(rec?.blob instanceof Blob ? rec.blob : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function hydrateBlobUrl(rawUrl: string, key: string): Promise<string | null> {
  const existing = blobUrlByUrl.get(rawUrl);
  if (existing) return existing;
  const pending = blobHydrating.get(rawUrl);
  if (pending) return pending;

  const p = (async () => {
    const blob = await readBlobFromDb(key);
    if (!blob) return null;
    const objUrl = URL.createObjectURL(blob);
    blobUrlByUrl.set(rawUrl, objUrl);
    blobUrlOrder.push(rawUrl);
    while (blobUrlOrder.length > MAX_BLOB_URLS) {
      const oldest = blobUrlOrder.shift()!;
      if (oldest === rawUrl || activeWindowUrls.has(oldest)) {
        blobUrlOrder.push(oldest);
        break;
      }
      const oldUrl = blobUrlByUrl.get(oldest);
      if (oldUrl) {
        blobUrlByUrl.delete(oldest);
        try { URL.revokeObjectURL(oldUrl); } catch { /* ignore */ }
      }
    }
    emitReady(rawUrl, objUrl);
    return objUrl;
  })().finally(() => {
    blobHydrating.delete(rawUrl);
  });

  blobHydrating.set(rawUrl, p);
  return p;
}

async function evictIfNeeded(incomingBytes: number) {
  if (totalBytes + incomingBytes <= maxCacheBytes) return;
  const db = await openDb();
  if (!db) return;

  // Sort unpinned entries oldest-accessed first, then pinned entries if still over cap.
  const entries = Array.from(metaByUrl.values()).sort((a, b) => {
    const aActive = activeWindowUrls.has(a.url) ? 1 : 0;
    const bActive = activeWindowUrls.has(b.url) ? 1 : 0;
    if (aActive !== bActive) return aActive - bActive;
    if (a.pinned !== b.pinned) return a.pinned ? 1 : -1;
    return a.lastAccess - b.lastAccess;
  });

  const toDelete: MetaEntry[] = [];
  let projected = totalBytes + incomingBytes;
  for (const e of entries) {
    if (projected <= maxCacheBytes) break;
    if (activeWindowUrls.has(e.url)) continue;
    toDelete.push(e);
    projected -= e.size;
  }
  if (!toDelete.length) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([STORE_META, STORE_BLOBS], "readwrite");
      const mStore = tx.objectStore(STORE_META);
      const bStore = tx.objectStore(STORE_BLOBS);
      for (const e of toDelete) {
        mStore.delete(e.key);
        bStore.delete(e.key);
        metaByUrl.delete(e.url);
        metaByKey.delete(e.key);
        syncKeyByUrl.delete(e.url);
        persistSyncKeys();
        totalBytes = Math.max(0, totalBytes - e.size);
        const obj = blobUrlByUrl.get(e.url);
        if (obj) {
          blobUrlByUrl.delete(e.url);
          try { URL.revokeObjectURL(obj); } catch { /* ignore */ }
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function putClipInDb(rawUrl: string, blob: Blob, pinned: boolean): Promise<string | null> {
  const db = await openDb();
  if (!db) return null;
  const key = cacheKeyForUrl(rawUrl);
  await evictIfNeeded(blob.size);

  const prev = metaByUrl.get(rawUrl);
  const now = Date.now();
  const entry: MetaEntry = {
    key,
    url: rawUrl,
    size: blob.size,
    lastAccess: now,
    pinned: pinned || prev?.pinned || false,
    createdAt: prev?.createdAt ?? now,
  };

  const ok = await new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction([STORE_META, STORE_BLOBS], "readwrite");
      tx.objectStore(STORE_BLOBS).put({ key, blob });
      tx.objectStore(STORE_META).put(entry);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
  if (!ok) return null;

  if (prev) totalBytes = Math.max(0, totalBytes - prev.size);
  totalBytes += entry.size;
  metaByUrl.set(rawUrl, entry);
  metaByKey.set(key, entry);
  syncKeyByUrl.set(rawUrl, key);
  persistSyncKeys();

  if (hasSwController()) {
    const localUrl = swUrlForKey(key);
    emitReady(rawUrl, localUrl);
    return localUrl;
  }
  if (allowBlobFallback()) {
    return hydrateBlobUrl(rawUrl, key);
  }
  return null;
}

// ─── Public lookup API ────────────────────────────────────────────────────────
export function hasCachedVideo(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  if (isCachedVideoUrl(rawUrl)) return true;
  if (nativeUrlByRaw.has(rawUrl)) return true;
  return metaByUrl.has(rawUrl) || syncKeyByUrl.has(rawUrl);
}

export function getCachedVideoUrlSync(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  if (isCachedVideoUrl(rawUrl)) return rawUrl;

  // Tier 1: Native WKURLSchemeHandler
  const nativeUrl = nativeUrlByRaw.get(rawUrl);
  if (nativeUrl) return nativeUrl;

  // Tier 2: Service Worker + IndexedDB (sync mirror avoids ~10ms IDB wait on cold boot)
  const meta = metaByUrl.get(rawUrl);
  const key = meta?.key ?? syncKeyByUrl.get(rawUrl);
  if (!key) return null;
  if (meta) touchEntry(meta);

  if (hasSwController()) {
    return swUrlForKey(key);
  }

  // Tier 3: WKWebView blob: fallback
  if (allowBlobFallback()) {
    const existing = blobUrlByUrl.get(rawUrl);
    if (existing) return existing;
    void hydrateBlobUrl(rawUrl, key);
  }

  return null;
}

export async function resolveCachedVideoUrl(rawUrl: string): Promise<string | null> {
  const sync = getCachedVideoUrlSync(rawUrl);
  if (sync) return sync;
  await indexReadyPromise;
  const after = getCachedVideoUrlSync(rawUrl);
  if (after) return after;
  const meta = metaByUrl.get(rawUrl);
  if (meta && allowBlobFallback()) {
    return hydrateBlobUrl(rawUrl, meta.key);
  }
  return null;
}

export function invalidateCachedVideo(rawUrl: string | null | undefined): void {
  if (!rawUrl) return;
  if (nativeUrlByRaw.has(rawUrl)) {
    nativeUrlByRaw.delete(rawUrl);
    if (useNativeCache()) NativeBridge.post({ type: "videoCacheEvict", url: rawUrl });
  }
  syncKeyByUrl.delete(rawUrl);
  persistSyncKeys();
  const meta = metaByUrl.get(rawUrl);
  if (!meta) return;
  metaByUrl.delete(rawUrl);
  metaByKey.delete(meta.key);
  totalBytes = Math.max(0, totalBytes - meta.size);
  const obj = blobUrlByUrl.get(rawUrl);
  if (obj) {
    blobUrlByUrl.delete(rawUrl);
    try { URL.revokeObjectURL(obj); } catch { /* ignore */ }
  }
  void openDb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction([STORE_META, STORE_BLOBS], "readwrite");
      tx.objectStore(STORE_META).delete(meta.key);
      tx.objectStore(STORE_BLOBS).delete(meta.key);
    } catch { /* ignore */ }
  });
}

// ─── Priority Prefetch Queue ──────────────────────────────────────────────────
type QueueTask = {
  url: string;
  priority: number;
  pinned: boolean;
  proxyFor?: (url: string) => string;
  isDirectTwimg?: (url: string) => boolean;
};

let activeWindowUrls = new Set<string>();
const pendingQueue = new Map<string, QueueTask>();
const inFlightUrls = new Set<string>();
const failedUntil = new Map<string, number>();

export function setActiveClipBuffering(buffering: boolean): void {
  if (activeClipBuffering === buffering) return;
  activeClipBuffering = buffering;
  if (!buffering) pumpQueue();
}

function maxConcurrentDownloads(): number {
  if (typeof navigator === "undefined") return 1;
  const conn = (navigator as Navigator & {
    connection?: { type?: string; effectiveType?: string; downlink?: number; saveData?: boolean };
  }).connection;
  if (!conn) return 1; // Conservative default (iOS WKWebView): 1 at a time so active clip is never starved
  if (conn.saveData) return 1;
  if (conn.type === "wifi" || conn.type === "ethernet") return 2;
  if (conn.effectiveType === "slow-2g" || conn.effectiveType === "2g" || conn.effectiveType === "3g") return 1;
  if (typeof conn.downlink === "number" && conn.downlink >= 10 && conn.type !== "cellular") return 2;
  return 1;
}

async function fetchVideoBlob(task: QueueTask): Promise<Blob | null> {
  const { url, proxyFor, isDirectTwimg } = task;
  const isTwimg = isDirectTwimg ? isDirectTwimg(url) : /^https:\/\/video\.twimg\.com\//.test(url);

  const tryFetch = async (target: string, cors: boolean): Promise<Blob | null> => {
    const res = await fetch(target, {
      mode: cors ? "cors" : "same-origin",
      credentials: cors ? "omit" : "same-origin",
      referrerPolicy: "no-referrer",
    });
    if (!res.ok) return null;
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct && !ct.includes("video") && !ct.includes("octet-stream") && !ct.includes("mp4")) {
      return null;
    }
    const blob = await res.blob();
    if (blob.size < MIN_CLIP_BYTES || blob.size > MAX_CLIP_BYTES) return null;
    return blob.type ? blob : new Blob([blob], { type: "video/mp4" });
  };

  if (isTwimg && !directFetchBlocked) {
    try {
      const b = await tryFetch(url, true);
      if (b) return b;
    } catch {
      directFetchBlocked = true;
    }
  }

  if (isTwimg && proxyFor) {
    try {
      return await tryFetch(proxyFor(url), false);
    } catch {
      return null;
    }
  }

  // Non-twimg direct URL (e.g. coach upload or same-origin clip)
  try {
    const sameOrigin = typeof window !== "undefined" && url.startsWith(window.location.origin);
    return await tryFetch(url, !sameOrigin);
  } catch {
    return null;
  }
}

function pumpQueue() {
  if (useNativeCache()) return; // Native manages its own download queue
  if (activeClipBuffering) return; // Never starve the active clip on screen
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;

  const limit = maxConcurrentDownloads();
  while (inFlightUrls.size < limit && pendingQueue.size > 0) {
    // Pick lowest priority number (nearest upcoming clip first)
    let best: QueueTask | null = null;
    for (const task of pendingQueue.values()) {
      if (inFlightUrls.has(task.url)) continue;
      if (!best || task.priority < best.priority) best = task;
    }
    if (!best) break;
    pendingQueue.delete(best.url);

    // Already cached (or recently failed)
    if (metaByUrl.has(best.url)) {
      const meta = metaByUrl.get(best.url)!;
      if (best.pinned && !meta.pinned) {
        meta.pinned = true;
        touchEntry(meta);
      }
      if (allowBlobFallback() && !blobUrlByUrl.has(best.url)) {
        void hydrateBlobUrl(best.url, meta.key);
      }
      continue;
    }
    const retryAfter = failedUntil.get(best.url) ?? 0;
    if (retryAfter > Date.now()) continue;

    const task = best;
    inFlightUrls.add(task.url);
    void fetchVideoBlob(task)
      .then(async (blob) => {
        if (blob) {
          await putClipInDb(task.url, blob, task.pinned);
        } else {
          failedUntil.set(task.url, Date.now() + 60_000);
        }
      })
      .catch(() => {
        failedUntil.set(task.url, Date.now() + 60_000);
      })
      .finally(() => {
        inFlightUrls.delete(task.url);
        pumpQueue();
      });
  }
}

/**
 * Schedule prefetching of upcoming (+1..+10), active (0), behind (-1..-3),
 * and saved clips. Priority 0 = highest.
 */
export function scheduleFeedPrefetch(
  items: PrefetchItem[],
  opts?: PrefetchOptions,
): void {
  const clean = items.filter(
    (it) =>
      it.url &&
      /^https?:\/\//.test(it.url) &&
      !isCachedVideoUrl(it.url),
  );
  if (!clean.length) return;

  activeWindowUrls = new Set(clean.filter((it) => it.priority <= 15).map((it) => it.url));

  // Tier 1: hand priority list to native VideoCacheManager
  if (useNativeCache()) {
    NativeBridge.post({
      type: "videoCachePrefetch",
      items: clean.map((it) => ({
        url: it.url,
        key: cacheKeyForUrl(it.url),
        priority: it.priority,
        pinned: !!it.pinned,
      })),
    });
    return;
  }

  // Tier 2 / 3: Web IndexedDB prefetcher
  // Drop stale non-pinned items outside the new window so fast swipes stay focused ahead
  const wanted = new Set(clean.map((it) => it.url));
  for (const [u, task] of pendingQueue) {
    if (!wanted.has(u) && !task.pinned) pendingQueue.delete(u);
  }

  for (const it of clean) {
    if (metaByUrl.has(it.url)) {
      const meta = metaByUrl.get(it.url)!;
      if (it.pinned && !meta.pinned) {
        meta.pinned = true;
        touchEntry(meta);
      }
      if (allowBlobFallback() && !blobUrlByUrl.has(it.url)) {
        void hydrateBlobUrl(it.url, meta.key);
      }
      continue;
    }
    const existing = pendingQueue.get(it.url);
    if (!existing || it.priority < existing.priority || (it.pinned && !existing.pinned)) {
      pendingQueue.set(it.url, {
        url: it.url,
        priority: it.priority,
        pinned: !!it.pinned || !!existing?.pinned,
        proxyFor: opts?.proxyFor,
        isDirectTwimg: opts?.isDirectTwimg,
      });
    }
  }

  pumpQueue();
}

/** Add a single newly-resolved clip to the prefetch queue without evicting other queued window items. */
export function enqueuePrefetchItem(item: PrefetchItem, opts?: PrefetchOptions): void {
  if (!item.url || !/^https?:\/\//.test(item.url) || isCachedVideoUrl(item.url)) return;
  if (item.priority <= 15) activeWindowUrls.add(item.url);

  if (useNativeCache()) {
    NativeBridge.post({
      type: "videoCachePrefetch",
      items: [{
        url: item.url,
        key: cacheKeyForUrl(item.url),
        priority: item.priority,
        pinned: !!item.pinned,
      }],
    });
    return;
  }

  if (metaByUrl.has(item.url)) {
    const meta = metaByUrl.get(item.url)!;
    if (item.pinned && !meta.pinned) {
      meta.pinned = true;
      touchEntry(meta);
    }
    if (allowBlobFallback() && !blobUrlByUrl.has(item.url)) {
      void hydrateBlobUrl(item.url, meta.key);
    }
    return;
  }

  const existing = pendingQueue.get(item.url);
  if (!existing || item.priority < existing.priority || (item.pinned && !existing.pinned)) {
    pendingQueue.set(item.url, {
      url: item.url,
      priority: item.priority,
      pinned: !!item.pinned || !!existing?.pinned,
      proxyFor: opts?.proxyFor,
      isDirectTwimg: opts?.isDirectTwimg,
    });
  }
  pumpQueue();
}

// ─── Native & Service Worker event wiring ─────────────────────────────────────
function ingestNativeReadyMap(map: Record<string, string> | undefined) {
  if (!map || typeof map !== "object") return;
  for (const [rawUrl, localUrl] of Object.entries(map)) {
    if (!rawUrl || !localUrl) continue;
    const prev = nativeUrlByRaw.get(rawUrl);
    nativeUrlByRaw.set(rawUrl, localUrl);
    if (prev !== localUrl) emitReady(rawUrl, localUrl);
  }
}

export function getVideoCacheStats() {
  return {
    mode: useNativeCache() ? "native" : hasSwController() ? "sw-idb" : allowBlobFallback() ? "blob-idb" : "idb-pending-sw",
    count: useNativeCache() ? nativeUrlByRaw.size : metaByUrl.size,
    totalBytes,
    maxCacheBytes,
    inFlight: inFlightUrls.size,
    queueLen: pendingQueue.size,
    online: typeof navigator !== "undefined" ? navigator.onLine : true,
    cachedUrls: () =>
      useNativeCache() ? Array.from(nativeUrlByRaw.keys()) : Array.from(metaByUrl.keys()),
  };
}

if (typeof window !== "undefined") {
  // Hydrate native stash if shell injected ready clips before JS booted
  const stash = (window as unknown as { __pbVideoCacheReady?: Record<string, string> }).__pbVideoCacheReady;
  if (stash) ingestNativeReadyMap(stash);

  window.addEventListener("pb-video-cache-ready", ((e: CustomEvent<{ map?: Record<string, string> }>) => {
    ingestNativeReadyMap(e.detail?.map);
  }) as EventListener);

  window.addEventListener("online", () => {
    failedUntil.clear();
    pumpQueue();
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      // Once SW takes control, notify any cards whose clips are already in IDB
      for (const [url, meta] of metaByUrl) {
        emitReady(url, swUrlForKey(meta.key));
      }
    });
  }

  // Expose debug handle for QA and diagnostics
  (window as unknown as { __pbVideoCache?: unknown }).__pbVideoCache = {
    stats: getVideoCacheStats,
    has: hasCachedVideo,
    urlFor: getCachedVideoUrlSync,
    ready: whenVideoCacheIndexReady,
  };

  void initIndex();
}
