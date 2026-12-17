/**
 * PLA-39: resolves an Instagram post/reel to its own CDN media so the app can
 * play the clip in a plain <video> (full frame, sound control) instead of the
 * Instagram embed iframe. Nothing is stored or re-hosted: the app streams the
 * bytes straight from Instagram's CDN (cdninstagram.com, CORS *).
 *
 * GET /api/ig-media?code=<shortcode>
 *   -> { kind: "video", video: "https://...cdninstagram.com/...mp4", poster: "https://..." }
 *   -> { kind: "image", video: null, poster: "https://..." }   (photo post)
 *   -> { kind: "none", video: null, poster: null }
 */
export const config = { runtime: "edge" };

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

function unescapeUrl(u) {
  return u.split(String.fromCharCode(92)).join("").replace(/&amp;/g, "&");
}

function isCdn(u) {
  try {
    const h = new URL(u).hostname;
    return /(^|\.)cdninstagram\.com$/.test(h) || /(^|\.)fbcdn\.net$/.test(h);
  } catch { return false; }
}

async function get(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    return await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" }, redirect: "follow", signal: ctl.signal });
  } finally { clearTimeout(t); }
}

async function resolve(code) {
  let video = null, poster = null;
  for (const kind of ["p", "reel"]) {
    let html = "";
    try {
      const r = await get(`https://www.instagram.com/${kind}/${code}/embed/`);
      if (r.ok) html = await r.text();
    } catch { /* try next */ }
    if (!html) continue;
    const vids = [...html.matchAll(/video_url\\*":\\*"(.*?)\\*"/g)].map(m => unescapeUrl(m[1])).filter(isCdn);
    const img = html.match(/class="EmbeddedMediaImage"[^>]*\ssrc="([^"]+)"/);
    if (img) { const p = unescapeUrl(img[1]); if (isCdn(p)) poster = p; }
    if (vids.length) { video = vids[0]; break; }
    if (poster) break;
  }
  if (!video && !poster) {
    // Photo posts (and posts whose embed is turned off) still expose the
    // public cover image through Instagram's own media redirect.
    try {
      const r = await fetch(`https://www.instagram.com/p/${code}/media/?size=l`, { headers: { "User-Agent": UA }, redirect: "manual" });
      const loc = r.headers.get("location");
      if (loc && isCdn(loc)) poster = loc;
      else if (r.ok && (r.headers.get("content-type") || "").startsWith("image/")) poster = `https://www.instagram.com/p/${code}/media/?size=l`;
    } catch { /* none */ }
  }
  return { kind: video ? "video" : poster ? "image" : "none", video, poster };
}

export default async function handler(request, response) {
  const url = new URL(request.url, "https://playbook.local");
  const code = url.searchParams.get("code") || "";
  const send = (status, body) => new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      // CDN links are signed and expire; keep the lookup briefly only.
      "cache-control": status === 200 ? "public, max-age=600" : "no-store",
    },
  });
  if (!/^[A-Za-z0-9_-]{5,20}$/.test(code)) return send(400, { error: "bad code" });
  try { return send(200, await resolve(code)); }
  catch { return send(502, { kind: "none", video: null, poster: null }); }
}
