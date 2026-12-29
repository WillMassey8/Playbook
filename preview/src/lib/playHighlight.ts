/**
 * PLA-67 — play highlight push: open the feed on the exact clip a notification is about.
 *
 * Entry points (all end in the same pending target):
 *   ?openClip=<clip uuid | source_url>                      web / preview testing
 *   playsave://feed?clip_id=<uuid>[&source_url=...]          push payload "url" (forwarded by the shell as pb-deep-link)
 *   playsave://feed?source_url=<url>
 *   pb-push-opened { clip_id | source_url, ... }             native event from the PLA-66 tap patch (extended)
 *   window.__pbPendingDeepLink                               set by the shell before the web app loads (cold start)
 *
 * A/B: flag "playsave-play-highlight-push", frequency F1/F2/F3 x wording W1/W2/W3, stable hash of the
 * user id (same hash as the sender). ?highlightVariant=F2-W3 overrides for QA.
 */
import { track } from "./analytics";
import { supabase } from "./supabase";

export const HIGHLIGHT_FLAG_KEY = "playsave-play-highlight-push";
export const HIGHLIGHT_OPEN_EVENT = "pb-open-feed-clip";
const OPEN_KEY = "pb.highlightOpen.v1";
const OVERRIDE_KEY = "pb.highlightVariant.v1";

export type HighlightTarget = {
  clipId?: string;
  sourceUrl?: string;
  variant?: string;
  freq?: string;
  copy?: string;
  sendId?: string;
  via: string;
};

let pending: HighlightTarget | null = null;

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

export function assignHighlightArms(userId: string | null | undefined): { freq: string; copy: string; variant: string } {
  let freq: string | undefined, copy: string | undefined;
  try {
    const q = new URLSearchParams(window.location.search).get("highlightVariant");
    if (q) localStorage.setItem(OVERRIDE_KEY, q);
    const o = (q ?? localStorage.getItem(OVERRIDE_KEY) ?? "").toUpperCase();
    for (const part of o.split(/[-_,]/)) {
      if (/^F[123]$/.test(part)) freq = part;
      if (/^W[123]$/.test(part)) copy = part;
    }
  } catch { /* ignore */ }
  const id = userId ?? "anon";
  freq ??= "F" + ((fnv1a(HIGHLIGHT_FLAG_KEY + ":freq:" + id) % 3) + 1);
  copy ??= "W" + ((fnv1a(HIGHLIGHT_FLAG_KEY + ":copy:" + id) % 3) + 1);
  return { freq, copy, variant: freq + "-" + copy };
}

function targetFromParams(p: URLSearchParams, via: string): HighlightTarget | null {
  const open = p.get("openClip");
  let clipId = p.get("clip_id") ?? undefined;
  let sourceUrl = p.get("source_url") ?? undefined;
  if (open) {
    if (/^https?:/i.test(open)) sourceUrl = open; else clipId = open;
  }
  const highlight = p.get("pk") === "highlight" || !!open;
  if (!highlight || (!clipId && !sourceUrl)) return null;
  return {
    clipId: clipId?.replace(/^global-/, ""), sourceUrl,
    variant: p.get("pv") ?? undefined, freq: p.get("hf") ?? undefined, copy: p.get("hw") ?? undefined,
    sendId: p.get("hs") ?? undefined, via,
  };
}

/** Reads a URL, playsave:// link or bare query string. */
export function parseHighlightTarget(raw: string | null | undefined, via = "url"): HighlightTarget | null {
  if (!raw) return null;
  try {
    if (/^(playsave|playbook):/i.test(raw)) {
      const u = new URL(raw);
      const head = (u.hostname || u.pathname.replace(/^\/+/, "")).toLowerCase();
      if (head !== "feed" && head !== "foryou") return null;
      return targetFromParams(u.searchParams, via);
    }
    if (/^https?:/i.test(raw)) {
      const u = new URL(raw);
      const direct = targetFromParams(u.searchParams, via);
      if (direct) return direct;
      const pb = u.searchParams.get("pb") || u.searchParams.get("deep");
      if (pb) return parseHighlightTarget(pb.includes("://") ? pb : "playsave://" + pb.replace(/^\/+/, ""), via);
      const hash = u.hash.replace(/^#/, "");
      if (hash.includes("?")) return targetFromParams(new URLSearchParams(hash.slice(hash.indexOf("?") + 1)), via);
      return null;
    }
    if (raw.startsWith("?") || raw.includes("=")) return targetFromParams(new URLSearchParams(raw.replace(/^\?/, "")), via);
  } catch { return null; }
  return null;
}

export function setHighlightTarget(t: HighlightTarget) {
  pending = t;
  try { window.dispatchEvent(new CustomEvent(HIGHLIGHT_OPEN_EVENT, { detail: t })); } catch { /* ignore */ }
}

export function peekHighlightTarget(): HighlightTarget | null { return pending; }
export function clearHighlightTarget() { pending = null; }

type OpenRecord = HighlightTarget & { at: number; viewed?: boolean; savedTracked?: boolean };
function readOpen(): OpenRecord | null {
  try { return JSON.parse(localStorage.getItem(OPEN_KEY) || "null"); } catch { return null; }
}
function writeOpen(o: OpenRecord | null) {
  try { if (o) localStorage.setItem(OPEN_KEY, JSON.stringify(o)); else localStorage.removeItem(OPEN_KEY); } catch { /* ignore */ }
}

function props(t: Partial<HighlightTarget>) {
  return {
    flag: HIGHLIGHT_FLAG_KEY,
    variant: t.variant ?? (t.freq && t.copy ? t.freq + "-" + t.copy : "unknown"),
    freq_arm: t.freq ?? (t.variant?.split("-")[0] ?? null),
    copy_arm: t.copy ?? (t.variant?.split("-")[1] ?? null),
    clip_id: t.clipId ?? null,
    source_url: t.sourceUrl ?? null,
    send_id: t.sendId ?? null,
  };
}

function accept(t: HighlightTarget | null) {
  if (!t) return;
  const prev = pending;
  if (prev && prev.clipId === t.clipId && prev.sourceUrl === t.sourceUrl && Date.now() - ((prev as OpenRecord).at ?? 0) < 5000) return;
  (t as OpenRecord).at = Date.now();
  writeOpen({ ...t, at: Date.now() });
  track("push_opened", { ...props(t), kind: "highlight", via: t.via });
  setHighlightTarget(t);
}

// The app's own deep-link handler deletes window.__pbPendingDeepLink once it reads it, so keep a
// copy from the moment this module loads (before React mounts).
let bootPending: string | undefined;
try { bootPending = (window as unknown as { __pbPendingDeepLink?: string }).__pbPendingDeepLink; } catch { /* ignore */ }

let installed = false;
export function installHighlightDeepLinks() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  try {
    const w = window as unknown as { __pbPendingDeepLink?: string };
    accept(parseHighlightTarget(bootPending ?? w.__pbPendingDeepLink, "pending_deep_link"));
    if (!pending) accept(parseHighlightTarget(window.location.href, "url"));
  } catch { /* ignore */ }
  window.addEventListener("pb-deep-link", (e) => accept(parseHighlightTarget((e as CustomEvent).detail?.href, "deep_link")));
  window.addEventListener("pb-push-opened", (e) => {
    const d = (e as CustomEvent).detail ?? {};
    if ((d.kind ?? d.pk) !== "highlight" && !d.clip_id && !d.clipId) return;
    const clipId = d.clip_id ?? d.clipId;
    const sourceUrl = d.source_url ?? d.sourceUrl;
    if (!clipId && !sourceUrl) return;
    accept({ clipId: clipId ? String(clipId).replace(/^global-/, "") : undefined, sourceUrl, variant: d.variant ?? d.pv, freq: d.hf ?? d.freq_arm, copy: d.hw ?? d.copy_arm, sendId: d.send_id ?? d.hs, via: "native_event" });
  });
  // OS permission revoked (authorized -> denied) counts as an opt-out.
  window.addEventListener("pb-push-status", (e) => {
    try {
      const status = (e as CustomEvent).detail?.status as string | undefined;
      if (!status) return;
      const key = "pb.highlightOsStatus.v1";
      const before = localStorage.getItem(key);
      localStorage.setItem(key, status);
      if ((before === "authorized" || before === "provisional") && status === "denied") {
        void supabase.auth.getSession().then(({ data }) => trackHighlightOptOut("os_denied", data.session?.user?.id)).catch(() => {});
      }
    } catch { /* ignore */ }
  });
  // Keep the time zone current after sign-in.
  try {
    supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_IN" && session) {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (tz) window.setTimeout(() => { void supabase.rpc("set_my_timezone", { p_tz: tz }).then(() => {}, () => {}); }, 0);
      }
    });
  } catch { /* ignore */ }
  // Report the phone's time zone so send slots and quiet hours use the coach's local time.
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) void supabase.auth.getSession().then(({ data }) => data.session ? supabase.rpc("set_my_timezone", { p_tz: tz }).then(() => {}, () => {}) : null).catch(() => {});
  } catch { /* ignore */ }
}

export function normClipUrl(u: string | undefined | null): string {
  if (!u) return "";
  return u.trim().toLowerCase().replace(/^https?:\/\/(www\.|mobile\.)?/, "").replace(/^twitter\.com\//, "x.com/").replace(/[?#].*$/, "").replace(/\/+$/, "");
}

export function clipMatches(t: HighlightTarget, play: { id: string; sourceUrl?: string }): boolean {
  if (t.clipId && (play.id === t.clipId || play.id === "global-" + t.clipId || play.id.replace(/^(global|user|remote)-/, "") === t.clipId)) return true;
  if (t.sourceUrl && play.sourceUrl && normClipUrl(play.sourceUrl) === normClipUrl(t.sourceUrl)) return true;
  return false;
}

/** Feed reports which clip is on screen; first match after an open counts as clip_viewed_from_push. */
export function noteFeedClipShown(play: { id: string; sourceUrl?: string } | undefined) {
  const o = readOpen();
  if (!o || o.viewed || !play) return;
  if (Date.now() - o.at > 30 * 60 * 1000) return;
  if (!clipMatches(o, play)) return;
  o.viewed = true;
  writeOpen(o);
  track("clip_viewed_from_push", { ...props(o), shown_play_id: play.id, seconds_since_open: Math.round((Date.now() - o.at) / 1000) });
}

export function noteHighlightClipMissing(t: HighlightTarget) {
  track("highlight_clip_unavailable", props(t));
}

/** Any save within 24 h of opening a highlight push. */
export function noteSaveAfterHighlight(savedSourceUrl?: string) {
  const o = readOpen();
  if (!o || o.savedTracked) return;
  if (Date.now() - o.at > 24 * 60 * 60 * 1000) return;
  o.savedTracked = true;
  writeOpen(o);
  track("save_after_push_open", { ...props(o), kind: "highlight", saved_highlight_clip: !!savedSourceUrl && !!o.sourceUrl && normClipUrl(savedSourceUrl) === normClipUrl(o.sourceUrl), minutes_since_open: Math.round((Date.now() - o.at) / 60000) });
}

export function trackHighlightOptOut(reason: "toggle_off" | "os_denied", userId?: string | null) {
  const send = (id: string | null | undefined) => {
    const a = assignHighlightArms(id);
    track("highlight_push_opt_out", { flag: HIGHLIGHT_FLAG_KEY, variant: a.variant, freq_arm: a.freq, copy_arm: a.copy, reason });
  };
  if (userId) send(userId);
  else void supabase.auth.getSession().then(({ data }) => send(data.session?.user?.id)).catch(() => send(null));
}
