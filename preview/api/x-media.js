/**
 * PLA-46 / PLA-59: resolves an X post to its own video file on video.twimg.com.
 *
 * Calls FxTwitter first (since X's syndication endpoint returns 403 for every post,
 * calling syndication first added 150ms-2.3s of wasted sequential latency). Falls
 * back to syndication only if FxTwitter fails. Also supports batch resolution via
 * ?ids=id1,id2,id3 (up to 8 IDs in parallel at the edge) for instant cold opens.
 * Nothing is stored or re-hosted: the app streams the MP4 straight from video.twimg.com.
 *
 * GET /api/x-media?id=<tweet id>
 *   200 { mediaDetails: [...] }
 *   200 { mediaDetails: [], unavailable: true }
 *   502 lookup failed (temporary) -> the app retries
 *
 * GET /api/x-media?ids=<id1,id2,...> (max 8)
 *   200 { items: { [id]: { mediaDetails: [...], unavailable?: true } } }
 */
export const config = { runtime: "edge" };

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

function syndicationToken(id) {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");
}

async function get(url, headers = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 5000);
  try {
    return await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json", ...headers }, redirect: "follow", signal: ctl.signal });
  } finally { clearTimeout(t); }
}

const isTwimgVideo = u => typeof u === "string" && /^https:\/\/video\.twimg\.com\//.test(u);

async function viaSyndication(id) {
  try {
    const r = await get(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${syndicationToken(id)}`);
    if (r.status === 404) return { kind: "gone" };
    if (!r.ok || !/\bjson\b/i.test(r.headers.get("content-type") || "")) return null;
    const j = await r.json();
    if (j && (j.__typename === "TweetTombstone" || j.tombstone)) return { kind: "gone" };
    if (j && Array.isArray(j.mediaDetails)) return { kind: "ok", body: { mediaDetails: j.mediaDetails } };
    if (j && typeof j === "object" && j.id_str) return { kind: "ok", body: { mediaDetails: [] } };
    return null;
  } catch { return null; }
}

async function viaFxTwitter(id) {
  try {
    const r = await get(`https://api.fxtwitter.com/status/${id}`, { "User-Agent": "PlaySave/1.0 (+https://playbook-pink.vercel.app)" });
    if (r.status === 404) return { kind: "gone" };
    if (!r.ok) return null;
    const j = await r.json();
    if (!j || (j.code && j.code !== 200)) return j && j.code === 404 ? { kind: "gone" } : null;
    const t = j.tweet;
    if (!t) return { kind: "gone" };
    const all = Array.isArray(t.media?.all) ? t.media.all : [];
    const mediaDetails = [];
    for (const m of all) {
      if (m?.type === "video" || m?.type === "gif") {
        const variants = (Array.isArray(m.variants) ? m.variants : Array.isArray(m.formats) ? m.formats : [])
          .filter(v => isTwimgVideo(v?.url))
          .map(v => ({
            url: v.url,
            bitrate: typeof v.bitrate === "number" ? v.bitrate : 0,
            content_type: v.content_type || (v.container === "m3u8" || /\.m3u8(\?|$)/.test(v.url) ? "application/x-mpegURL" : "video/mp4"),
          }));
        if (!variants.some(v => v.content_type === "video/mp4") && isTwimgVideo(m.url) && /\.mp4(\?|$)/.test(m.url)) {
          variants.push({ url: m.url, bitrate: 0, content_type: "video/mp4" });
        }
        mediaDetails.push({
          type: m.type === "gif" ? "animated_gif" : "video",
          media_url_https: typeof m.thumbnail_url === "string" ? m.thumbnail_url : undefined,
          video_info: { variants },
        });
      } else if (m?.type === "photo" && typeof m.url === "string") {
        mediaDetails.push({ type: "photo", media_url_https: m.url });
      }
    }
    return { kind: "ok", body: { mediaDetails } };
  } catch { return null; }
}

export async function resolveXMedia(id) {
  // FxTwitter first: syndication has been answering 403 for every post since Dec 18-21.
  const f = await viaFxTwitter(id);
  if (f && f.kind === "ok") return { status: 200, body: f.body };
  if (f && f.kind === "gone") return { status: 200, body: { mediaDetails: [], unavailable: true } };
  // Only fall back to syndication if FxTwitter failed transiently.
  const s = await viaSyndication(id);
  if (s && s.kind === "ok") return { status: 200, body: s.body };
  return { status: 502, body: { error: "lookup failed" } };
}

export default async function handler(request) {
  const url = new URL(request.url, "https://playbook.local");
  const send = (status, body, cacheable = false) => new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "cache-control": cacheable ? "public, max-age=3600, s-maxage=21600, stale-while-revalidate=86400" : "no-store",
    },
  });

  // Batch lookup: /api/x-media?ids=id1,id2,id3 (max 8)
  const idsParam = url.searchParams.get("ids");
  if (idsParam) {
    const ids = [...new Set(idsParam.split(",").map(s => s.trim()).filter(s => /^\d{5,25}$/.test(s)))].slice(0, 8);
    if (!ids.length) return send(400, { error: "bad ids" });
    const settled = await Promise.all(ids.map(async id => {
      try { return [id, await resolveXMedia(id)]; }
      catch { return [id, { status: 502, body: { error: "lookup failed" } }]; }
    }));
    const items = {};
    let anyOk = false;
    let allCacheable = true;
    for (const [id, r] of settled) {
      if (r.status === 200) {
        items[id] = r.body;
        if (!r.body.unavailable) anyOk = true;
        else allCacheable = false;
      } else {
        allCacheable = false;
      }
    }
    return send(200, { items }, anyOk && allCacheable);
  }

  const id = url.searchParams.get("id") || "";
  if (!/^\d{5,25}$/.test(id)) return send(400, { error: "bad id" });
  try {
    const r = await resolveXMedia(id);
    return send(r.status, r.body, r.status === 200 && !r.body.unavailable);
  } catch {
    return send(502, { error: "lookup failed" });
  }
}
