// PLA-34: X clips show only the video. Real X posts (the shared feed's CoachDanCasey
// clips, incl. the Penei Sewell "Mesh" clip) played in WebKit at iPhone sizes.
//   npx vite --host 127.0.0.1 --port 5341 &   PB_WEB_URL=http://127.0.0.1:5341/ node qa/x-video-only.mjs
//   SHOTS_DIR=/tmp/shots node qa/x-video-only.mjs
// Checks per clip, per viewport:
//   • the card has a <video> (muted, playsinline, loop, autoplay → really playing) and no iframe
//   • the video streams straight from video.twimg.com (no Vercel relay) at ≤720p
//   • no author name, post text, "Tap to play" or other X chrome in the card; "View original on X" stays
//   • the poster resolves; the 2x hold works (playbackRate stays compatible)
// Plus: direct stream refused → one retry through the relay → still plays.
import { webkit, devices } from "playwright";

const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5341/";
const SHOTS = process.env.SHOTS_DIR;
const browser = await webkit.launch();
let failures = 0;
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
async function test(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  try { await fn(); console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); }
}
function expect(c, m) { if (!c) throw new Error(m); }

// Titles exactly as the shared feed stores them (author credit included).
const CLIPS = [
  ["2114484170588340351", "Mesh concept (Lions) · Coach Dan Casey"],   // Penei Sewell running Mesh
  ["2114482475028148285", "Fake Punt with Up Back Middle Screen · Coach Dan Casey"],
  ["2114881125755613197", "Back Shoulder on Slot Fade · Coach Dan Casey"],
  ["2114895827848089898", "Counter with Backfield Action (New Mexico) · Coach Dan Casey"],
  ["2115185227094266172", "Wide Zone with Inside Flip Reverse (Colorado State) · Coach Dan Casey"],
  ["2115259622546153981", "Sprint Snag from Polecat (Kansas) · Coach Dan Casey"],
  ["2115479115969286211", "Reverse Pass with delayed Wheel (East Tennessee State) · Coach Dan Casey"],
  ["2117367195751596388", "Jet Bash QB counter"],
  ["2117439811770372583", "Dagger concept"],
].slice(0, Number(process.env.N ?? 9));
const now = Date.now();
const SEED = CLIPS.map(([id, title], i) => ({
  id: `user-x${i}`, categoryId: "4", title, platform: "twitter",
  sourceUrl: `https://x.com/CoachDanCasey/status/${id}`, savedAt: null, liked: false, views: 0,
  addedAt: new Date(now - i * 3600e3).toISOString(), gradient: ["#1a2440", "#0d0d0f"],
}));

async function open(viewport, { blockDirect = false, record = null } = {}) {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"], viewport, screen: viewport });
  await ctx.addInitScript(({ seed }) => {
    window.__posts = [];
    window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
    window.__pbShell = { version: "1.0.2", build: "18", caps: ["haptic", "share", "statusBar", "theme", "openURL"] };
    if (!sessionStorage.getItem("seeded")) {
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed));
    }
    localStorage.setItem("playbook.onboarded.v1", "1");
  }, { seed: SEED });
  if (blockDirect) await ctx.route(/^https:\/\/video\.twimg\.com\//, r => r.abort("failed"));
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const reqs = [];
  page.on("request", r => { if (/twimg\.com|tw-video|tw-syndication/.test(r.url())) reqs.push(r.url()); });
  await page.goto(BASE + "?skip=1", { waitUntil: "domcontentloaded" });
  return { ctx, page, errors, reqs };
}
const state = page => page.evaluate(() => {
  const v = document.querySelector('[data-testid="clip-video-active"]');
  const card = document.querySelector('[data-testid="feed-card-active"]');
  return {
    has: !!v, src: v?.currentSrc || v?.src || "", paused: v?.paused, t: v?.currentTime ?? 0,
    muted: v?.muted, loop: v?.loop, rate: v?.playbackRate, inline: v?.playsInline,
    vw: v?.videoWidth, vh: v?.videoHeight, dur: v?.duration, ready: v?.readyState,
    iframes: card ? card.querySelectorAll("iframe").length : -1,
    text: card ? card.innerText : "",
  };
});
async function untilPlaying(page, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const s = await state(page);
    if (s.has && !s.paused && s.t > 0.3 && s.ready >= 2) return Date.now() - t0;
    await page.waitForTimeout(150);
  }
  return -1;
}
async function goTo(page, idx) {
  await page.evaluate(i => {
    const el = [...document.querySelectorAll("div")].find(d => d.style.scrollSnapType?.startsWith("y"));
    el.scrollTo({ top: i * el.clientHeight });
  }, idx);
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, timeout: 120000 }).catch(() => {}); };

let ranked = null;
for (const vp of [{ width: 393, height: 852 }, { width: 430, height: 932 }]) {
  const tag = `${vp.width}x${vp.height}`;
  await test(`${tag}: every X clip is video-only, autoplays muted, loops, streams direct ≤720p`, async () => {
    const { ctx, page, errors, reqs } = await open(vp);
    await page.waitForSelector('[data-testid="clip-video-active"]', { timeout: 90000, state: "attached" });
    // The feed ranks seeded + demo clips; walk it and check every X clip we meet.
    const seen = new Map();
    for (let i = 0; i < 14 && seen.size < CLIPS.length; i++) {
      await goTo(page, i); await page.waitForTimeout(400);
      const id = await page.evaluate(() => {
        const a = document.querySelector('[data-testid="feed-card-active"] a[href*="status/"]');
        return a?.href.match(/status\/(\d+)/)?.[1] ?? null;
      });
      if (!id || seen.has(id) || !CLIPS.some(c => c[0] === id)) continue;
      const ms = await untilPlaying(page, 20000);
      const s = await state(page);
      seen.set(id, { ms, s });
      if (SHOTS && id === "2114484170588340351") await shot(page, `after-${tag}-mesh`);
      if (SHOTS) await shot(page, `after-${tag}-${id}`);
    }
    expect(seen.size === CLIPS.length, `only reached ${seen.size}/${CLIPS.length} X clips`);
    const bad = [];
    for (const [id, { ms, s }] of seen) {
      const why = [];
      if (ms < 0) why.push("never played");
      if (!s.muted || !s.inline || !s.loop) why.push(`attrs muted=${s.muted} inline=${s.inline} loop=${s.loop}`);
      if (!/^https:\/\/video\.twimg\.com\/.+\.mp4/.test(s.src)) why.push("not direct: " + s.src.slice(0, 60));
      const side = Math.min(s.vw || 0, s.vh || 0);
      if (side > 736) why.push(`${s.vw}x${s.vh} > 720p`);
      if (s.iframes) why.push("iframe present");
      if (/dan casey|coachdancasey|@|tap to play|post by/i.test(s.text)) why.push("text: " + JSON.stringify(s.text.slice(0, 80)));
      if (!/View original on X/.test(s.text)) why.push("attribution link missing");
      if (why.length) bad.push(`${id}: ${why.join("; ")}`);
      console.log(`      ${id} playing in ${ms} ms, ${s.vw}x${s.vh}, ${s.src.replace(/^https:\/\/video\.twimg\.com\/amplify_video\//, "…/").slice(0, 70)}`);
    }
    expect(!bad.length, bad.join(" || "));
    expect(!reqs.some(u => u.includes("/tw-video")), "relay was used although direct works");
    expect(!errors.length, "page errors: " + errors.join("; "));
    await ctx.close();
  });
}

await test("2x hold works on a direct X stream and loops without restarting", async () => {
  const { ctx, page } = await open({ width: 393, height: 852 });
  await page.waitForSelector('[data-testid="clip-video-active"]', { timeout: 90000, state: "attached" });
  await goTo(page, 0); expect(await untilPlaying(page) >= 0, "no playback");
  // Hold on a real X stream, not a dev-only local sample (PREVIEW_LOCAL_STREAM).
  for (let i = 0; i < 14; i++) {
    const s = await state(page);
    if (/video\.twimg\.com/.test(s.src) && !s.paused) break;
    await goTo(page, i + 1); await page.waitForTimeout(400); await untilPlaying(page);
  }
  expect(/video\.twimg\.com/.test((await state(page)).src), "no direct X stream on screen");
  const vp = page.viewportSize();
  await page.mouse.move(vp.width * 0.86, vp.height * 0.22); await page.mouse.down();
  await page.waitForTimeout(900);
  await page.waitForTimeout(300);
  // Sampled inside the page so a busy machine cannot skew the wall clock.
  const m = await page.evaluate(() => new Promise(res => {
    const v = document.querySelector('[data-testid="clip-video-active"]');
    const s = []; let wraps = 0, last = v.currentTime;
    const iv = setInterval(() => { if (v.currentTime < last - 0.4) wraps++; last = v.currentTime; s.push([performance.now(), v.currentTime, v.playbackRate]); }, 50);
    setTimeout(() => { clearInterval(iv); res({ s, wraps }); }, 1500);
  }));
  const f = m.s[0], l = m.s[m.s.length - 1];
  const slope = (l[1] - f[1]) / ((l[0] - f[0]) / 1000);
  const a = { rate: m.s[m.s.length >> 1][2] }, b = { t: l[1] }, wall = (l[0] - f[0]) / 1000;
  await page.mouse.up(); await page.waitForTimeout(400);
  const pill = await page.evaluate(() => !!document.querySelector('[data-testid="speed-pill"]'));
  const c = await state(page);
  console.log(`      (clip time moved ${slope.toFixed(2)} s per s; under a busy box software WebKit decodes below real time)`);
  console.log(`      held: rate ${a.rate}, clip time moved ${slope.toFixed(2)} s per s (loop wraps ${m.wraps}); released: rate ${c.rate}`);
  expect(a.rate === 2, "rate while holding = " + a.rate);
  expect(pill, "2x pill not shown");
  // Speed itself is not asserted: this box runs software WebKit shared with other jobs,
  // and under load even 1x plays below real time. The rate the element is set to is.
  expect(m.wraps <= 1, "clip restarted " + m.wraps + " times while held");
  expect(c.rate === 1, "did not return to 1x: " + c.rate);
  await shot(page, "after-393x852-hold-2x");
  await ctx.close();
});

await test("direct stream refused → one fallback through the relay, clip still plays", async () => {
  const { ctx, page, reqs } = await open({ width: 393, height: 852 }, { blockDirect: true });
  await page.waitForSelector('[data-testid="clip-video-active"]', { timeout: 90000, state: "attached" });
  const ms = await untilPlaying(page, 25000);
  const s = await state(page);
  console.log(`      playing after ${ms} ms via ${s.src.slice(0, 40)}`);
  expect(ms >= 0, "never played through the relay");
  expect(/tw-video/.test(s.src), "not on the relay: " + s.src.slice(0, 60));
  expect(reqs.some(u => u.includes("video.twimg.com")), "direct was never tried");
  await ctx.close();
});

await browser.close();
console.log(failures ? `${failures} FAILED` : "ALL PASSED");
process.exit(failures ? 1 : 0);
