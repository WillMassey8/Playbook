// PLA-32: "You're in" welcome pop-up after the paywall + first-run tour.
//   npx vite --host 127.0.0.1 --port 5197 &
//   PB_WEB_URL=http://127.0.0.1:5197/ VIEWPORT=393x852 node qa/welcome-tour.mjs
//   SHOTS_DIR=/tmp/shots VIDEO_DIR=/tmp/vid   → screenshots / screen recordings
import { webkit, devices } from "playwright";
import fs from "fs";

const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5197/";
const SHOTS = process.env.SHOTS_DIR;
const VIDEO = process.env.VIDEO_DIR;
const [VW, VH] = (process.env.VIEWPORT ?? "393x852").split("x").map(Number);
const TAG = `${VW}x${VH}`;
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const browser = await webkit.launch();
let failures = 0;
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
async function test(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  try { await fn(); console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); }
}
function expect(cond, msg) { if (!cond) throw new Error(msg); }
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${TAG}-${name}.png` }); };

const now = Date.now();
const SEED = [
  ["1980441997854011558", "2", "Quick Game clip"],
  ["2069447298044620972", "4", "Bubble screen"],
  ["2069095673417318780", "8", "Inside Zone Slice"],
].map(([id, cat, title], i) => ({
  id: `user-seed${i}`, categoryId: cat, title, platform: "twitter",
  sourceUrl: `https://x.com/CoachDanCasey/status/${id}`, liked: false, views: 0,
  addedAt: new Date(now - i * 3600e3).toISOString(), gradient: ["#1a2440", "#0d0d0f"],
}));
const QS_PAYWALL = { step: "paywall", name: "Dan", role: "Head coach", level: "High school", side: "Offense",
  sources: ["Instagram"], habit: "Screen record", goals: ["Save plays I like"], label: "", labelCat: null };

async function session({ caps = ["haptic", "share", "shareSetup", "statusBar", "theme"], onboarding = false, tourPending = true, record = false,
  reducedMotion = false, seed = SEED, meta = { full_name: "Dan Casey" } } = {}) {
  const ua = devices["iPhone 15 Pro"].userAgent;
  const ctx = await browser.newContext({ userAgent: ua, viewport: { width: VW, height: VH }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    ...(reducedMotion ? { reducedMotion: "reduce" } : {}),
    ...(record && VIDEO ? { recordVideo: { dir: VIDEO, size: { width: VW, height: VH } } } : {}) });
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  const user = { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated", user_metadata: meta };
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(user) }));
  await ctx.addInitScript(({ key, caps, user, seed, onboarding, qs, tourPending }) => {
    window.__posts = [];
    window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
    window.__pbShell = { version: "1.0.2", build: "19", caps };
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed));
    localStorage.setItem("playbook.onboarded.v1", "1");
    if (onboarding) localStorage.setItem("playbook.onboarding.v2", JSON.stringify(qs));
    if (tourPending && !onboarding) localStorage.setItem("playbook.tourPending.v1", "1");
    const exp = Math.floor(Date.now() / 1000) + 86400;
    localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer",
      expires_in: 86400, expires_at: exp, user }));
  }, { key: AUTH_KEY, caps, user, seed, onboarding, qs: QS_PAYWALL, tourPending });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(onboarding ? BASE : `${BASE}?skip=1`, { waitUntil: "domcontentloaded" });
  if (onboarding) await page.getByTestId("qs-paywall").waitFor({ timeout: 25000 });
  else await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await page.waitForTimeout(600);
  return { ctx, page, errors, posts: () => page.evaluate(() => window.__posts) };
}
async function close(s, name) {
  const v = s.page.video();
  await s.ctx.close();
  if (v && name) { const p = await v.path(); fs.renameSync(p, `${VIDEO}/${TAG}-${name}.webm`); }
}
const purchaseResult = (page, detail) => page.evaluate(d => window.dispatchEvent(new CustomEvent("pb-purchase-result", { detail: d })), detail);
const haptics = async (s) => (await s.posts()).filter(p => p.type === "haptic").map(p => p.style);
const tourStep = (page) => page.getByTestId("first-run-tour").getAttribute("data-step").catch(() => null);
const swipeUp = async (page) => {
  await page.mouse.move(VW / 2, VH * 0.7); await page.mouse.down();
  await page.mouse.move(VW / 2, VH * 0.5, { steps: 6 }); await page.mouse.move(VW / 2, VH * 0.3, { steps: 6 }); await page.mouse.up();
};

await test("onboarding purchase → \"You're in\" pop-up with Coach name, success haptic, Let's go → feed tour", async () => {
  const s = await session({ onboarding: true, record: true });
  await shot(s.page, "00-paywall");
  await s.page.getByTestId("qs-subscribe").click();
  expect((await s.posts()).some(p => p.type === "purchase"), "no purchase post");
  await purchaseResult(s.page, { success: true, plan: "annual" });
  const w = s.page.getByTestId("welcome-aboard");
  await w.waitFor({ timeout: 4000 });
  await s.page.waitForTimeout(120); await shot(s.page, "01-welcome-0.1s");
  await s.page.waitForTimeout(550); await shot(s.page, "02-welcome-check");
  await s.page.waitForTimeout(350); await shot(s.page, "03-welcome-confetti");
  await s.page.waitForTimeout(1400); await shot(s.page, "04-welcome-final");
  const sub = await s.page.getByTestId("welcome-sub").innerText();
  expect(/Welcome to the PlaySave team, Coach Dan!/.test(sub), "bad copy: " + sub);
  expect((await s.page.getByTestId("welcome-title").innerText()).includes("You’re in."), "no You're in");
  expect((await haptics(s)).includes("success"), "no success haptic: " + (await haptics(s)));
  const body = await w.innerText();
  expect(!/\$|week|year/i.test(body), "pop-up shows pricing: " + body);
  await s.page.getByTestId("welcome-continue").click();
  await w.waitFor({ state: "detached", timeout: 3000 });
  await s.page.getByTestId("tour-swipe").waitFor({ timeout: 8000 });
  expect(await s.page.locator('button[aria-label="Feed"][aria-current="page"]').count() === 1, "not on the feed after Let's go");
  await s.page.waitForTimeout(900); await shot(s.page, "05-tour-1-swipe");
  expect(s.errors.length === 0, "page errors: " + s.errors.join(" | "));
  await close(s, "welcome-popup");
});


// PLA-42: the speed step is a hands-on drill: press and hold bottom middle (0.5x), then top right (2x).
async function speedDrill(page) {
  for (const id of ["tour-hold-slow", "tour-hold-fast"]) {
    const t = page.getByTestId(id); await t.waitFor({ timeout: 5000 });
    const b = await t.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down();
    await page.waitForTimeout(1300); await page.mouse.up(); await page.waitForTimeout(500);
  }
  await page.getByTestId("tour-speed-done").waitFor({ timeout: 4000 });
}

await test("tour: swipe → save (category → subcategory) → speed → playbook → share opens share-bar setup; shown once", async () => {
  const s = await session({ record: true });
  await s.page.getByTestId("tour-swipe").waitFor({ timeout: 8000 });
  await s.page.waitForTimeout(700); await shot(s.page, "10-tour-swipe");
  const before = await s.page.evaluate(() => { const el = [...document.querySelectorAll("div")].find(d => getComputedStyle(d).scrollSnapType.includes("y")); return el?.scrollTop ?? -1; });
  await swipeUp(s.page);
  await s.page.waitForTimeout(400); await shot(s.page, "11-tour-swipe-done");
  await s.page.getByTestId("tour-save").waitFor({ timeout: 4000 });
  const after = await s.page.evaluate(() => { const el = [...document.querySelectorAll("div")].find(d => getComputedStyle(d).scrollSnapType.includes("y")); return el?.scrollTop ?? -1; });
  expect(after > before, `feed did not move on swipe (${before} → ${after})`);
  await s.page.waitForTimeout(500); await shot(s.page, "12-tour-save");
  // taps outside the spotlight are swallowed
  await s.page.mouse.click(VW / 2, VH * 0.3); await s.page.waitForTimeout(200);
  expect(await tourStep(s.page) === "save", "tap outside moved the tour");
  // the real Save button inside the spotlight works → real picker
  const save = s.page.locator('[data-testid="feed-save"]').filter({ visible: true });
  const box = await s.page.getByTestId("tour-save").locator(".frt-glow").boundingBox();
  await s.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await s.page.getByTestId("picker").waitFor({ timeout: 5000 });
  expect(await s.page.getByTestId("first-run-tour").count() === 0, "tour still covering the picker");
  await s.page.waitForTimeout(700); await shot(s.page, "13-tour-save-picker-category");
  await s.page.locator('[data-testid="picker-row"][data-cat="1"]').first().click();
  await s.page.getByTestId("picker-back").waitFor({ timeout: 3000 });
  await s.page.waitForTimeout(500); await shot(s.page, "14-tour-save-picker-subcategory");
  await s.page.locator('[data-testid="picker-row"][data-cat="5"]').first().click();
  await s.page.getByTestId("tour-speed").waitFor({ timeout: 6000 });
  await s.page.waitForTimeout(900); await shot(s.page, "15-tour-speed");
  const speedTxt = await s.page.getByTestId("tour-speed").innerText();
  expect(/slow/i.test(speedTxt) && /hold/i.test(speedTxt), "speed step is not the hold drill: " + speedTxt);
  await speedDrill(s.page);
  await s.page.getByTestId("tour-playbook").waitFor({ timeout: 3000 });
  await s.page.waitForTimeout(500); await shot(s.page, "16-tour-playbook");
  await s.page.getByTestId("tour-next").click();
  await s.page.getByTestId("tour-share").waitFor({ timeout: 3000 });
  await s.page.waitForTimeout(600); await shot(s.page, "17-tour-share");
  await s.page.getByTestId("tour-showme").click();
  await s.page.waitForTimeout(250); await shot(s.page, "18-tour-done-confetti");
  await s.page.waitForTimeout(1000);
  expect((await s.posts()).some(p => p.type === "shareSetup" && p.action === "open"), "share-bar setup was not opened");
  const hs = await haptics(s);
  expect(hs.includes("medium") && hs.includes("success") && hs.includes("light"), "haptics not scaled: " + hs.join(","));
  expect(await s.page.evaluate(() => localStorage.getItem("playbook.tourDone.v1")) === "1", "done flag not stored");
  await s.page.reload(); await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  await s.page.waitForTimeout(2500);
  expect(await s.page.getByTestId("first-run-tour").count() === 0, "tour shown twice");
  expect(s.errors.length === 0, "page errors: " + s.errors.join(" | "));
  await close(s, "tour");
});

await test("Skip ends the tour on any step and is remembered", async () => {
  const s = await session();
  await s.page.getByTestId("tour-swipe").waitFor({ timeout: 8000 });
  await s.page.getByTestId("tour-skip").click();
  await s.page.waitForTimeout(400);
  expect(await s.page.getByTestId("first-run-tour").count() === 0, "tour still showing");
  expect(await s.page.evaluate(() => localStorage.getItem("playbook.tourDone.v1")) === "1", "skip not stored");
  await close(s);
});

await test("coaches who already use the app don't get the tour", async () => {
  const s = await session({ tourPending: false });
  await s.page.waitForTimeout(3500);
  expect(await s.page.getByTestId("first-run-tour").count() === 0, "tour shown to an existing coach");
  await close(s);
});

await test("Profile Restore keeps its toast (no pop-up); limit-paywall Restore celebrates", async () => {
  const s = await session({ tourPending: false });
  await s.page.locator('button[aria-label="Profile"]').click(); await s.page.waitForTimeout(700);
  await purchaseResult(s.page, { success: true, plan: "restore" });
  await s.page.waitForTimeout(500);
  expect(await s.page.getByTestId("welcome-aboard").count() === 0, "pop-up after Profile restore");
  await s.page.evaluate(() => { const d = document.createElement("div"); d.setAttribute("data-testid", "limit-paywall"); document.body.appendChild(d); });
  await purchaseResult(s.page, { success: true, plan: "restore" });
  await s.page.getByTestId("welcome-aboard").waitFor({ timeout: 3000 });
  await close(s);
});

await test("failed purchase shows no pop-up", async () => {
  const s = await session({ onboarding: true });
  await purchaseResult(s.page, { success: false, plan: "annual" });
  await s.page.waitForTimeout(600);
  expect(await s.page.getByTestId("welcome-aboard").count() === 0, "pop-up on failure");
  await close(s);
});

await test("older shells (no shareSetup): Show me how opens the in-app how-to", async () => {
  const s = await session({ caps: ["haptic", "share"] });
  await s.page.getByTestId("tour-skip").waitFor({ timeout: 8000 });
  // jump to the last step
  await swipeUp(s.page); await s.page.getByTestId("tour-save").waitFor({ timeout: 4000 });
  await s.page.getByTestId("tour-next").click(); await speedDrill(s.page);
  await s.page.getByTestId("tour-next").click(); await s.page.getByTestId("tour-showme").click();
  await s.page.waitForTimeout(1300);
  expect(!(await s.posts()).some(p => p.type === "shareSetup"), "posted shareSetup to an old shell");
  expect(await s.page.locator('button[aria-label="Feed"][aria-current="page"]').count() === 0, "still on feed (how-to not opened)");
  await shot(s.page, "19-oldshell-howto");
  await close(s);
});

await test("reduced motion: pop-up still shows, no confetti loop", async () => {
  const s = await session({ onboarding: true, reducedMotion: true });
  await purchaseResult(s.page, { success: true, plan: "weekly" });
  await s.page.getByTestId("welcome-aboard").waitFor({ timeout: 3000 });
  await s.page.waitForTimeout(800);
  expect(await s.page.getByTestId("welcome-continue").isVisible(), "CTA hidden in reduced motion");
  await close(s);
});

await browser.close();
console.log(failures ? `${failures} FAILED (${TAG})` : `ALL PASS (${TAG})`);
process.exit(failures ? 1 : 0);
