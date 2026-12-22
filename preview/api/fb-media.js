/**
 * PLA-48: resolves a Facebook video / reel to its own CDN file so the app can
 * play the clip in a plain <video> (File this play + Feed) instead of the
 * Facebook video plugin iframe. Nothing is stored or re-hosted: the app
 * streams the bytes straight from Facebook's CDN (fbcdn.net, CORS *).
 *
 * Why: the Facebook video plugin (plugins/video.php) answers "Video
 * Unavailable" for the share links the Facebook app hands out
 * (facebook.com/share/r/..., share/v/...) and for reel links, so those clips
 * fell back to "Open in Facebook". Facebook's own public pages for the same
 * clip still carry the MP4 (playable_url, or og:video on share/reel pages).
 *
 * GET /api/fb-media?url=<facebook url>
 *   -> { kind: "video", video: "https://...fbcdn.net/...mp4", poster: "https://..." | null }
 *   -> { kind: "none", video: null, poster: null }
 */
export const config = { runtime: "edge" };

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

function isFacebookHost(h) {
  return /(^|\.)(facebook\.com|fb\.watch|fb\.com)$/.test(h);
}

function isFbCdn(u) {
  try { const p = new URL(u); return p.protocol === "https:" && /(^|\.)fbcdn\.net$/.test(p.hostname); }
  catch { return false; }
}

function decodeEntities(s) {
  return s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x([0-9a-f]+);/gi, (_, x) => String.fromCodePoint(parseInt(x, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

/** JSON-string body -> URL (handles \/ and \uXXXX escapes). */
function fromJson(s) {
  try { return JSON.parse('"' + s + '"'); } catch { return s.split("\\/").join("/"); }
}

async function get(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": UA, "Accept": "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9" },
      redirect: "follow", signal: ctl.signal,
    });
    const finalUrl = r.url || url;
    let host = "";
    try { host = new URL(finalUrl).hostname; } catch { /* ignore */ }
    if (!isFacebookHost(host)) return { html: "", finalUrl };
    return { html: r.ok ? await r.text() : "", finalUrl };
  } catch { return { html: "", finalUrl: url }; }
  finally { clearTimeout(t); }
}

function pickVideo(html) {
  // Best first: HD progressive, SD progressive, then the og:video preview file.
  const pats = [
    /browser_native_hd_url\\?"\s*:\s*\\?"(https:[^"]+?)\\?"/,
    /playable_url_quality_hd\\?"\s*:\s*\\?"(https:[^"]+?)\\?"/,
    /browser_native_sd_url\\?"\s*:\s*\\?"(https:[^"]+?)\\?"/,
    /[a-z_]playable_url\\?"\s*:\s*\\?"(https:[^"]+?)\\?"/,
    /playable_url\\?"\s*:\s*\\?"(https:[^"]+?)\\?"/,
    /video_versions\\?"?\s*:\s*\[\s*\{\s*\\?"url\\?"\s*:\s*\\?"(https:[^"]+?)\\?"/,
  ];
  for (const p of pats) {
    const m = html.match(p);
    if (m) { const u = fromJson(m[1]); if (isFbCdn(u)) return u; }
  }
  const og = html.match(/<meta[^>]+property="og:video(?::secure_url|:url)?"[^>]+content="([^"]+)"/)
    || html.match(/<meta[^>]+content="([^"]+)"[^>]+property="og:video(?::secure_url|:url)?"/);
  if (og) { const u = decodeEntities(og[1]); if (isFbCdn(u)) return u; }
  return null;
}

function pickPoster(html) {
  const m = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/)
    || html.match(/<meta[^>]+content="([^"]+)"[^>]+property="og:image"/);
  if (!m) return null;
  const u = decodeEntities(m[1]);
  try { return /(^|\.)fbcdn\.net$/.test(new URL(u).hostname) ? u : null; } catch { return null; }
}

function videoIdFrom(s) {
  if (!s) return null;
  let d = s;
  try { d = decodeURIComponent(s); } catch { /* keep */ }
  const m = d.match(/facebook\.com\/reel\/(\d{6,})/)
    || d.match(/[?&]v=(\d{6,})/)
    || d.match(/\/videos\/(?:[^/?#]+\/)*(\d{6,})/);
  return m ? m[1] : null;
}

function canonicalOf(html) {
  const m = html.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/)
    || html.match(/<meta[^>]+property="og:url"[^>]+content="([^"]+)"/);
  return m ? decodeEntities(m[1]) : null;
}

async function resolve(input) {
  const tried = new Set();
  let poster = null;
  const ids = [];
  const visit = async (url) => {
    if (tried.has(url) || tried.size > 4) return null;
    tried.add(url);
    const { html, finalUrl } = await get(url);
    if (!html) {
      const id = videoIdFrom(finalUrl) || videoIdFrom(url);
      if (id) ids.push(id);
      return null;
    }
    poster = poster || pickPoster(html);
    const v = pickVideo(html);
    if (v) return v;
    for (const c of [finalUrl, canonicalOf(html), url]) {
      const id = videoIdFrom(c);
      if (id && !ids.includes(id)) ids.push(id);
    }
    return null;
  };

  let video = await visit(input);
  // Share links (share/r, share/v) and watch?v= pages often carry no MP4
  // themselves; the /reel/<id> page of the same video does.
  for (let i = 0; !video && i < ids.length && i < 2; i++) {
    video = await visit("https://www.facebook.com/reel/" + ids[i] + "/");
  }
  return { kind: video ? "video" : "none", video, poster };
}

export default async function handler(request) {
  const url = new URL(request.url, "https://playbook.local");
  const target = url.searchParams.get("url") || "";
  const send = (status, body) => new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      // CDN links are signed and expire; keep the lookup briefly only.
      "cache-control": status === 200 && body.kind === "video" ? "public, max-age=600" : "no-store",
    },
  });
  let parsed;
  try { parsed = new URL(target); } catch { return send(400, { error: "bad url" }); }
  if (!/^https?:$/.test(parsed.protocol) || !isFacebookHost(parsed.hostname.toLowerCase()) || target.length > 2000) {
    return send(400, { error: "bad url" });
  }
  try { return send(200, await resolve(parsed.toString())); }
  catch { return send(502, { kind: "none", video: null, poster: null }); }
}
