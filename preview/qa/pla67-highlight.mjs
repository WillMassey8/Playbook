// PLA-67: play highlight deep link QA on the local preview (iPhone viewport, headless Chrome).
//   PB_WEB_URL=http://127.0.0.1:5267/ SHOTS_DIR=/workspace/pla67/shots node qa/pla67-highlight.mjs
import { chromium, devices } from "playwright";
import fs from "node:fs";

const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5267/";
const SHOTS = process.env.SHOTS_DIR ?? "/workspace/pla67/shots";
fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox"] });
let failures = 0, passes = 0;
async function test(name, fn) {
  try { await fn(); passes++; console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n").slice(0, 3).join(" / ")); }
}
function expect(c, m) { if (!c) throw new Error(m); }

// Real clips from the live public feed pool.
const pool = await (await fetch("https://riwjijzjqfdsfocnzria.supabase.co/rest/v1/rpc/feed_pool", {
  method: "POST", headers: { apikey: "sb_publishable_dDyrNmILRObvGMTsDTLb2g_uj94nVXj", "Content-Type": "application/json" }, body: JSON.stringify({ max_rows: 1000 }),
})).json();
const autos = pool.filter(r => r.source_kind === "x_auto");
const trick = autos.find(r => r.category_name === "Trick Plays");
const screen = autos.find(r => r.category_name === "Screen Game");
const rpo = autos.find(r => (r.category_name ?? "").includes("RPO"));
console.log("targets:", trick.id, screen.id, rpo.id);

async function open(query = "") {
  const ctx = await browser.newContext({ userAgent: devices["iPhone 15 Pro"].userAgent, viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => {
    window.__qaEvents = [];
    window.addEventListener("pb-track", (e) => window.__qaEvents.push(e.detail));
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.onboarded.v1", "1");
    localStorage.setItem("playbook.tourDone.v1", "1");
    localStorage.setItem("playbook.schoolOnboardingDone.v1", "1");
  });
  const page = await ctx.newPage();
  await page.goto(BASE + query, { waitUntil: "domcontentloaded" });
  return { ctx, page };
}
const active = (page) => page.evaluate(() => {
  const el = document.querySelector('[data-testid="feed-card-active"]');
  return el ? { id: el.getAttribute("data-play-id"), url: el.getAttribute("data-source-url") } : null;
});
async function waitForClip(page, clipId, ms = 20000) {
  const end = Date.now() + ms;
  let last = null;
  while (Date.now() < end) {
    last = await active(page);
    if (last && last.id === "global-" + clipId) return last;
    await page.waitForTimeout(300);
  }
  throw new Error("active clip is " + JSON.stringify(last) + ", expected global-" + clipId);
}
const events = (page, name) => page.evaluate((n) => (window.__qaEvents || []).filter(e => e.event === n), name);

await test("?openClip=<clip id> opens the feed on that exact clip", async () => {
  const { ctx, page } = await open("?skip=1&openClip=" + trick.id);
  await waitForClip(page, trick.id);
  await page.waitForTimeout(2500);
  await page.screenshot({ path: SHOTS + "/deeplink_openClip_trick_play.png" });
  const opened = await events(page, "push_opened");
  expect(opened.length >= 1 && opened[0].props.clip_id === trick.id, "push_opened not tracked: " + JSON.stringify(opened));
  const viewed = await events(page, "clip_viewed_from_push");
  expect(viewed.length === 1 && viewed[0].props.clip_id === trick.id, "clip_viewed_from_push: " + JSON.stringify(viewed));
  await ctx.close();
});

await test("?openClip=<source_url> opens the feed on that exact clip", async () => {
  const { ctx, page } = await open("?skip=1&openClip=" + encodeURIComponent(screen.source_url));
  await waitForClip(page, screen.id);
  await ctx.close();
});

await test("simulated push tap (pb-deep-link playsave://feed?clip_id=...) opens that clip", async () => {
  const { ctx, page } = await open("?skip=1");
  await page.waitForSelector('[data-testid="feed-card-active"]', { timeout: 20000 });
  await page.waitForTimeout(1500);
  const before = await active(page);
  await page.evaluate((id) => {
    window.dispatchEvent(new CustomEvent("pb-deep-link", { detail: { href: "playsave://feed?clip_id=" + id + "&pk=highlight&pv=F2-W1&hf=F2&hw=W1&hs=7" } }));
  }, rpo.id);
  await waitForClip(page, rpo.id);
  const opened = await events(page, "push_opened");
  expect(opened.some(e => e.props.kind === "highlight" && e.props.variant === "F2-W1" && e.props.clip_id === rpo.id), "push_opened props: " + JSON.stringify(opened));
  console.log("      before:", JSON.stringify(before), "after:", JSON.stringify(await active(page)));
  await page.waitForTimeout(2000);
  await page.screenshot({ path: SHOTS + "/deeplink_push_tap_rpo.png" });
  await ctx.close();
});

await test("simulated native pb-push-opened event with clip_id opens that clip", async () => {
  const { ctx, page } = await open("?skip=1");
  await page.waitForSelector('[data-testid="feed-card-active"]', { timeout: 20000 });
  await page.waitForTimeout(1500);
  await page.evaluate((c) => {
    window.dispatchEvent(new CustomEvent("pb-push-opened", { detail: { kind: "highlight", clip_id: c.id, source_url: c.source_url, variant: "F3-W2" } }));
  }, screen);
  await waitForClip(page, screen.id);
  await ctx.close();
});

await test("cold start with __pbPendingDeepLink set by the shell opens that clip", async () => {
  const ctx = await browser.newContext({ userAgent: devices["iPhone 15 Pro"].userAgent, viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  await ctx.addInitScript((id) => {
    window.__pbPendingDeepLink = "playsave://feed?clip_id=" + id + "&pk=highlight&pv=F1-W3";
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.onboarded.v1", "1");
    localStorage.setItem("playbook.tourDone.v1", "1");
    localStorage.setItem("playbook.schoolOnboardingDone.v1", "1");
  }, trick.id);
  const page = await ctx.newPage();
  await page.goto(BASE + "?skip=1", { waitUntil: "domcontentloaded" });
  await waitForClip(page, trick.id);
  await ctx.close();
});

await test("a plain feed open (no push) does not jump and tracks no push_opened", async () => {
  const { ctx, page } = await open("?skip=1");
  await page.waitForSelector('[data-testid="feed-card-active"]', { timeout: 20000 });
  await page.waitForTimeout(2000);
  const opened = await events(page, "push_opened");
  expect(opened.filter(e => e.props.kind === "highlight").length === 0, "unexpected highlight push_opened");
  await ctx.close();
});

await test("save after opening a highlight push is tracked as save_after_push_open", async () => {
  const { ctx, page } = await open("?skip=1&openClip=" + trick.id);
  await waitForClip(page, trick.id);
  await page.waitForTimeout(1500);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-free-saved")));
  const saved = await events(page, "save_after_push_open");
  expect(saved.some(e => e.props.kind === "highlight" && e.props.clip_id === trick.id), "save_after_push_open: " + JSON.stringify(saved));
  await ctx.close();
});

await browser.close();
console.log("\n" + passes + " passed, " + failures + " failed");
process.exit(failures ? 1 : 0);
