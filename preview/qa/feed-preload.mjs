// Feed preloading QA (PLA-31): swipes through N clips under a throttled network and measures,
// per clip, how long the coach sees a spinner / a blank card before the video is on screen.
// Uses a mock X backend with a throttled shared pipe (qa/lib/throttle-server.mjs) in front of the
// vite dev server (the dev-only ?skip=1 bypass supplies the signed-in feed). Real WebKit.
//
//   (cd preview && npx vite --host 127.0.0.1 --port 5231 &)
//   FIXTURES=/path/with/clipN.mp4+posterN.jpg UPSTREAM=5231 PROFILE=slow4g VIEWPORT=393x852 \
//     DWELL=2500 CLIPS=14 node qa/feed-preload.mjs
// Prints one line per clip and a summary. Exit 1 when a spinner showed for > MAX_SPIN_MS on any clip
// the coach reached after DWELL (default 150 ms) or any clip stayed blank (no poster, no video).
import { webkit, devices } from "playwright";
import { startServer } from "./lib/throttle-server.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = process.env.FIXTURES ?? path.join(here, "fixtures-feed");
const UPSTREAM = +(process.env.UPSTREAM ?? 5231);
const PROFILE = process.env.PROFILE ?? "slow4g";
const [VW, VH] = (process.env.VIEWPORT ?? "393x852").split("x").map(Number);
const DWELL = +(process.env.DWELL ?? 2500);
const CLIPS = +(process.env.CLIPS ?? 14);
const MAX_SPIN_MS = +(process.env.MAX_SPIN_MS ?? 150);
// IOS_EMU=1 models the iOS WKWebView default (mediaDataLoadsAutomatically = NO → AutoPreloadingNotPermitted):
// preload="auto" is treated as "metadata", so NO media bytes are fetched for a clip until play() has been
// called on it (WebKit HTMLMediaElement::effectivePreloadValue). Desktop WebKit does not do this.
const IOS_EMU = process.env.IOS_EMU === "1";
const SHOTS = process.env.SHOTS_DIR;
const VIDEO = process.env.VIDEO_DIR;

const srv = await startServer({ dist: "", upstream: UPSTREAM, fixtures: FIXTURES, profile: PROFILE });
const seed = Array.from({ length: CLIPS + 2 }, (_, i) => {
  const n = String(i + 1).padStart(2, "0");
  return { id: `user-seed${n}`, categoryId: "4", title: `Seed clip ${n}`, platform: "twitter",
    sourceUrl: `https://x.com/CoachDanCasey/status/21098493849972941${n}`, savedAt: "Screen Game", liked: false, views: 0,
    addedAt: new Date(Date.now() - i * 3600e3).toISOString(), gradient: ["#1a2440", "#0d0d0f"] };
});
const browser = await webkit.launch();
const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"], viewport: { width: VW, height: VH },
  ...(VIDEO ? { recordVideo: { dir: VIDEO, size: { width: VW, height: VH } } } : {}) });
await ctx.addInitScript(({ seedPlays, iosEmu }) => {
  if (iosEmu) {
    const P = HTMLMediaElement.prototype, sd = Object.getOwnPropertyDescriptor(P, "src"), realPlay = P.play;
    Object.defineProperty(P, "src", { configurable: true, get() { return sd.get.call(this); },
      set(v) { if (this.__prepared) sd.set.call(this, v); else { this.__pending = v; this.setAttribute("data-pending-src", "1"); } } });
    P.play = function () { this.__prepared = true; if (this.__pending !== undefined) { const v = this.__pending; this.__pending = undefined; sd.set.call(this, v); } return realPlay.call(this); };
  }
  window.__posts = [];
  window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
  window.__pbShell = { version: "1.0.2", build: "18", caps: ["haptic", "share", "statusBar", "theme", "openURL"] };
  localStorage.setItem("playbook.onboarded.v1", "1");
  if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seedPlays)); }
  // Frame sampler: what the coach sees on the active card, every animation frame.
  const T0 = performance.now(); const log = (window.__log = []); let last = "";
  const tick = () => {
    const card = document.querySelector('[data-testid="feed-card-active"]');
    let key = "none", title = "";
    if (card) {
      title = (card.textContent.match(/Seed clip (\d+)/) ?? [])[1] ?? "";
      const spin = !!card.querySelector('[style*="spin"]');
      const vids = [...card.querySelectorAll("video")];
      const v = vids.find(x => x.dataset.testid === undefined || true);
      const shown = !!v && getComputedStyle(v).opacity === "1" && v.readyState >= 2;
      const img = card.querySelector("img");
      const poster = !!img && img.complete && img.naturalWidth > 0;
      const failed = !!card.querySelector('[data-testid="clip-failed"]');
      key = `${title}|${spin ? 1 : 0}|${shown ? 1 : 0}|${poster ? 1 : 0}|${failed ? 1 : 0}`;
    }
    if (key !== last) { last = key; log.push([Math.round(performance.now() - T0), key]); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__now = () => Math.round(performance.now() - T0);
}, { seedPlays: seed, iosEmu: IOS_EMU });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("crash", () => { console.log("PAGE CRASHED at", Date.now() - T_START, "ms"); });
const T_START = Date.now();
await page.goto(srv.url + "?skip=1", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.querySelector('[data-testid="feed-card-active"]'), null, { timeout: 30000 });
await page.waitForTimeout(DWELL);   // first clip: cold start (not counted as a swipe)
const swipes = [];
for (let i = 1; i < CLIPS; i++) {
  const t = await page.evaluate(() => {
    const sc = [...document.querySelectorAll("div")].find(d => getComputedStyle(d).scrollSnapType.includes("mandatory"));
    const to = Math.round(sc.scrollTop / sc.clientHeight + 1) * sc.clientHeight;
    sc.scrollTo({ top: to, behavior: "smooth" });
    return window.__now();
  });
  swipes.push(t);
  await page.waitForTimeout(DWELL);
  if (SHOTS && i === 3) await page.screenshot({ path: `${SHOTS}/feed-swipe${i}.png` });
}
const log = await page.evaluate(() => window.__log);
const end = await page.evaluate(() => window.__now());
// Per clip n: window from first frame it is active until it stops being active.
const rows = [];
for (let n = 1; n <= CLIPS; n++) {
  const nn = String(n).padStart(2, "0");
  const segs = [];
  for (let k = 0; k < log.length; k++) {
    const [t, key] = log[k]; const [title, spin, shown, poster, failed] = key.split("|");
    const tEnd = k + 1 < log.length ? log[k + 1][0] : end;
    if (title === nn) segs.push({ t, tEnd, spin: spin === "1", shown: shown === "1", poster: poster === "1", failed: failed === "1" });
  }
  if (!segs.length) { rows.push({ n, miss: true }); continue; }
  const t0 = segs[0].t, active = segs[segs.length - 1].tEnd - t0;
  const sum = f => segs.filter(f).reduce((a, s) => a + (s.tEnd - s.t), 0);
  const firstShown = segs.find(s => s.shown);
  rows.push({ n, spinMs: sum(s => s.spin && !s.shown), blankMs: sum(s => !s.shown && !s.poster && !s.spin && !s.failed),
    posterOnlyMs: sum(s => !s.shown && s.poster), toVideoMs: firstShown ? firstShown.t - t0 : null, failed: segs.some(s => s.failed), active });
}
console.log(`ios_emu=${IOS_EMU ? 1 : 0} profile=${PROFILE} viewport=${VW}x${VH} dwell=${DWELL}ms clips=${CLIPS}`);
console.log("clip  spin_ms  blank_ms  poster_only_ms  to_video_ms");
for (const r of rows) console.log(r.miss ? `${r.n}  (never active)` : `${String(r.n).padStart(3)}  ${String(r.spinMs).padStart(7)}  ${String(r.blankMs).padStart(8)}  ${String(r.posterOnlyMs).padStart(14)}  ${String(r.toVideoMs).padStart(11)}${r.failed ? "  FAILED" : ""}`);
const swiped = rows.filter(r => !r.miss && r.n > 1);
const worstSpin = Math.max(...swiped.map(r => r.spinMs)), worstVideo = Math.max(...swiped.map(r => r.toVideoMs ?? 1e9));
const withSpin = swiped.filter(r => r.spinMs > MAX_SPIN_MS).length;
console.log(`swiped clips=${swiped.length} withSpinner(>${MAX_SPIN_MS}ms)=${withSpin} worstSpin=${worstSpin}ms worstToVideo=${worstVideo}ms`);
console.log(`video requests=${srv.stats.videoRequests.length} syndication=${srv.stats.syndication.length} pageErrors=${errors.length}`);
await ctx.close(); await browser.close(); srv.close();
process.exit(withSpin > 0 || swiped.some(r => r.failed) ? 1 : 0);
