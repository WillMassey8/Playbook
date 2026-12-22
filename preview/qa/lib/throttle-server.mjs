// Production-like static server for QA: serves ./dist, plus a *mock* X backend with a
// throttled network (shared bandwidth + latency) so feed preloading can be measured
// under realistic conditions without hitting x.com.
//
//   /tw-syndication/tweet-result?id=N  → JSON with one mp4 variant + poster (any id)
//   /tw-video | /api/tw-video?url=…    → streams fixtures/clipK.mp4 (Range-aware), throttled
//   anything else                      → ./dist, or the vite dev server on `upstream` (port)
//   /fx/poster/K.jpg                   → fixtures/posterK.jpg, throttled (latency only + bandwidth)
//
// Tweet id → clip number is the last two digits mod fixtures (1..14).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

export const PROFILES = {
  // name: [down kbps, latency ms (RTT added once per request), syndication extra ms]
  lte:      { kbps: 12000, rtt: 70,  synd: 200 },
  slow4g:   { kbps: 1600,  rtt: 150, synd: 350 },   // Chrome "Slow 4G"
  fast3g:   { kbps: 1600,  rtt: 560, synd: 700 },   // Chrome "Fast 3G"
  none:     { kbps: 1e6,   rtt: 0,   synd: 0 },
};
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".mp4": "video/mp4", ".woff2": "font/woff2", ".json": "application/json", ".ttf": "font/ttf", ".otf": "font/otf", ".woff": "font/woff" };

export function startServer({ dist, upstream, fixtures, profile = "slow4g", port = 0, log = () => {} }) {
  let prof = PROFILES[profile];
  const streams = new Set();
  const stats = { videoRequests: [], syndication: [] };
  const t0 = Date.now();
  // Shared pipe: every 20 ms hand out kbps*0.02/8 KB, round-robin over active streams.
  const TICK = 20;
  const timer = setInterval(() => {
    if (!streams.size) return;
    let budget = (prof.kbps * 1000 / 8) * (TICK / 1000);
    const list = [...streams];
    let guard = 0;
    while (budget > 1 && list.length && guard++ < 1000) {
      const share = Math.max(1, Math.floor(budget / list.length));
      for (let i = list.length - 1; i >= 0; i--) {
        const s = list[i];
        const n = Math.min(share, s.end - s.pos + 1, Math.max(1, Math.floor(budget)));
        if (n <= 0) continue;
        const ok = s.res.write(s.buf.subarray(s.pos, s.pos + n));
        s.pos += n; budget -= n; s.sent += n;
        if (s.pos > s.end) { s.res.end(); streams.delete(s); list.splice(i, 1); s.done = Date.now() - t0; }
        if (budget <= 1) break;
      }
    }
  }, TICK);
  const clipNo = id => (Number(String(id).slice(-2)) % 14) + 1;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const send = (code, headers, body) => { res.writeHead(code, headers); res.end(body); };
    if (u.pathname === "/tw-syndication/tweet-result" || u.pathname === "/api/x-media") {
      const id = u.searchParams.get("id");
      stats.syndication.push({ id, t: Date.now() - t0 });
      const k = clipNo(id);
      const body = JSON.stringify({ mediaDetails: [{ type: "video",
        media_url_https: `http://${req.headers.host}/fx/poster/${k}.jpg`,
        video_info: { variants: [{ content_type: "video/mp4", bitrate: 832000,
          url: `https://video.twimg.com/ext_tw_video/${id}/pu/vid/avc1/720x1280/v${k}.mp4` }] } }] });
      return void setTimeout(() => send(200, { "content-type": "application/json" }, body), prof.synd);
    }
    if (u.pathname === "/tw-video" || u.pathname === "/api/tw-video") {
      const target = u.searchParams.get("url") || "";
      const m = /v(\d+)\.mp4$/.exec(target);
      const file = m && path.join(fixtures, `clip${m[1]}.mp4`);
      if (!file || !fs.existsSync(file)) return send(404, {}, "nf");
      const buf = fs.readFileSync(file);
      let start = 0, end = buf.length - 1, code = 200;
      const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
      const hdr = { "content-type": "video/mp4", "accept-ranges": "bytes",
        // same as production /api/tw-video: never cached by the browser
        "cache-control": "private, no-store" };
      if (r) { start = r[1] ? +r[1] : 0; end = r[2] ? Math.min(+r[2], buf.length - 1) : buf.length - 1; code = 206;
        hdr["content-range"] = `bytes ${start}-${end}/${buf.length}`; }
      hdr["content-length"] = end - start + 1;
      const rec = { clip: +m[1], range: req.headers.range || "-", t: Date.now() - t0 };
      stats.videoRequests.push(rec);
      return void setTimeout(() => {
        if (res.destroyed) return;
        res.writeHead(code, hdr);
        const s = { res, buf, pos: start, end, sent: 0 };
        res.on("close", () => streams.delete(s));
        streams.add(s);
      }, prof.rtt);
    }
    const poster = /^\/fx\/poster\/(\d+)\.jpg$/.exec(u.pathname);
    if (poster) {
      const b = fs.readFileSync(path.join(fixtures, `poster${poster[1]}.jpg`));
      return void setTimeout(() => send(200, { "content-type": "image/jpeg", "cache-control": "public, max-age=3600",
        "access-control-allow-origin": "*" }, b), prof.rtt + b.length * 8 / prof.kbps);
    }
    if (upstream) {   // everything else → the vite dev server (so ?skip=1 works)
      const pr = http.request({ host: "127.0.0.1", port: upstream, path: req.url, method: req.method, headers: req.headers },
        r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      pr.on("error", () => send(502, {}, "upstream"));
      return void req.pipe(pr);
    }
    // static dist (+ public sample mp4s, SPA fallback)
    let p = path.join(dist, decodeURIComponent(u.pathname));
    if (!p.startsWith(dist) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) p = path.join(dist, "index.html");
    const ext = path.extname(p);
    send(200, { "content-type": MIME[ext] ?? "application/octet-stream",
      "cache-control": u.pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" }, fs.readFileSync(p));
  });
  return new Promise(resolve => server.listen(port, "127.0.0.1", () => resolve({
    url: `http://127.0.0.1:${server.address().port}/`,
    stats, setProfile: n => { prof = PROFILES[n]; },
    close: () => { clearInterval(timer); server.closeAllConnections?.(); server.close(); },
  })));
}
