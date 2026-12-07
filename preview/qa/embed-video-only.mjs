// IG/FB clips in the feed must look like an X clip: only the video, never the
// platform's own UI, in every state (loading, Low Power Mode blocked, playing).
// Loads the live Instagram embed in real WebKit with the iOS shell's injected
// script (ios EmbedAutoplay.swift, extracted to shell-patch/embed-autoplay.js)
// and simulates iOS Low Power Mode + the shell's evaluateJavaScript "gesture kick".
//   PB_WEB_URL=http://127.0.0.1:5200/ EMBED_JS=/path/embed-autoplay.js SHOTS_DIR=/tmp/s node qa/embed-video-only.mjs
import { webkit, devices } from "playwright";
import fs from "node:fs";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5200/";
const EMBED_JS = fs.readFileSync(process.env.EMBED_JS ?? new URL("./fixtures/embed-autoplay.js", import.meta.url).pathname, "utf8");
const SHOTS = process.env.SHOTS_DIR; const TAG = process.env.TAG ?? "after";
const KICK = process.env.NO_KICK ? false : true;
let failures = 0;
async function test(name, fn) { try { await fn(); console.log("PASS  " + name); } catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); } }
const expect = (c, m) => { if (!c) throw new Error(m); };
const SEED = [
  { id: "user-ig1", title: "Rub route (IG)", platform: "instagram", sourceUrl: "https://instagram.com/reel/DgFQye3gc7-", embedUrl: "https://www.instagram.com/reel/DgFQye3gc7-/embed/" },
  { id: "user-fb1", title: "FB clip", platform: "facebook", sourceUrl: "https://facebook.com/coachdancasey/videos/1807168310331801" },
].map((p, i) => ({ ...p, categoryId: "4", savedAt: "Screen Game", liked: false, views: 0, addedAt: new Date(Date.now() - i * 3600e3).toISOString(), gradient: ["#1a2440", "#0d0d0f"] }));
const browser = await webkit.launch();
const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
await ctx.addInitScript(({ seed }) => {
  // iOS Low Power Mode: play() outside a user gesture is rejected (WebKit MediaElementSession).
  window.__gesture = false;
  const real = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (!window.__gesture && this.dataset.pbLpmOk !== "1") return Promise.reject(new DOMException("The request is not allowed by the user agent", "NotAllowedError"));
    this.dataset.pbLpmOk = "1"; return real.call(this);
  };
  if (window === window.top) {
    window.__posts = [];
    window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(m) }, pbdiag: { postMessage() {} } } };
    window.__pbShell = { version: "1.0.1", build: "11", caps: ["haptic", "share", "statusBar", "theme", "openURL"] };
    localStorage.setItem("playbook.onboarded.v1", "1");
    if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed)); }
  } else {
    window.webkit = { messageHandlers: { pbdiag: { postMessage() {} } } };
  }
}, { seed: SEED });
// The shell's WKUserScript (forMainFrameOnly:false, atDocumentEnd) — injected as a script, not eval (IG's CSP).
await ctx.addInitScript({ content: "document.addEventListener('DOMContentLoaded', function(){" + EMBED_JS + "\n});" });
const page = await ctx.newPage();
await page.goto(BASE + "?skip=1", { waitUntil: "domcontentloaded" });
const shot = n => SHOTS ? page.screenshot({ path: `${SHOTS}/${TAG}-${n}.png` }) : null;
const igFrame = () => page.frames().find(f => /instagram\.com\/.*embed/.test(f.url()));
const frameState = () => page.evaluate(() => { const f = document.querySelector("iframe"); return f ? { op: getComputedStyle(f).opacity, pe: getComputedStyle(f).pointerEvents, src: f.src.slice(0, 60) } : null; });
const visibleChrome = async () => { const f = igFrame(); if (!f) return -1; return f.evaluate(() => [...document.body.querySelectorAll("*")].filter(e => !(e instanceof HTMLVideoElement) && getComputedStyle(e).visibility === "visible" && (e.innerText || "").trim() && ![...e.children].some(c => c.contains(e) )).filter(e => e.children.length === 0 || true).filter(e => !e.querySelector("video")).length); };
await page.locator('[data-testid="feed-card-active"]').waitFor({ timeout: 30000 });
await page.waitForTimeout(6000);   // IG embed loads; autoplay refused (Low Power Mode)
await test("Low Power Mode, nothing tapped: the IG frame is invisible (poster/loading frame only, no IG UI)", async () => {
  const st = await frameState(); await shot("1-blocked");
  console.log("      " + JSON.stringify(st));
  expect(st && st.op === "0" && st.pe === "none", "IG frame visible or tappable: " + JSON.stringify(st));
  expect(!(await page.locator("text=/tap to play/i").count()), "a Tap to play label exists");
});
if (KICK) {
  // The shell's evaluateJavaScript runs as a user gesture → play() allowed in every frame.
  for (let i = 0; i < 5; i++) {
    await page.evaluate(() => { window.__gesture = true; try { window.__pbKick && window.__pbKick(); } finally { window.__gesture = false; } });
    for (const f of page.frames()) await f.evaluate(() => { window.__gesture = true; try { window.__pbKickEmbed && window.__pbKickEmbed(); } finally { window.__gesture = false; } }).catch(() => {});
    await page.waitForTimeout(1200);
  }
  await test("after the shell's gesture kick: the IG clip plays on its own, video only, no IG UI", async () => {
    const st = await frameState(); await shot("2-playing");
    const f = igFrame();
    const v = f && await f.evaluate(() => { const v = document.querySelector("video"); return v && { paused: v.paused, muted: v.muted, loop: v.loop, t: v.currentTime, r: v.getBoundingClientRect().toJSON() }; });
    console.log("      " + JSON.stringify(st) + " " + JSON.stringify(v));
    expect(v && !v.paused && v.muted && v.loop && v.t > 0, "IG video not playing/muted/looping");
    expect(st.op === "1" && st.pe === "none", "frame not shown: " + JSON.stringify(st));
    const chrome = await f.evaluate(() => [...document.querySelectorAll("body *")].filter(e => e.tagName !== "VIDEO" && getComputedStyle(e).visibility === "visible" && (e.textContent || "").trim() && !e.querySelector("video")).map(e => e.textContent.trim().slice(0, 30)));
    expect(chrome.length === 0, "IG UI still visible: " + JSON.stringify(chrome));
  });
}
await browser.close();
console.log(failures ? failures + " FAILED" : "ALL PASS");
process.exit(failures ? 1 : 0);
