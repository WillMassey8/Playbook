// Records (1) a 6 s hold-for-2x with a position/rate readout (no restart) and
// (2) autoplay under simulated Low Power Mode with no "Tap to play".
//   PB_WEB_URL=http://127.0.0.1:5200/ OUT=/tmp/rec node qa/record-evidence.mjs
import { webkit, devices } from "playwright";
import fs from "node:fs";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5200/"; const OUT = process.env.OUT ?? "/tmp/rec";
fs.mkdirSync(OUT, { recursive: true });
const SEED = ["2069447298044620972", "2069095673417318780"].map((id, i) => ({
  id: `user-seed${i}`, categoryId: "4", title: "clip " + i, platform: "twitter", sourceUrl: `https://x.com/CoachDanCasey/status/${id}`,
  savedAt: "Screen Game", liked: false, views: 0, addedAt: new Date(Date.now() - i * 3600e3).toISOString(), gradient: ["#1a2440", "#0d0d0f"] }));
const b = await webkit.launch();
async function session(name, { lpm }) {
  const ctx = await b.newContext({ ...devices["iPhone 15 Pro"], recordVideo: { dir: `${OUT}/${name}`, size: { width: 393, height: 852 } } });
  await ctx.addInitScript(({ seed, lpm }) => {
    window.__posts = []; window.__gesture = false;
    window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(m) } } };
    window.__pbShell = { version: "1.0.1", build: "11", caps: ["haptic", "share", "statusBar", "theme", "openURL"] };
    localStorage.setItem("playbook.onboarded.v1", "1");
    if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed)); }
    if (lpm) { const real = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () { if (!window.__gesture && this.dataset.pbLpmOk !== "1") return Promise.reject(new DOMException("The request is not allowed by the user agent", "NotAllowedError")); this.dataset.pbLpmOk = "1"; return real.call(this); }; }
    // readout for the recording only
    addEventListener("DOMContentLoaded", () => { const d = document.createElement("div"); d.style.cssText = "position:fixed;top:64px;left:8px;z-index:99999;font:600 13px ui-monospace,monospace;color:#0f0;background:rgba(0,0,0,.65);padding:4px 8px;border-radius:6px;pointer-events:none"; document.body.append(d);
      setInterval(() => { const v = document.querySelector('[data-testid="clip-video-active"]'); d.textContent = v ? `t=${v.currentTime.toFixed(2)}s  rate=${v.playbackRate}x  ${v.paused ? "PAUSED" : "playing"}` : "no clip"; }, 50); });
  }, { seed: SEED, lpm });
  const page = await ctx.newPage(); await page.goto(BASE + "?skip=1", { waitUntil: "domcontentloaded" });
  return { ctx, page };
}
const vid = async (ctx, page, name) => { const v = page.video(); await ctx.close(); fs.renameSync(await v.path(), `${OUT}/${name}.webm`); };
// 1. 6 s hold
{ const { ctx, page } = await session("hold", { lpm: false });
  for (let i = 0; i < 80; i++) { if (await page.evaluate(() => { const v = document.querySelector('[data-testid="clip-video-active"]'); return v && !v.paused && v.currentTime > 0.8; })) break; await page.waitForTimeout(250); }
  await page.waitForTimeout(1000);
  const vp = page.viewportSize(); await page.mouse.move(vp.width * 0.86, vp.height * 0.22); await page.mouse.down();
  await page.waitForTimeout(6500); await page.mouse.up(); await page.waitForTimeout(2500); await vid(ctx, page, "hold-2x-6s"); }
// 2. Low Power Mode: no tap, no label, the shell's kick starts it
{ const { ctx, page } = await session("lpm", { lpm: true });
  await page.waitForTimeout(4000);
  await page.evaluate(() => { window.__gesture = true; try { window.__pbKick(); } finally { window.__gesture = false; } });
  await page.waitForTimeout(5000); await vid(ctx, page, "autoplay-lpm-no-tap"); }
await b.close();
