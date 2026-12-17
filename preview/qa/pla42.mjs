// PLA-42: promo code step, smooth save-a-play, native email form, hands-on 0.5x/2x drill, share-bar guide + social share visual.
//   PB_WEB_URL=http://127.0.0.1:5342/ SHOTS_DIR=/workspace/playsave-status/pla42/local node qa/pla42.mjs
import { webkit, devices } from "playwright";
import fs from "fs";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5342/";
const SHOTS = process.env.SHOTS_DIR;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const VW = 390, VH = 844;
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const browser = await webkit.launch();
let failures = 0; const out = [];
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const expect = (c, m) => { if (!c) throw new Error(m); };
async function test(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  try { await fn(); out.push("PASS  " + name); console.log("PASS  " + name); }
  catch (e) { failures++; out.push("FAIL  " + name + " — " + String(e.message).split("\n")[0]); console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); }
}
const shot = async (p, n, wait = 700) => { if (SHOTS) { await p.waitForTimeout(wait); await p.screenshot({ path: SHOTS + "/" + n + ".png" }); } };
const CAPS = ["haptic", "share", "shareSetup", "haptics2", "splashHandoff", "statusBar", "theme"];
const ctxOpts = () => ({ userAgent: devices["iPhone 15 Pro"].userAgent, viewport: { width: VW, height: VH }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
const QS = { name: "Heh", role: "Head coach", level: "High school", side: "Offense", sources: ["Instagram"], habit: "Group chat", goals: ["Save plays I find"], label: "", labelCat: null, promo: "" };

async function onboarding(step, { authed = false, state = {} } = {}) {
  const ctx = await browser.newContext(ctxOpts());
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  const user = { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated" };
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: authed ? 200 : 401, contentType: "application/json", body: authed ? JSON.stringify(user) : "{}" }));
  await ctx.route(/posthog/, r => r.fulfill({ status: 200, body: "{}" }));
  await ctx.addInitScript(({ step, state, caps, authed, key, user }) => {
    // App-originated media operations (seeks / reloads) on the onboarding demo clip.
    window.__mediaOps = [];
    const inLabel = el => el.isConnected && !!el.closest?.('[data-testid="qs-label-clip"]');
    const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
    Object.defineProperty(HTMLMediaElement.prototype, "currentTime", { get() { return d.get.call(this); }, set(v) { if (inLabel(this)) window.__mediaOps.push(["seek", v]); d.set.call(this, v); } });
    const L = HTMLMediaElement.prototype.load; HTMLMediaElement.prototype.load = function () { if (inLabel(this)) window.__mediaOps.push(["load"]); return L.call(this); };
    window.__posts = [];
    window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
    window.__pbShell = { version: "1.0.2", build: "19", caps };
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.onboarding.v2", JSON.stringify({ step, ...state }));
    if (authed) { const exp = Math.floor(Date.now() / 1000) + 86400; localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400, expires_at: exp, user })); }
  }, { step, state: { ...QS, ...state }, caps: CAPS, authed, key: AUTH_KEY, user });
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", e => errors.push(String(e.message)));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="onboarding"]').waitFor({ timeout: 25000 });
  await page.evaluate(() => window.__pbSplashRelease?.());
  await page.waitForTimeout(500);
  return { ctx, page, errors, posts: () => page.evaluate(() => window.__posts) };
}
const stepOf = p => p.locator('[data-testid="onboarding"]').getAttribute("data-step");

// ── 1. Promo code ────────────────────────────────────────────────────────────
await test("celebrate → Promo Code screen (in the old Save-your-progress slot), then Save your progress after it", async () => {
  const s = await onboarding("celebrate");
  await s.page.waitForFunction(() => document.querySelector('[data-testid="onboarding"]')?.dataset.step === "promo", null, { timeout: 6000 });
  const txt = await s.page.locator('[data-testid="onboarding"]').innerText();
  expect(/Have a promo code\?/.test(txt), "title missing");
  expect(/Coach Heh/.test(txt), "coach name missing: " + txt.slice(0, 200));
  expect(!/\bsteal/i.test(txt), "steal word");
  await shot(s.page, "01-onboarding-promo-code", 900);
  await s.page.getByTestId("qs-promo-skip").click();
  await s.page.waitForTimeout(400);
  expect(await stepOf(s.page) === "signin", "skip did not go to Save your progress: " + await stepOf(s.page));
  expect(/Save your progress/.test(await s.page.locator('[data-testid="onboarding"]').innerText()), "signin copy missing");
  await s.page.locator('[data-testid="onboarding"] button[aria-label="Back"]').first().click().catch(() => {});
  await s.page.waitForTimeout(400);
  expect(await stepOf(s.page) === "promo", "back from signin did not return to promo: " + await stepOf(s.page));
  expect(!s.errors.length, "page errors: " + s.errors.join("; "));
  await s.ctx.close();
});

await test("promo: 16px+ input, uppercase, typing haptics, no shift on focus; Apply opens Apple's offer-code URL; entitlement → Pro on → Continue", async () => {
  const s = await onboarding("promo");
  const input = s.page.getByTestId("qs-promo");
  const fs1 = await input.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  expect(fs1 >= 16, "font-size " + fs1);
  const r0 = await input.boundingBox();
  await input.tap();
  await s.page.waitForTimeout(400);
  const r1 = await input.boundingBox();
  const scr = await s.page.evaluate(() => ({ y: window.scrollY, vs: window.visualViewport?.scale ?? 1 }));
  expect(Math.abs(r1.y - r0.y) < 0.5 && Math.abs(r1.x - r0.x) < 0.5, "input moved on focus " + JSON.stringify([r0, r1]));
  expect(scr.y === 0 && scr.vs === 1, "page scrolled/zoomed " + JSON.stringify(scr));
  const h0 = (await s.posts()).filter(p => p.type === "haptic").length;
  await s.page.keyboard.type("mos ley", { delay: 70 });
  const val = await input.inputValue();
  expect(val === "MOSLEY", "value " + val);
  const h1 = (await s.posts()).filter(p => p.type === "haptic" && p.style === "selection").length;
  expect(h1 - h0 >= 5, "typing haptics " + (h1 - h0));
  await shot(s.page, "02-onboarding-promo-typed", 300);
  await s.page.getByTestId("qs-promo-apply").click();
  await s.page.waitForTimeout(300);
  const open = (await s.posts()).filter(p => p.type === "openURL").map(p => p.url);
  expect(open.includes("https://apps.apple.com/redeem?ctx=offercodes&id=6787467307&code=MOSLEY"), "offer URL " + JSON.stringify(open));
  expect(await s.page.getByTestId("qs-promo-pending").count() === 1, "pending note missing");
  // No direct unlock: nothing but the App Store URL went out, no Pro flag set by the web.
  expect(!(await s.page.evaluate(() => localStorage.getItem("playbook.isPro"))), "web set Pro itself");
  // StoreKit (shell) reports the redeemed entitlement on return
  await s.page.evaluate(() => { window.__pbPro = true; localStorage.setItem("playbook.isPro", "1"); window.dispatchEvent(new CustomEvent("pb-entitlement", { detail: { isPro: true } })); });
  await s.page.getByTestId("qs-promo-active").waitFor({ timeout: 2000 });
  await shot(s.page, "03-onboarding-promo-pro-active", 500);
  await s.page.getByTestId("qs-promo-continue").click();
  await s.page.waitForTimeout(400);
  expect(await stepOf(s.page) === "signin", "after redeem (signed out) should go to Save your progress: " + await stepOf(s.page));
  await s.ctx.close();
});

// ── 5. Email screen ──────────────────────────────────────────────────────────
await test("email screen: native form, 17px inputs + placeholders, zero movement/zoom on focus, typing haptics", async () => {
  const s = await onboarding("signin");
  await s.page.getByTestId("qs-other-options").click();
  await s.page.getByTestId("auth-email").waitFor({ timeout: 4000 });
  await s.page.waitForTimeout(500);
  await shot(s.page, "04-onboarding-email", 200);
  const em = s.page.getByTestId("auth-email-input"), pw = s.page.getByTestId("auth-password-input");
  const sizes = await s.page.evaluate(() => [...document.querySelectorAll('[data-testid="auth-email"] input')].map(i => [parseFloat(getComputedStyle(i).fontSize), parseFloat(getComputedStyle(i, "::placeholder").fontSize)]));
  expect(sizes.every(([a, b]) => a >= 16 && (isNaN(b) || b >= 16)), "sizes " + JSON.stringify(sizes));
  const meta = await s.page.evaluate(() => document.querySelector('meta[name="viewport"]').content);
  expect(/maximum-scale=1/.test(meta) && /user-scalable=no/.test(meta) && /viewport-fit=cover/.test(meta), "viewport meta " + meta);
  const snap = () => s.page.evaluate(() => { const r = document.querySelector('[data-testid="auth-email-input"]').getBoundingClientRect(); const h = document.querySelector('[data-testid="auth-email"] h1').getBoundingClientRect(); return { iy: r.y, ix: r.x, hy: h.y, sy: window.scrollY, st: document.scrollingElement.scrollTop, vs: window.visualViewport?.scale ?? 1 }; });
  const a = await snap();
  await em.tap();
  const samples = [];
  for (let i = 0; i < 8; i++) { await s.page.waitForTimeout(60); samples.push(await snap()); }
  const moved = samples.filter(b => Math.abs(b.iy - a.iy) > 0.5 || Math.abs(b.hy - a.hy) > 0.5 || b.sy || b.st || b.vs !== 1);
  expect(!moved.length, "moved on focus " + JSON.stringify([a, moved[0]]));
  expect(a.iy < VH * 0.45, "email field not anchored in the top half: y=" + a.iy);
  const h0 = (await s.posts()).filter(p => p.type === "haptic").length;
  await s.page.keyboard.type("coach@school.org", { delay: 50 });
  await pw.tap(); await s.page.keyboard.type("secret1", { delay: 50 });
  const h1 = (await s.posts()).filter(p => p.type === "haptic" && p.style === "selection").length;
  expect(h1 - h0 >= 12, "typing haptics " + (h1 - h0));
  const b = await snap();
  expect(Math.abs(b.iy - a.iy) < 0.5 && b.sy === 0, "moved after typing " + JSON.stringify([a, b]));
  await shot(s.page, "05-onboarding-email-focused-typed", 200);
  expect(!s.errors.length, "page errors: " + s.errors.join("; "));
  await s.ctx.close();
});

await test("name screen: typing haptics", async () => {
  const s = await onboarding("name", { state: { name: "" } });
  const input = s.page.getByTestId("qs-name");
  await input.tap();
  const h0 = (await s.posts()).filter(p => p.type === "haptic").length;
  await s.page.keyboard.type("Will", { delay: 70 });
  const h1 = (await s.posts()).filter(p => p.type === "haptic" && p.style === "selection").length;
  expect(h1 - h0 >= 4, "typing haptics " + (h1 - h0));
  await s.ctx.close();
});

// ── 2. Save a play (onboarding) ──────────────────────────────────────────────
await test("label step: compact sheet slides over the still-playing clip (no 2nd video, no restart), save goes straight to the celebration (no jump back, no toast)", async () => {
  const s = await onboarding("label");
  await s.page.evaluate(() => {
    window.__steps = []; window.__toasts = 0; window.__layerGoneStep = null; window.__vt = [];
    const ob = document.querySelector('[data-testid="onboarding"]');
    new MutationObserver(() => { const st = document.querySelector('[data-testid="onboarding"]')?.dataset.step; if (window.__steps[window.__steps.length - 1] !== st) window.__steps.push(st); }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-step"], childList: true });
    window.__steps.push(ob.dataset.step);
    new MutationObserver(() => {
      if (/Saved to /.test(document.body.innerText) && document.querySelector('[role="status"]')) window.__toasts++;
      const layer = document.querySelector('[data-testid="picker-layer"]');
      if (!layer && window.__hadLayer && window.__layerGoneStep == null) window.__layerGoneStep = document.querySelector('[data-testid="onboarding"]')?.dataset.step;
      if (layer) window.__hadLayer = true;
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
    window.__vids = [];
    const tick = () => { const v = document.querySelector('[data-testid="qs-label-clip"] video'); if (v) { if (!v.__id) { v.__id = Math.random().toString(36).slice(2, 7); window.__vids.push(v.__id); } window.__vt.push([performance.now(), v.currentTime, v.paused, v.currentSrc.slice(-16)]); } requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await s.page.getByTestId("picker").waitFor({ timeout: 5000 });
  await s.page.waitForTimeout(900);
  const sheet = await s.page.evaluate(() => {
    const p = document.querySelector('[data-testid="picker"]');
    const clip = document.querySelector('[data-testid="qs-label-clip"]').getBoundingClientRect();
    return { detent: p.dataset.detent, top: p.getBoundingClientRect().top, clipBottom: clip.bottom, previews: document.querySelectorAll('[data-testid="picker-preview"]').length, videos: document.querySelectorAll("video").length };
  });
  expect(sheet.detent === "compact", "detent " + sheet.detent);
  expect(sheet.previews === 0 && sheet.videos === 1, "second video in sheet " + JSON.stringify(sheet));
  expect(sheet.clipBottom <= sheet.top + 1, "clip covered by sheet " + JSON.stringify(sheet));
  // (Headless Linux WebKit's GStreamer reports currentTime jumps on a bare <video> too, so restarts are
  // checked from the app's side: same element, same src, no seek / load() calls from the app.)
  const vt = await s.page.evaluate(() => window.__vt);
  const ids = await s.page.evaluate(() => window.__vids);
  const playing = vt.filter((x, i) => i && x[1] > vt[i - 1][1] && !x[2]);
  const srcs = new Set(vt.map(x => x[3]));
  const ops = await s.page.evaluate(() => window.__mediaOps);
  expect(playing.length > 10, "clip not playing during the slide-up (" + playing.length + " advancing frames)");
  expect(srcs.size === 1 && ids.length === 1, "clip re-mounted " + JSON.stringify({ srcs: [...srcs], ids }));
  expect(!ops.length, "app seeked/reloaded the clip " + JSON.stringify(ops));
  await shot(s.page, "06-onboarding-save-a-play-sheet", 100);
  // pick: drill the first family, then the first subcategory (or a leaf tile)
  const firstRow = s.page.locator('[data-testid="picker-row"]').first();
  await firstRow.click();
  await s.page.waitForTimeout(450);
  const back = await s.page.getByTestId("picker-back").count();
  if (back) await s.page.locator('[data-testid="picker-row"]').nth(1).click();
  await s.page.waitForFunction(() => document.querySelector('[data-testid="onboarding"]')?.dataset.step === "celebrate", null, { timeout: 4000 });
  await shot(s.page, "07-onboarding-save-to-celebrate-transition", 120);
  await s.page.waitForTimeout(900);
  const r = await s.page.evaluate(() => ({ steps: window.__steps, toasts: window.__toasts, gone: window.__layerGoneStep, label: document.querySelector('[data-testid="qs-celebrate-label"]')?.textContent }));
  expect(r.steps.join(">") === "label>celebrate", "step sequence " + r.steps.join(">"));
  expect(r.gone === "celebrate", "sheet finished closing over " + r.gone + " (jump back)");
  expect(r.toasts === 0, "toast shown " + r.toasts);
  const ops2 = await s.page.evaluate(() => window.__mediaOps);
  expect(!ops2.length, "app seeked/reloaded the clip during save " + JSON.stringify(ops2));
  await shot(s.page, "08-onboarding-celebrate", 100);
  expect(!s.errors.length, "page errors: " + s.errors.join("; "));
  await s.ctx.close();
});

// ── 3/4. First-run tour: hands-on speed drill + share step ───────────────────
const now = Date.now();
const SEED = [["1980441997854011558", "2", "Quick Game clip"], ["2069447298044620972", "4", "Bubble screen"], ["2069095673417318780", "8", "Inside Zone Slice"]].map(([id, cat, title], i) => ({
  id: "user-seed" + i, categoryId: cat, title, platform: "twitter", sourceUrl: "https://x.com/CoachDanCasey/status/" + id, liked: false, views: 0,
  addedAt: new Date(now - i * 3600e3).toISOString(), gradient: ["#1a2440", "#0d0d0f"] }));
async function tourSession() {
  const ctx = await browser.newContext(ctxOpts());
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  const user = { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated", user_metadata: { full_name: "Heh Massey" } };
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(user) }));
  await ctx.route(/posthog/, r => r.fulfill({ status: 200, body: "{}" }));
  await ctx.addInitScript(({ key, caps, user, seed }) => {
    window.__posts = [];
    window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
    window.__pbShell = { version: "1.0.2", build: "19", caps };
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed));
    localStorage.setItem("playbook.onboarded.v1", "1");
    localStorage.setItem("playbook.tourPending.v1", "1");
    const exp = Math.floor(Date.now() / 1000) + 86400;
    localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400, expires_at: exp, user }));
  }, { key: AUTH_KEY, caps: CAPS, user, seed: SEED });
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  await page.goto(BASE + "?skip=1", { waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await page.waitForTimeout(600);
  return { ctx, page, errors, posts: () => page.evaluate(() => window.__posts) };
}
const swipeUp = async (page) => { await page.mouse.move(VW / 2, VH * 0.7); await page.mouse.down(); await page.mouse.move(VW / 2, VH * 0.5, { steps: 6 }); await page.mouse.move(VW / 2, VH * 0.3, { steps: 6 }); await page.mouse.up(); };
const activeRate = page => page.evaluate(() => {
  let best = null, ba = 0;
  for (const v of document.querySelectorAll("video")) { const r = v.getBoundingClientRect(); const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0), h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0); const a = w > 0 && h > 0 ? w * h * (v.paused ? 0.5 : 1) : 0; if (a > ba) { ba = a; best = v; } }
  return best ? { rate: best.playbackRate, paused: best.paused, t: best.currentTime } : null;
});

await test("tour speed drill: must actually hold bottom-middle (video 0.5x) then top-right (video 2x); early release resets; then share step says social media with the share visual", async () => {
  const s = await tourSession();
  await s.page.getByTestId("tour-swipe").waitFor({ timeout: 15000 });
  for (let k = 0; k < 4 && !(await s.page.getByTestId("tour-save").count()); k++) {
    if (await s.page.getByTestId("tour-swipe").count()) await swipeUp(s.page);
    await s.page.getByTestId("tour-save").waitFor({ timeout: 3000 }).catch(() => {});
  }
  await s.page.getByTestId("tour-save").waitFor({ timeout: 3000 });
  await s.page.waitForTimeout(500);
  const box = await s.page.getByTestId("tour-save").locator(".frt-glow").boundingBox();
  await s.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await s.page.getByTestId("picker").waitFor({ timeout: 5000 });
  await s.page.locator('[data-testid="picker-row"][data-cat="1"]').first().click();
  await s.page.getByTestId("picker-back").waitFor({ timeout: 3000 });
  await s.page.locator('[data-testid="picker-row"][data-cat="5"]').first().click();
  await s.page.getByTestId("tour-speed").waitFor({ timeout: 6000 });
  await s.page.waitForTimeout(900);
  // Make sure a clip is playing for the rate check (seeded X clips may not stream on this box: give the visible card the bundled sample clip).
  let r0 = await activeRate(s.page);
  if (!r0 || r0.paused) {
    await s.page.evaluate(async () => {
      let best = null, ba = 0;
      for (const v of document.querySelectorAll("video")) { const r = v.getBoundingClientRect(); const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0), h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0); if (w > 0 && h > 0 && w * h > ba) { ba = w * h; best = v; } }
      if (!best) { best = document.createElement("video"); best.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:0"; document.querySelector("#root").prepend(best); }
      if (!best.currentSrc) best.src = "/sample-play.mp4";
      best.muted = true; best.loop = true; best.playsInline = true; await best.play().catch(() => {});
    });
    await s.page.waitForTimeout(600);
    r0 = await activeRate(s.page);
  }
  console.log("      active clip before drill:", JSON.stringify(r0));
  expect(await s.page.getByTestId("tour-speed").getAttribute("data-phase") === "slow", "not on slow step");
  await shot(s.page, "09-tour-speed-step1-hold-bottom", 100);
  const slow = await s.page.getByTestId("tour-hold-slow").boundingBox();
  expect(slow.y + slow.height / 2 > VH * 0.45 && Math.abs(slow.x + slow.width / 2 - VW / 2) < 4, "slow target not bottom-middle " + JSON.stringify(slow));
  // early release resets
  await s.page.mouse.move(slow.x + slow.width / 2, slow.y + slow.height / 2); await s.page.mouse.down(); await s.page.waitForTimeout(250); await s.page.mouse.up();
  await s.page.waitForTimeout(300);
  expect(await s.page.getByTestId("tour-speed").getAttribute("data-phase") === "slow", "early release advanced");
  // real hold
  await s.page.mouse.down();
  await s.page.waitForTimeout(450);
  const rSlow = await activeRate(s.page);
  expect(await s.page.getByTestId("tour-speed-pill").innerText().then(t => /0\.5x/.test(t)), "0.5x pill missing");
  await shot(s.page, "10-tour-speed-holding-0.5x", 0);
  await s.page.waitForTimeout(700);
  await s.page.mouse.up();
  expect(rSlow && rSlow.rate === 0.5, "video rate while holding slow = " + JSON.stringify(rSlow));
  const rAfter = await activeRate(s.page);
  expect(rAfter.rate === 1, "rate not restored after release " + rAfter.rate);
  await s.page.waitForFunction(() => document.querySelector('[data-testid="tour-speed"]')?.dataset.phase === "fast", null, { timeout: 2000 });
  await shot(s.page, "11-tour-speed-step2-hold-top-right", 500);
  const fast = await s.page.getByTestId("tour-hold-fast").boundingBox();
  expect(fast.x + fast.width / 2 > VW * 0.7 && fast.y + fast.height / 2 < VH * 0.35, "fast target not top-right " + JSON.stringify(fast));
  await s.page.mouse.move(fast.x + fast.width / 2, fast.y + fast.height / 2); await s.page.mouse.down();
  await s.page.waitForTimeout(450);
  const rFast = await activeRate(s.page);
  await shot(s.page, "12-tour-speed-holding-2x", 0);
  await s.page.waitForTimeout(700);
  await s.page.mouse.up();
  expect(rFast && rFast.rate === 2, "video rate while holding fast = " + JSON.stringify(rFast));
  await s.page.getByTestId("tour-speed-done").waitFor({ timeout: 2000 });
  await shot(s.page, "13-tour-speed-done", 200);
  const hs = (await s.posts()).filter(p => p.type === "haptic").map(p => p.style);
  expect(hs.filter(h => h === "success").length >= 2 && hs.includes("rigid"), "haptics " + hs.join(","));
  await s.page.getByTestId("tour-playbook").waitFor({ timeout: 3000 });
  await s.page.getByTestId("tour-next").click();
  await s.page.getByTestId("tour-share").waitFor({ timeout: 3000 });
  const shareTxt = await s.page.getByTestId("tour-share").innerText();
  expect(/social media/.test(shareTxt) && !/Instagram|TikTok/.test(shareTxt), "share copy " + shareTxt);
  expect(await s.page.getByTestId("social-share-visual").count() === 1, "social share visual missing");
  await shot(s.page, "14-tour-share-social-media", 2600);
  expect(!s.errors.length, "page errors: " + s.errors.join("; "));
  await s.ctx.close();
});

// ── 4. Share-bar setup mirror (native sheet layout) ──────────────────────────
await test("share-bar setup (web mirror of native sheet): social-media copy; while the iOS share sheet is open every step fits above it; social share visual after pinning", async () => {
  const ctx = await browser.newContext(ctxOpts());
  const page = await ctx.newPage();
  await page.goto(BASE + "?preview=share-setup&phase=intro", { waitUntil: "domcontentloaded" });
  await page.getByTestId("share-setup-mirror").waitFor({ timeout: 15000 });
  const sub = await page.getByTestId("mirror-sub").innerText();
  expect(/save plays from social media in one tap/.test(sub) && !/Instagram|TikTok/.test(sub), "sub " + sub);
  await shot(page, "15-share-setup-intro", 1600);
  for (let step = 0; step < 4; step++) {
    await page.goto(BASE + "?preview=share-setup&phase=guide&step=" + step, { waitUntil: "domcontentloaded" });
    await page.getByTestId("mirror-guide").waitFor();
    await page.waitForTimeout(1900);
    const m = await page.evaluate(() => {
      const sheet = document.querySelector('[data-testid="mock-ios-share-sheet"]').getBoundingClientRect();
      const g = document.querySelector('[data-testid="pin-guide"]').getBoundingClientRect();
      const t = document.querySelector('[data-testid="mirror-guide-title"]');
      return { sheetTop: sheet.top, guideBottom: g.bottom, title: t.innerText, vh: innerHeight };
    });
    expect(m.guideBottom + 8 <= m.sheetTop, "step " + step + " clipped by share sheet " + JSON.stringify(m));
    expect(m.sheetTop >= m.vh * 0.44, "mock sheet smaller than 55%");
    await shot(page, "16-share-setup-guide-step" + (step + 1), 0);
  }
  await page.goto(BASE + "?preview=share-setup&phase=social", { waitUntil: "domcontentloaded" });
  await page.getByTestId("social-share-visual").waitFor();
  await page.waitForTimeout(2900);
  expect(await page.getByTestId("social-share-playsave").count() === 1, "PlaySave tile missing");
  await shot(page, "17-share-setup-social-share", 0);
  await ctx.close();
});

console.log("\n" + out.join("\n"));
console.log(failures ? failures + " FAILED" : "ALL PASS");
await browser.close();
process.exit(failures ? 1 : 0);
