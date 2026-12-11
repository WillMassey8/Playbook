// Hold-to-change-speed QA (PLA-31): top-right hold = 2x (unchanged), lower-middle hold above
// "View original on X" = 0.5x. Real WebKit on iPhone viewports, mock X backend (no network needed).
//   (cd preview && npx vite --host 127.0.0.1 --port 5231 &)
//   FIXTURES=… UPSTREAM=5231 VIEWPORT=393x852 SHOTS_DIR=/tmp/s node qa/feed-hold.mjs
import { webkit, devices } from "playwright";
import { startServer } from "./lib/throttle-server.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = process.env.FIXTURES ?? path.join(here, "fixtures-feed");
const UPSTREAM = +(process.env.UPSTREAM ?? 5231);
const [VW, VH] = (process.env.VIEWPORT ?? "393x852").split("x").map(Number);
const SHOTS = process.env.SHOTS_DIR;
const srv = await startServer({ dist: "", upstream: UPSTREAM, fixtures: FIXTURES, profile: "lte" });
const seed = Array.from({ length: 4 }, (_, i) => { const n = String(i + 1).padStart(2, "0");
  return { id: `user-seed${n}`, categoryId: "4", title: `Seed clip ${n}`, platform: "twitter",
    sourceUrl: `https://x.com/CoachDanCasey/status/21098493849972941${n}`, savedAt: "Screen Game", liked: false, views: 0,
    addedAt: new Date(Date.now() - i * 3600e3).toISOString(), gradient: ["#1a2440", "#0d0d0f"] }; });
const browser = await webkit.launch();
const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"], viewport: { width: VW, height: VH } });
await ctx.addInitScript(s => {
  window.__posts = [];
  window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
  window.__pbShell = { version: "1.0.2", build: "18", caps: ["haptic", "share", "statusBar", "theme", "openURL"] };
  localStorage.setItem("playbook.onboarded.v1", "1");
  if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem("playbook.userPlays.v1", JSON.stringify(s)); }
}, seed);
const page = await ctx.newPage();
const errors = []; page.on("pageerror", e => errors.push(e.message));
await page.goto(srv.url + "?skip=1");
let failures = 0;
const test = async (name, fn) => { try { await fn(); console.log("PASS  " + name); } catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); } };
const expect = (c, m) => { if (!c) throw new Error(m); };
const vid = () => page.evaluate(() => { const v = document.querySelector('[data-testid="clip-video-active"]');
  return v && { rate: v.playbackRate, paused: v.paused, t: v.currentTime, ready: v.readyState }; });
const pill = () => page.evaluate(() => document.querySelector('[data-testid="speed-pill"]')?.textContent?.trim() ?? null);
const hapticCount = () => page.evaluate(() => window.__posts.filter(m => m.type === "haptic").length);
await page.waitForFunction(() => { const v = document.querySelector('[data-testid="clip-video-active"]'); return v && !v.paused && v.currentTime > 0.4; }, null, { timeout: 30000 });
// geometry of the active card
const g = await page.evaluate(() => {
  const card = document.querySelector('[data-testid="feed-card-active"]');
  const r = x => { const b = x?.getBoundingClientRect(); return b && { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
  return { card: r(card), info: r(card.querySelector("[data-hold-info]")), anchor: r(card.querySelector("[data-hold-anchor]")) };
});
console.log("geometry", JSON.stringify(g));
const W = g.card.w, H = g.card.h;
const slowY = (g.card.t + H * 0.45 + (g.anchor.t - 8)) / 2;    // lower middle, above "View original"
const slowX = g.card.l + W * 0.38;
const fastX = g.card.l + W * 0.85, fastY = g.card.t + H * 0.25;
await test("geometry: slow zone sits between mid-screen and 'View original on X'", async () => {
  expect(g.anchor && g.info, "feed card is missing data-hold-info / data-hold-anchor");
  expect(slowY > g.card.t + H * 0.45 && slowY < g.anchor.t, `slowY ${slowY} not in zone`);
});
await test("2x hold (top-right): 2x pill, rate 2, haptic, release → 1x", async () => {
  const h0 = await hapticCount();
  await page.mouse.move(fastX, fastY); await page.mouse.down(); await page.waitForTimeout(650);
  const v = await vid();
  expect(v.rate === 2, "rate " + v.rate); expect((await pill())?.startsWith("2x"), "pill " + await pill());
  expect(await hapticCount() === h0 + 1, "haptic not sent once");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/hold-2x-${VW}.png` });
  await page.mouse.up(); await page.waitForTimeout(250);
  expect((await vid()).rate === 1 && (await pill()) === null, "did not return to 1x");
  expect(!(await vid()).paused, "release paused the clip");
});
await test("0.5x hold (lower-middle): 0.5x pill, rate 0.5, light haptic, plays at half speed, release → 1x", async () => {
  const h0 = await hapticCount();
  await page.mouse.move(slowX, slowY); await page.mouse.down(); await page.waitForTimeout(650);
  expect((await vid()).rate === 0.5, "rate " + (await vid()).rate);
  expect((await pill())?.startsWith("0.5x"), "pill " + await pill());
  const hp = await page.evaluate(() => window.__posts.filter(m => m.type === "haptic").at(-1));
  expect(hp?.style === "light" && await hapticCount() === h0 + 1, "haptic " + JSON.stringify(hp));
  const a = await vid(); await page.waitForTimeout(1000); const b = await vid();
  const speed = (b.t - a.t);   // media seconds advanced in 1.0 s wall time (may wrap at loop)
  expect(speed > 0.25 && speed < 0.8 || b.t < a.t, `advanced ${speed.toFixed(2)}s in 1s`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/hold-half-${VW}.png` });
  await page.mouse.up(); await page.waitForTimeout(250);
  expect((await vid()).rate === 1 && (await pill()) === null, "did not return to 1x");
  expect(!(await vid()).paused, "release paused the clip");
});
await test("quick tap in the slow zone still pauses / resumes (no speed change)", async () => {
  await page.mouse.click(slowX, slowY); await page.waitForTimeout(600);
  let v = await vid(); expect(v.paused && v.rate === 1, "tap did not pause: " + JSON.stringify(v));
  await page.mouse.click(slowX, slowY); await page.waitForTimeout(600);
  v = await vid(); expect(!v.paused && v.rate === 1, "second tap did not resume: " + JSON.stringify(v));
});
await test("moving before 400 ms cancels the hold (a scroll gesture is not a hold)", async () => {
  await page.mouse.move(slowX, slowY); await page.mouse.down(); await page.mouse.move(slowX, slowY - 60, { steps: 4 });
  await page.waitForTimeout(650);
  expect((await vid()).rate === 1 && (await pill()) === null, "hold started after moving");
  await page.mouse.up(); await page.waitForTimeout(700);
  if ((await vid()).paused) { await page.mouse.click(slowX, slowY); await page.waitForTimeout(400); }
});
await test("no hold on 'View original', the info block, the left edge, or the action buttons", async () => {
  const pts = [
    ["anchor", g.anchor.l + g.anchor.w / 2, g.anchor.t + g.anchor.h / 2],
    ["title under the link", g.card.l + W * 0.3, g.anchor.b + 22],
    ["Like button", ...(await page.evaluate(() => { const b = document.querySelector('[data-testid="feed-card-active"] button[aria-label="Like"]').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }))],
    ["left edge", g.card.l + W * 0.04, slowY],
    ["above mid-screen (left)", g.card.l + W * 0.3, g.card.t + H * 0.25],
  ];
  for (const [name, x, y] of pts) {
    await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(600);
    const r = (await vid()).rate, p = await pill();
    await page.mouse.up(); await page.waitForTimeout(500);
    await page.keyboard.press("Escape");
    if ((await vid())?.paused) { await page.mouse.click(slowX, slowY); await page.waitForTimeout(400); }
    expect(r === 1 && p === null, `${name}: rate ${r} pill ${p}`);
  }
});
await test("buttons keep working (Like toggles, no speed change)", async () => {
  // (the Like button toggled once above when it was clicked as a "no hold" target)
  const unlike = await page.locator('[data-testid="feed-card-active"] button[aria-label="Unlike"]').count();
  if (unlike) await page.locator('[data-testid="feed-card-active"] button[aria-label="Unlike"]').click();
  const like = page.locator('[data-testid="feed-card-active"] button[aria-label="Like"]');
  const before = await like.getAttribute("aria-label");
  await like.click(); await page.waitForTimeout(300);
  expect((await vid()).rate === 1, "rate changed");
  expect(await page.locator('[data-testid="feed-card-active"] button[aria-label="Unlike"]').count() === 1, "like did not toggle (was " + before + ")");
  await page.locator('[data-testid="feed-card-active"] button[aria-label="Unlike"]').click();
});
await test("while 0.5x is held the feed cannot scroll (touchmove is cancelled); when not held it can", async () => {
  const probe = () => page.evaluate(() => { const el = document.querySelector('[data-testid="feed-card-active"]');
    const ev = new Event("touchmove", { cancelable: true, bubbles: true }); el.dispatchEvent(ev); return ev.defaultPrevented; });
  expect(await probe() === false, "touchmove cancelled without a hold");
  await page.mouse.move(slowX, slowY); await page.mouse.down(); await page.waitForTimeout(650);
  const held = await probe();
  await page.mouse.up(); await page.waitForTimeout(300);
  expect(held === true, "touchmove not cancelled during hold");
  expect(await probe() === false, "touchmove still cancelled after release");
});
console.log(errors.length ? "pageErrors: " + errors.join(" | ") : "pageErrors: 0");
await ctx.close(); await browser.close(); srv.close();
process.exit(failures || errors.length ? 1 : 0);
