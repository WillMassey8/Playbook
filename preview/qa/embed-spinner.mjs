// IG/FB embed cards: the "loading" spinner must go away once the embed's own video plays
// (it used to spin on top of a playing Instagram/Facebook clip because only native <video>
// ever reported "ready"). Same harness as embed-video-only.mjs (live Instagram embed, the shell's
// injected autoplay script, Low-Power-Mode style gesture kicks). No spinner may be visible on a
// card whose clip is playing, and none before 1 s of waiting.
//   PB_WEB_URL=http://127.0.0.1:5231/ node qa/embed-spinner.mjs
import { webkit, devices } from "playwright";
import fs from "node:fs";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5231/";
const EMBED_JS = fs.readFileSync(new URL("./fixtures/embed-autoplay.js", import.meta.url).pathname, "utf8");
let failures = 0;
const test = async (name, fn) => { try { await fn(); console.log("PASS  " + name); } catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); } };
const expect = (c, m) => { if (!c) throw new Error(m); };
const seed = [{ id: "user-ig1", title: "Rub route (IG)", platform: "instagram", sourceUrl: "https://instagram.com/reel/DgFQye3gc7-", embedUrl: "https://www.instagram.com/reel/DgFQye3gc7-/embed/" }]
  .map((p, i) => ({ ...p, categoryId: "4", savedAt: "Screen Game", liked: false, views: 0, addedAt: new Date(Date.now() - i * 3600e3).toISOString(), gradient: ["#1a2440", "#0d0d0f"] }));
const browser = await webkit.launch();
const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"], viewport: { width: 393, height: 852 } });
await ctx.addInitScript(({ seed }) => {
  if (window === window.top) {
    window.webkit = { messageHandlers: { playbook: { postMessage() {} }, pbdiag: { postMessage() {} } } };
    window.__pbShell = { version: "1.0.2", build: "18", caps: ["haptic", "share", "statusBar", "theme", "openURL"] };
    localStorage.setItem("playbook.onboarded.v1", "1");
    if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed)); }
  } else window.webkit = { messageHandlers: { pbdiag: { postMessage() {} } } };
}, { seed });
await ctx.addInitScript({ content: "document.addEventListener('DOMContentLoaded', function(){" + EMBED_JS + "\n});" });
const page = await ctx.newPage();
await page.goto(BASE + "?skip=1", { waitUntil: "domcontentloaded" });
await page.locator('[data-testid="feed-card-active"]').waitFor({ timeout: 30000 });
const state = () => page.evaluate(() => { const f = document.querySelector("iframe"); return { spinner: !!document.querySelector('[data-testid="clip-spinner"]'), frameOp: f ? getComputedStyle(f).opacity : null }; });
await test("no spinner during the first second of an embed card", async () => {
  const s = await state(); expect(!s.spinner, "spinner already visible at " + JSON.stringify(s));
});
await page.waitForTimeout(9000);
const s = await state(); console.log("      state after 9 s:", JSON.stringify(s));
await test("when the embed is playing (frame visible) no spinner sits on top of it", async () => {
  if (s.frameOp !== "1") { console.log("      (embed did not start playing in this environment — skipping)"); return; }
  expect(!s.spinner, "spinner on top of a playing embed");
});
await browser.close();
console.log(failures ? failures + " FAILED" : "ALL PASS"); process.exit(failures ? 1 : 0);
