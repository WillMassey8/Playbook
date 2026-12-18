// PLA-45: a coach who enters first + last name in onboarding is greeted as "Coach {last name}".
// 390x844 mobile WebKit: type "Will Massey" on the name step, walk onboarding, sign in with email,
// check the paywall headline, the free-plan sheet, then finish the tour and check the Playbook home greeting.
//   PB_WEB_URL=http://127.0.0.1:5455/ SHOTS_DIR=/workspace/playsave-status/pla45/live node qa/pla45-coach-name.mjs
import { webkit, devices } from "playwright";
import fs from "fs";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5455/";
const SHOTS = process.env.SHOTS_DIR;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const VW = 390, VH = 844;
const browser = await webkit.launch();
let failures = 0, passes = 0;
const expect = (c, m) => { if (!c) throw new Error(m); };
async function test(name, fn) {
  try { await fn(); passes++; console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " - " + String(e.message).split("\n").slice(0, 6).join(" | ")); }
}
const shot = async (p, n, wait = 700) => { if (SHOTS) { await p.waitForTimeout(wait); await p.screenshot({ path: SHOTS + "/" + n + ".png" }); } };
const CAPS = ["haptic", "share", "shareSetup", "haptics2", "splashHandoff", "statusBar", "theme"];
const USER = { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated", user_metadata: {} };
const jwt = () => { const b = o => Buffer.from(JSON.stringify(o)).toString("base64url"); return `${b({ alg: "HS256", typ: "JWT" })}.${b({ sub: USER.id, exp: Math.floor(Date.now() / 1000) + 3600, role: "authenticated" })}.sig`; };

async function fresh() {
  const ctx = await browser.newContext({ userAgent: devices["iPhone 15 Pro"].userAgent, viewport: { width: VW, height: VH }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await ctx.route(/posthog/, r => r.fulfill({ status: 200, body: "{}" }));
  const signups = [];
  await ctx.route("**/auth/v1/**", async r => {
    const path = new URL(r.request().url()).pathname.replace("/auth/v1/", "");
    if (path === "signup") { try { signups.push(r.request().postDataJSON()); } catch { /* ignore */ } }
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const sess = { access_token: jwt(), refresh_token: "qa", token_type: "bearer", expires_in: 3600, expires_at: exp, user: USER };
    if (path === "logout") return r.fulfill({ status: 204, body: "" });
    await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(path === "token" ? sess : path === "signup" ? { ...USER, identities: [{ id: "x" }], ...sess } : USER) });
  });
  await ctx.addInitScript(caps => {
    window.__posts = [];
    window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
    window.__pbShell = { version: "1.0.2", build: "19", caps };
  }, CAPS);
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", e => errors.push(String(e.message)));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="onboarding"]').waitFor({ timeout: 25000 });
  await page.evaluate(() => window.__pbSplashRelease?.());
  await page.waitForTimeout(800);
  return { ctx, page, errors, signups };
}
const stepOf = p => p.evaluate(() => document.querySelector('[data-testid="onboarding"]')?.dataset.step ?? "none");
const textOf = p => p.evaluate(() => document.body.innerText);
const noFull = (t, where) => expect(!/Coach\s+Will\b/i.test(t), `${where} shows "Coach Will ...": ` + t.replace(/\n+/g, " | ").slice(0, 200));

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

/** Walk onboarding from Get Started, typing `typed` on the name step, until the paywall. Records greetings seen. */
async function walkToPaywall(s, typed, seen) {
  const p = s.page;
  await p.getByTestId("qs-get-started").click(); await p.waitForTimeout(800);
  for (let i = 0; i < 30; i++) {
    const step = await stepOf(p);
    if (step === "paywall" || step === "none") return step;
    const t = await textOf(p);
    if (/Coach\s/.test(t)) seen.push([step, t]);
    if (step === "name") {
      await p.getByTestId("qs-name").fill(typed); await p.waitForTimeout(400);
      seen.push(["name-typed", await textOf(p)]);
      await p.getByTestId("qs-continue").click(); await p.waitForTimeout(700); continue;
    }
    if (step === "label") {
      await p.getByTestId("picker").waitFor({ timeout: 8000 });
      const d = p.locator('[data-testid="picker-row"][aria-label$="Open"]').first();
      if (await d.count()) { await d.click(); await p.waitForTimeout(600); }
      await p.locator('[data-testid="picker-row"]:not([aria-label$="Open"])').nth(1).click();
      await p.waitForTimeout(1500); continue;
    }
    if (step === "celebrate") { await p.getByTestId("qs-celebrate-continue").click(); await p.waitForTimeout(900); continue; }
    if (step === "promo") { await p.getByTestId("qs-promo-skip").click(); await p.waitForTimeout(900); continue; }
    if (step === "signin") {
      await p.getByTestId("qs-other-options").click();
      await p.getByTestId("auth-email-input").waitFor({ timeout: 4000 });
      await p.getByTestId("auth-email-input").fill("coach@local.test");
      await p.getByLabel("Password", { exact: true }).fill("secret12");
      await p.getByRole("button", { name: "Continue", exact: true }).click();
      await p.waitForTimeout(2500); continue;
    }
    const cont = p.getByTestId("qs-continue");
    if (await cont.count() && await cont.isVisible()) {
      if (!(await cont.isEnabled())) { await p.locator('[role=radio],[role=checkbox]').first().click(); await p.waitForTimeout(250); }
      if (await cont.isEnabled()) { await cont.click(); await p.waitForTimeout(700); continue; }
    }
    await p.waitForTimeout(1500);
  }
  return stepOf(p);
}

await test('onboarding with "Will Massey": name step says "We\'ll call you Coach Massey", every later onboarding greeting says Coach Massey', async () => {
  const s = await fresh();
  const seen = [];
  const end = await walkToPaywall(s, "Will Massey", seen);
  expect(end === "paywall", "did not reach paywall: " + end);
  const typed = seen.find(x => x[0] === "name-typed")?.[1] ?? "";
  expect(/We'll call you Coach Massey\./.test(typed), "name step preview: " + typed.replace(/\n+/g, " | ").slice(0, 160));
  const steps = [...new Set(seen.map(x => x[0]))];
  for (const [step, t] of seen) noFull(t, "onboarding step " + step);
  for (const want of ["thanks", "building", "results", "celebrate", "promo"]) expect(steps.includes(want), "did not see step " + want + ": " + steps.join(","));
  const greet = seen.filter(([st]) => ["thanks", "building", "results", "celebrate", "promo"].includes(st));
  for (const [st, t] of greet) expect(/Coach Massey/.test(t), `${st} does not say Coach Massey: ` + t.replace(/\n+/g, " | ").slice(0, 200));
  const stored = await s.page.evaluate(() => localStorage.getItem("playbook.coachName.v1"));
  expect(stored === "Will Massey", "stored name changed: " + JSON.stringify(stored));
  const shellNames = await s.page.evaluate(() => window.__posts.filter(m => m.type === "coachName").map(m => m.name));
  expect(shellNames.length > 0 && shellNames.every(n => n === "Massey" || n === ""), "native shell got full name: " + JSON.stringify(shellNames));
  s.paywallSeen = seen;
  globalThis.__s = s;
});

await test('paywall headline says "Coach Massey, unlock your full playbook"', async () => {
  const s = globalThis.__s; expect(s, "previous step failed");
  const h = (await s.page.getByTestId("qs-paywall-title").innerText()).trim();
  expect(h === "Coach Massey, unlock your full playbook", "paywall headline: " + h);
  await shot(s.page, "01-paywall-coach-massey", 500);
});

await test('X -> free-plan sheet says "Coach Massey, you\'re continuing on the free plan"', async () => {
  const s = globalThis.__s; expect(s, "previous step failed");
  await s.page.getByTestId("qs-paywall-close").click();
  await s.page.getByTestId("qs-free-sheet").waitFor({ timeout: 4000 });
  await s.page.waitForTimeout(500);
  const t = (await s.page.getByTestId("qs-free-sheet-title").innerText()).trim();
  expect(/^Coach Massey, you're continuing on the free plan$/.test(t), "free sheet title: " + t);
  await shot(s.page, "02-free-sheet-coach-massey", 300);
});

await test('Continue with Free -> tour -> Playbook home greeting "..., Coach Massey"; Profile shows Coach Massey', async () => {
  const s = globalThis.__s; expect(s, "previous step failed");
  const p = s.page;
  await p.getByTestId("qs-free-sheet-continue").click();
  await p.getByTestId("tour-swipe").waitFor({ timeout: 8000 });
  await swipeUp(p);
  await p.waitForTimeout(500);
  const box = await p.getByTestId("tour-save").locator(".frt-glow").boundingBox();
  await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await p.getByTestId("picker").waitFor({ timeout: 5000 });
  await p.locator('[data-testid="picker-row"][data-cat="1"]').first().click();
  await p.getByTestId("picker-back").waitFor({ timeout: 3000 });
  await p.locator('[data-testid="picker-row"][data-cat="5"]').first().click();
  await p.getByTestId("tour-speed").waitFor({ timeout: 6000 });
  await p.waitForTimeout(800);
  await speedDrill(p);
  await p.getByTestId("tour-playbook").waitFor({ timeout: 5000 });
  await p.getByTestId("tour-next").click();
  await p.getByTestId("tour-share").waitFor({ timeout: 3000 });
  await p.getByTestId("tour-notnow").click();
  await p.waitForTimeout(1500);
  // the tour ends on the Playbook tab; otherwise tap it
  // the day-1 review prompt can cover the tab bar: close it like a coach would
  if (await p.getByText("NOT REALLY").count()) {
    await p.getByText("NOT REALLY").click(); await p.waitForTimeout(900);
    if (await p.getByText("NO THANKS").count()) { await p.getByText("NO THANKS").click(); }
    await p.locator('[role=dialog]').first().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    await p.waitForTimeout(500);
  }
  expect(await p.locator('[role=dialog]').count() === 0, "a dialog still covers the app after closing the review prompt");
  if (!(await p.locator('button[aria-label="Playbook"][aria-current="page"]').count())) await p.locator('button[aria-label="Playbook"]').click({ timeout: 8000 });
  const g = p.getByTestId("playbook-greeting");
  await g.waitFor({ timeout: 5000 });
  await p.waitForTimeout(800);
  const gt = (await g.innerText()).trim();
  expect(/^Good (morning|afternoon|evening), Coach Massey$/.test(gt), "home greeting: " + gt);
  noFull(await textOf(p), "Playbook home");
  await shot(p, "03-home-coach-massey", 400);
  await p.locator('button[aria-label="Profile"]').click({ timeout: 8000 }); await p.waitForTimeout(900);
  const prof = (await p.getByTestId("profile-coach-name").innerText()).trim();
  expect(prof === "Coach Massey", "profile name: " + prof);
  const input = await p.getByTestId("coach-name-input").inputValue().catch(() => null);
  expect(input === null || input === "Will Massey", "settings name field lost the full name: " + input);
  expect(s.errors.length === 0, "page errors: " + s.errors.join(" | "));
  await s.ctx.close();
});

await test('lowercase "  will   massey " -> paywall "Coach Massey"; single name "dan" -> "Coach Dan"', async () => {
  for (const [typed, want] of [["  will   massey ", "Coach Massey"], ["dan", "Coach Dan"], ["Will Massey Jr.", "Coach Massey"]]) {
    const s = await fresh();
    const end = await walkToPaywall(s, typed, []);
    expect(end === "paywall", typed + ": did not reach paywall: " + end);
    const h = (await s.page.getByTestId("qs-paywall-title").innerText()).trim();
    expect(h === `${want}, unlock your full playbook`, `${JSON.stringify(typed)} paywall headline: ` + h);
    await s.ctx.close();
  }
});

await browser.close();
console.log(passes + " passed, " + failures + " failed");
process.exit(failures ? 1 : 0);
