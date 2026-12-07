// Hold-for-2x glitch probe: traces every seek / src / load / currentTime write on the
// on-screen <video> through long, repeated, near-loop and during-scroll holds.
//   PB_WEB_URL=http://127.0.0.1:5200/ node qa/hold-glitch-probe.mjs
import { webkit, devices } from "playwright";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5200/";
const b = await webkit.launch();
const SEED = ["2069447298044620972", "2069095673417318780", "1980441997854011558"].map((id, i) => ({
  id: `user-seed${i}`, categoryId: "4", title: "clip " + i, platform: "twitter",
  sourceUrl: `https://x.com/CoachDanCasey/status/${id}`, savedAt: "Screen Game", liked: false, views: 0,
  addedAt: new Date(Date.now() - i * 3600e3).toISOString(), gradient: ["#1a2440", "#0d0d0f"] }));
const ctx = await b.newContext({ ...devices["iPhone 15 Pro"] });
await ctx.addInitScript(seed => {
  window.__posts = [];
  window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(m) } } };
  window.__pbShell = { version: "1.0.1", build: "11", caps: ["haptic", "share", "statusBar", "theme", "openURL"] };
  localStorage.setItem("playbook.onboarded.v1", "1");
  if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed)); }
  const log = (window.__trace = []); const T0 = performance.now();
  const L = (k, x) => log.push([Math.round(performance.now() - T0), k, x ?? ""]);
  const P = HTMLMediaElement.prototype;
  const ct = Object.getOwnPropertyDescriptor(P, "currentTime");
  Object.defineProperty(P, "currentTime", { get() { return ct.get.call(this); }, set(v) { L("SET currentTime", v + " from " + ct.get.call(this).toFixed(2) + " " + new Error().stack.split("\n")[1]?.slice(0, 60)); ct.set.call(this, v); } });
  const sd = Object.getOwnPropertyDescriptor(P, "src");
  Object.defineProperty(P, "src", { get() { return sd.get.call(this); }, set(v) { L("SET src", String(v).slice(-40)); sd.set.call(this, v); } });
  const pd = P.pause; P.pause = function () { if (this.dataset.testid !== undefined || true) L("pause()", new Error().stack.split("\n").slice(1,3).map(x=>x.slice(0,50)).join(" | ")); return pd.call(this); };
  const ld = P.load; P.load = function () { L("load()"); return ld.call(this); };
  const rd = Object.getOwnPropertyDescriptor(P, "playbackRate");
  Object.defineProperty(P, "playbackRate", { get() { return rd.get.call(this); }, set(v) { L("SET rate", v); rd.set.call(this, v); } });
  for (const ev of ["click", "pointerdown", "pointerup", "pointercancel", "touchcancel"]) document.addEventListener(ev, e => L("ptr " + ev, e.target.tagName + " " + (e.clientX|0) + "," + (e.clientY|0)), true);
  for (const ev of ["seeking", "seeked", "waiting", "stalled", "loadstart", "emptied", "ratechange", "ended", "pause", "play", "error"])
    document.addEventListener(ev, e => { if (e.target.tagName === "VIDEO") L("ev " + ev, e.target.currentTime.toFixed(2)); }, true);
}, SEED);
const page = await ctx.newPage();
await page.goto(BASE + "?skip=1", { waitUntil: "domcontentloaded" });
const active = () => page.evaluate(() => { const v = document.querySelector('[data-testid="clip-video-active"]'); return v ? { t: +v.currentTime.toFixed(2), d: +(v.duration || 0).toFixed(2), rate: v.playbackRate, paused: v.paused, src: v.currentSrc.slice(-30), ready: v.readyState, want: v.dataset.pbWant, ns: v.networkState, ended: v.ended } : null; });
for (let i = 0; i < 60; i++) { const a = await active(); if (a && !a.paused && a.t > 0.3) break; await page.waitForTimeout(250); }
console.log("start", JSON.stringify(await active()));
// sampler
await page.evaluate(() => { window.__samples = []; const T0 = performance.now(); setInterval(() => { const v = document.querySelector('[data-testid="clip-video-active"]'); if (v) window.__samples.push([Math.round(performance.now() - T0), +v.currentTime.toFixed(2), v.playbackRate, v.paused ? 1 : 0]); }, 100); });
const vp = page.viewportSize();
const down = async (fx, fy) => { await page.mouse.move(vp.width * fx, vp.height * fy); await page.mouse.down(); };
async function analyse(label) {
  const r = await page.evaluate(() => { const s = window.__samples; const jumps = []; for (let i = 1; i < s.length; i++) { const dt = s[i][1] - s[i - 1][1]; if (dt < -0.4) jumps.push({ at: s[i][0], from: s[i - 1][1], to: s[i][1], rate: s[i][2] }); } 
    // speed: progress per wall second over runs without jumps
    let adv = 0, wall = 0; for (let i = 1; i < s.length; i++) { const dt = s[i][1] - s[i - 1][1]; if (dt >= 0 && dt < 1 && !s[i][3]) { adv += dt; wall += (s[i][0] - s[i - 1][0]) / 1000; } }
    const tr = window.__trace.filter(x => /SET|seek|load|emptied|waiting|stalled|error|ended|ptr/.test(x[1])).slice(-60); window.__samples = []; window.__trace.length = 0;
    return { jumps, speed: +(adv / Math.max(wall, 0.001)).toFixed(2), tr }; });
  console.log(label, JSON.stringify(r), "want=" + await page.evaluate(() => document.querySelector('[data-testid="clip-video-active"]')?.dataset.pbWant));
  return r;
}
// 1. long hold 6 s
await page.waitForTimeout(1500); await analyse("warmup");
await down(0.85, 0.3); await page.waitForTimeout(6500); console.log("during-hold", JSON.stringify(await active()));
await page.mouse.up(); await page.waitForTimeout(500); await analyse("long-hold-6s");
// 2. repeated holds
for (let i = 0; i < 4; i++) { await down(0.85, 0.3); await page.waitForTimeout(900); await page.mouse.up(); await page.waitForTimeout(300); }
await analyse("repeated-x4");
// 3. near loop point: wait until within 1.2s of end then hold 3s (spans the wrap)
for (let i = 0; i < 200; i++) { const a = await active(); if (a && a.d && a.d - a.t < 1.3 && a.d - a.t > 0.9) break; await page.waitForTimeout(50); }
console.log("near-loop start", JSON.stringify(await active()));
await down(0.85, 0.3); await page.waitForTimeout(3500); await page.mouse.up(); await page.waitForTimeout(400); await analyse("near-loop");
// 4. during scroll: begin hold then drag
await down(0.85, 0.5); await page.waitForTimeout(700); await page.mouse.move(vp.width * 0.85, vp.height * 0.2, { steps: 8 }); await page.waitForTimeout(800);
console.log("after-drag", JSON.stringify(await active())); await page.mouse.up(); await page.waitForTimeout(1500); await analyse("hold-then-drag");
await page.waitForTimeout(3000);
console.log("final", JSON.stringify(await active()));
console.log("scroll", JSON.stringify(await page.evaluate(() => { const el = [...document.querySelectorAll("div")].find(d => d.style.scrollSnapType?.startsWith("y")); return { top: el.scrollTop, h: el.clientHeight, pill: !!document.querySelector('[data-testid="speed-pill"]'), failed: !!document.querySelector('[data-testid="clip-failed"]') }; })));
console.log("final-trace", JSON.stringify(await page.evaluate(() => window.__trace.filter(x=>/pause|SET|seek/.test(x[1])).slice(-8))));
await b.close();
