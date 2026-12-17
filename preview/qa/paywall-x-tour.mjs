// PLA-42 follow-up: closing the onboarding paywall with X (free plan) must start the first-run tour,
// even when this device already finished/skipped a tour before (playbook.tourDone.v1 = 1).
//   PB_WEB_URL=https://playbook-pink.vercel.app/ SHOTS_DIR=/workspace/playsave-status/pla42/live node qa/paywall-x-tour.mjs
import { webkit, devices } from "playwright";
import fs from "fs";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5343/";
const SHOTS = process.env.SHOTS_DIR;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const VW = 390, VH = 844;
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const browser = await webkit.launch();
let failures = 0, passes = 0;
const expect = (c, m) => { if (!c) throw new Error(m); };
async function test(name, fn) {
  try { await fn(); passes++; console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " - " + String(e.message).split("\n")[0]); }
}
const shot = async (p, n, wait = 700) => { if (SHOTS) { await p.waitForTimeout(wait); await p.screenshot({ path: SHOTS + "/" + n + ".png" }); } };
const CAPS = ["haptic", "share", "shareSetup", "haptics2", "splashHandoff", "statusBar", "theme"];
const QS = { name: "Heh", role: "Head coach", level: "High school", side: "Offense", sources: ["Instagram"], habit: "Group chat", goals: ["Save plays I find"], label: "", labelCat: null, promo: "" };

/** Signed-in coach sitting on an onboarding step. priorTourDone = this device already did a tour before. */
async function onboarding(step, { priorTourDone = false, pro = false } = {}) {
  const ctx = await browser.newContext({ userAgent: devices["iPhone 15 Pro"].userAgent, viewport: { width: VW, height: VH }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  const user = { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated" };
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(user) }));
  await ctx.route(/posthog/, r => r.fulfill({ status: 200, body: "{}" }));
  await ctx.addInitScript(({ step, caps, key, user, QS, priorTourDone, pro }) => {
    window.__posts = [];
    window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
    window.__pbShell = { version: "1.0.2", build: "19", caps };
    if (pro) window.__pbPro = true;
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.onboarding.v2", JSON.stringify({ step, ...QS }));
    if (priorTourDone) localStorage.setItem("playbook.tourDone.v1", "1");
    if (pro) localStorage.setItem("playbook.isPro", "1");
    const exp = Math.floor(Date.now() / 1000) + 86400;
    localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400, expires_at: exp, user }));
  }, { step, caps: CAPS, key: AUTH_KEY, user, QS, priorTourDone, pro });
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", e => errors.push(String(e.message)));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="onboarding"]').waitFor({ timeout: 25000 });
  await page.evaluate(() => window.__pbSplashRelease?.());
  await page.waitForTimeout(600);
  return { ctx, page, errors };
}
const where = p => p.evaluate(() => ({
  tour: !!document.querySelector('[data-testid="first-run-tour"]'),
  swipe: !!document.querySelector('[data-testid="tour-swipe"]'),
  welcome: !!document.querySelector('[data-testid="welcome-aboard"]'),
  playbookTab: !!document.querySelector('button[aria-label="Playbook"][aria-current="page"]'),
  feedTab: !!document.querySelector('button[aria-label="Feed"][aria-current="page"]'),
  done: localStorage.getItem("playbook.tourDone.v1"), pending: localStorage.getItem("playbook.tourPending.v1"),
}));
const purchaseResult = (page, detail) => page.evaluate(d => window.dispatchEvent(new CustomEvent("pb-purchase-result", { detail: d })), detail);
async function swipeUp(page) {
  for (let k = 0; k < 3; k++) {
    await page.mouse.move(VW / 2, VH * 0.7); await page.mouse.down();
    await page.mouse.move(VW / 2, VH * 0.5, { steps: 6 }); await page.mouse.move(VW / 2, VH * 0.3, { steps: 6 }); await page.mouse.up();
    try { await page.getByTestId("tour-save").waitFor({ timeout: 3000 }); return; } catch { /* retry */ }
  }
  throw new Error("swipe did not advance the tour");
}
async function speedDrill(page) {
  for (const id of ["tour-hold-slow", "tour-hold-fast"]) {
    const t = page.getByTestId(id); await t.waitFor({ timeout: 5000 });
    const b = await t.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down();
    await page.waitForTimeout(1300); await page.mouse.up(); await page.waitForTimeout(500);
  }
  await page.getByTestId("tour-speed-done").waitFor({ timeout: 4000 });
}

await test("free plan: onboarding paywall X -> interactive tour starts on Feed right away (device had finished a tour before)", async () => {
  const s = await onboarding("paywall", { priorTourDone: true });
  await s.page.getByTestId("qs-paywall-close").click();
  await s.page.waitForTimeout(1500);
  const w = await where(s.page);
  expect(!w.playbookTab, "X dropped the coach on the Playbook tab: " + JSON.stringify(w));
  expect(w.tour && w.swipe && w.feedTab, "tour did not start after X: " + JSON.stringify(w));
  expect(!w.welcome, "Pro 'You're in' pop-up shown to a free coach");
  await shot(s.page, "paywall-x-to-tour-start", 300);

  await swipeUp(s.page);
  await s.page.waitForTimeout(500); await shot(s.page, "paywall-x-tour-step", 300);
  const box = await s.page.getByTestId("tour-save").locator(".frt-glow").boundingBox();
  await s.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await s.page.getByTestId("picker").waitFor({ timeout: 5000 });
  await s.page.locator('[data-testid="picker-row"][data-cat="1"]').first().click();
  await s.page.getByTestId("picker-back").waitFor({ timeout: 3000 });
  await s.page.locator('[data-testid="picker-row"][data-cat="5"]').first().click();
  await s.page.getByTestId("tour-speed").waitFor({ timeout: 6000 });
  await s.page.waitForTimeout(800); await shot(s.page, "paywall-x-tour-speed-drill", 200);
  await speedDrill(s.page);
  await s.page.getByTestId("tour-playbook").waitFor({ timeout: 5000 });
  await s.page.getByTestId("tour-next").click();
  await s.page.getByTestId("tour-share").waitFor({ timeout: 3000 });
  await s.page.getByTestId("tour-notnow").click();
  await s.page.waitForTimeout(1500);
  let a = await where(s.page);
  expect(!a.tour && a.done === "1", "tour did not complete: " + JSON.stringify(a));

  await s.page.reload(); await s.page.waitForTimeout(5000);
  a = await where(s.page);
  expect(!a.tour, "tour came back after reload: " + JSON.stringify(a));

  // later in-app paywall (Profile -> Plan -> upgrade sheet): dismissing it must not re-trigger the tour
  await s.page.locator('button[aria-label="Profile"]').click(); await s.page.waitForTimeout(900);
  await s.page.getByText("Free", { exact: true }).first().click();
  await s.page.getByTestId("upgrade-sheet").waitFor({ timeout: 4000 });
  await s.page.getByTestId("upgrade-sheet").getByText("Not now").click();
  await s.page.waitForTimeout(800);
  expect(await s.page.getByTestId("upgrade-sheet").count() === 0, "upgrade sheet did not close");
  await s.page.locator('button[aria-label="Feed"]').click(); await s.page.waitForTimeout(2500);
  a = await where(s.page);
  expect(!a.tour, "later in-app paywall dismiss re-triggered the tour: " + JSON.stringify(a));
  expect(s.errors.length === 0, "page errors: " + s.errors.join(" | "));
  await s.ctx.close();
});

await test("free plan: onboarding paywall X on a fresh device -> tour starts", async () => {
  const s = await onboarding("paywall");
  await s.page.getByTestId("qs-paywall-close").click();
  await s.page.getByTestId("tour-swipe").waitFor({ timeout: 8000 });
  const w = await where(s.page);
  expect(w.feedTab && !w.welcome, "not on feed tour: " + JSON.stringify(w));
  await s.ctx.close();
});

await test("Pro purchase on the onboarding paywall (device had finished a tour before) -> You're in -> tour", async () => {
  const s = await onboarding("paywall", { priorTourDone: true });
  await s.page.getByTestId("qs-subscribe").click();
  await purchaseResult(s.page, { success: true, plan: "annual" });
  const w = s.page.getByTestId("welcome-aboard");
  await w.waitFor({ timeout: 4000 });
  await s.page.getByTestId("welcome-continue").click();
  await s.page.getByTestId("tour-swipe").waitFor({ timeout: 8000 });
  expect(await s.page.getByTestId("welcome-aboard").count() === 0, "welcome still open");
  await s.ctx.close();
});

await test("Pro restore on the onboarding paywall (device had finished a tour before) -> tour", async () => {
  const s = await onboarding("paywall", { priorTourDone: true });
  await s.page.getByTestId("qs-restore").click();
  await purchaseResult(s.page, { success: true, plan: "restore" });
  const w = s.page.getByTestId("welcome-aboard");
  if (await w.waitFor({ timeout: 3000 }).then(() => true).catch(() => false)) await s.page.getByTestId("welcome-continue").click();
  await s.page.getByTestId("tour-swipe").waitFor({ timeout: 8000 });
  await s.ctx.close();
});

await test("promo code redeemed (signed in + Pro) -> Continue skips the paywall -> tour", async () => {
  const s = await onboarding("promo", { priorTourDone: true, pro: true });
  await s.page.getByTestId("qs-promo-continue").click();
  await s.page.waitForTimeout(800);
  if (await s.page.getByTestId("welcome-aboard").count()) await s.page.getByTestId("welcome-continue").click();
  await s.page.getByTestId("tour-swipe").waitFor({ timeout: 8000 });
  const w = await where(s.page);
  expect(w.feedTab, "not on feed: " + JSON.stringify(w));
  await s.ctx.close();
});

await test("paywall layout: Yearly pre-selected, Free visible and not selected, no scroll, dark status-bar text, no $0.96/trial", async () => {
  const s = await onboarding("paywall");
  const st = await s.page.evaluate(() => ({
    plan: document.querySelector('[data-testid="qs-paywall"]').dataset.plan,
    checked: [...document.querySelectorAll('[data-testid="qs-plans"] [role="radio"]')].map(e => [e.dataset.plan, e.getAttribute("aria-checked")]),
    scrollers: [...document.querySelectorAll('[data-testid="qs-paywall"] *')].filter(e => e.scrollHeight > e.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)).length,
    statusBar: window.__posts.filter(p => p.type === "statusBar").map(p => p.style),
    text: document.querySelector('[data-testid="qs-paywall"]').innerText,
  }));
  expect(st.plan === "annual" && st.checked.find(c => c[0] === "annual")?.[1] === "true", "Yearly not pre-selected: " + JSON.stringify(st.checked));
  expect(st.checked.find(c => c[0] === "free")?.[1] === "false" && st.checked.find(c => c[0] === "weekly")?.[1] === "false", "Free/Weekly pre-selected: " + JSON.stringify(st.checked));
  expect(/\$49\.99/.test(st.text) && /Save 81%/.test(st.text) && /\$4\.99/.test(st.text) && /\$0\b/.test(st.text) && /5 saves or shares/.test(st.text), "plan copy: " + st.text);
  expect(!/\$0\.96|monthly|per month|trial|steal/i.test(st.text), "forbidden copy");
  expect(/Renews until you cancel/.test(st.text) && /Terms/.test(st.text) && /Privacy/.test(st.text) && /Restore/.test(st.text), "disclosure/legal missing");
  expect(st.scrollers === 0, "paywall scrolls vertically");
  expect(st.statusBar.length && st.statusBar[st.statusBar.length - 1] === "dark", "status bar not dark text on chalk paywall: " + JSON.stringify(st.statusBar));
  await shot(s.page, "paywall-sleek-yearly-default", 300);
  await s.page.getByTestId("qs-plan-free").click(); await s.page.waitForTimeout(300);
  expect((await s.page.getByTestId("qs-subscribe").innerText()).trim() === "Continue with Free", "CTA did not become Continue with Free");
  await shot(s.page, "paywall-sleek-free-selected", 300);
  await s.page.getByTestId("qs-plan-weekly").click(); await s.page.waitForTimeout(200);
  expect(/\$4\.99 per week\. Billed weekly\./.test(await s.page.getByTestId("qs-paywall-disclosure").innerText()), "weekly disclosure");
  await s.ctx.close();
});

await test("free plan: select Free -> Continue with Free -> interactive tour on Feed (device had finished a tour before), no purchase/restore posted", async () => {
  const s = await onboarding("paywall", { priorTourDone: true });
  await s.page.getByTestId("qs-plan-free").click(); await s.page.waitForTimeout(200);
  await s.page.getByTestId("qs-subscribe").click();
  await s.page.waitForTimeout(1500);
  const w = await where(s.page);
  expect(!w.playbookTab && w.tour && w.swipe && w.feedTab, "Free CTA did not start the tour on Feed: " + JSON.stringify(w));
  expect(!w.welcome, "Pro pop-up shown for Free");
  const posts = await s.page.evaluate(() => window.__posts.map(p => p.type));
  expect(!posts.includes("purchase") && !posts.includes("restore"), "Free CTA posted purchase/restore: " + posts.join(","));
  expect(!(await s.page.evaluate(() => localStorage.getItem("playbook.isPro") === "1")), "Free set Pro");
  await shot(s.page, "paywall-free-cta-to-tour-start", 200);
  await s.ctx.close();
});

await browser.close();
console.log(passes + " passed, " + failures + " failed");
process.exit(failures ? 1 : 0);
