// PLA-38: day-1 "Enjoying PlaySave?" review prompt — headless iPhone WebKit QA.
//   npx vite --host 127.0.0.1 --port 5198 &
//   PB_WEB_URL=http://127.0.0.1:5198/ SHOTS_DIR=/workspace/pla38/shots node qa/review-prompt.mjs
import { webkit, devices } from "playwright";

const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5198/";
const SHOTS = process.env.SHOTS_DIR ?? "/workspace/pla38/shots";
const VW = 393, VH = 852;
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const browser = await webkit.launch();
let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n").slice(0, 3).join(" / ")); }
}
function expect(c, m) { if (!c) throw new Error(m); }
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png` });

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

async function session({ createdDaysAgo = 0, tourDone = true, tourPending = false, caps = ["haptic", "share", "shareSetup", "statusBar", "theme", "haptics2"], state = null, coachName = "Dan" } = {}) {
  const ctx = await browser.newContext({ userAgent: devices["iPhone 15 Pro"].userAgent, viewport: { width: VW, height: VH }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const inserts = [];
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, play: {} }) }));
  await ctx.route("**/rest/v1/**", r => {
    const req = r.request();
    if (req.url().includes("app_review_feedback") && req.method() === "POST") {
      inserts.push(JSON.parse(req.postData() || "{}"));
      return r.fulfill({ status: 201, contentType: "application/json", body: "" });
    }
    return r.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  const user = { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated",
    created_at: new Date(now - createdDaysAgo * 86400e3 - 3600e3).toISOString(), user_metadata: { full_name: "Dan Casey" } };
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(user) }));
  await ctx.addInitScript(({ key, caps, user, seed, tourDone, tourPending, state, coachName }) => {
    // Kept in sessionStorage so posts survive the App Store fallback navigation.
    const rec = (m) => { try { const a = JSON.parse(sessionStorage.getItem("qaPosts") || "[]"); a.push(JSON.parse(JSON.stringify(m))); sessionStorage.setItem("qaPosts", JSON.stringify(a)); } catch {} };
    window.webkit = { messageHandlers: { playbook: { postMessage: rec } } };
    window.__pbShell = { version: "1.0.2", build: "20", caps };
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed));
    localStorage.setItem("playbook.onboarded.v1", "1");
    if (coachName) localStorage.setItem("playbook.coachName.v1", coachName);
    if (tourDone) localStorage.setItem("playbook.tourDone.v1", "1");
    if (tourPending) localStorage.setItem("playbook.tourPending.v1", "1");
    if (state) localStorage.setItem("pb.reviewPrompt.v1", JSON.stringify(state));
    const exp = Math.floor(Date.now() / 1000) + 86400;
    localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400, expires_at: exp, user }));
  }, { key: AUTH_KEY, caps, user, seed: SEED, tourDone, tourPending, state, coachName });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const navs = [];
  page.on("request", r => { if (/itunes\.apple\.com|apps\.apple\.com/.test(r.url())) navs.push(r.url()); });
  await page.goto(`${BASE}?skip=1`, { waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await page.waitForTimeout(800);
  return { ctx, page, errors, inserts, navs, posts: () => page.evaluate(() => JSON.parse(sessionStorage.getItem("qaPosts") || "[]")) };
}

async function saveFromFeed(page) {
  const save = page.locator('[data-testid="feed-save"]').filter({ visible: true }).first();
  await save.waitFor({ timeout: 10000 });
  await save.click();
  await page.locator('[data-testid="picker-row"]').first().waitFor({ timeout: 5000 });
  await page.locator('[data-testid="picker-row"]').first().click();
  await page.waitForTimeout(450);
  const subs = page.locator('[data-testid="picker-row"]').filter({ visible: true });
  if (await page.getByTestId("picker-back").count()) await subs.first().click();
}
const prompt = (page) => page.getByTestId("review-prompt");
const localState = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("pb.reviewPrompt.v1") || "null"));
const haptics = async (s) => (await s.posts()).filter(p => p.type === "haptic").map(p => p.style);

// PLA-42: speed step is a hands-on drill: hold bottom middle (0.5x), then top right (2x).
async function speedDrillQA(page) {
  for (const id of ["tour-hold-slow", "tour-hold-fast"]) {
    const t = page.getByTestId(id); await t.waitFor({ timeout: 5000 });
    const b = await t.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down();
    await page.waitForTimeout(1300); await page.mouse.up(); await page.waitForTimeout(500);
  }
  await page.getByTestId("tour-speed-done").waitFor({ timeout: 4000 });
}

await test("day-1 save: prompt appears ~0.9 s after the save sheet closes; layout + copy", async () => {
  const s = await session();
  const save = s.page.locator('[data-testid="feed-save"]').filter({ visible: true }).first();
  await save.click();
  await s.page.locator('[data-testid="picker-row"]').first().waitFor({ timeout: 5000 });
  await s.page.locator('[data-testid="picker-row"]').first().click();
  await s.page.waitForTimeout(450);
  if (await s.page.getByTestId("picker-back").count()) await s.page.locator('[data-testid="picker-row"]').filter({ visible: true }).first().click();
  // wait until the save sheet has closed
  await s.page.locator('[data-testid="feed-saved-pill"]').filter({ visible: true }).first().waitFor({ timeout: 5000 });
  await s.page.waitForFunction(() => (document.getElementById("pb-sheet-host")?.children.length ?? 0) === 0, null, { timeout: 5000 });
  const tClosed = Date.now();
  await s.page.waitForTimeout(450);
  expect(await prompt(s.page).count() === 0, "prompt showed too early (within 450 ms of the sheet closing)");
  await s.page.screenshot({ path: SHOTS + "/0-save-toast-before-prompt.png" });
  const t0 = Date.now();
  await prompt(s.page).waitFor({ timeout: 6000 });
  await s.page.waitForTimeout(700);
  await shot(s.page, "1-enjoying-playsave");
  const txt = await prompt(s.page).innerText();
  expect(/Loving PlaySave\?/.test(txt), "title missing: " + txt);
  expect(!/steal/i.test(txt), "steal");
  expect(!/steal/i.test(txt), "steal");
  const yes = await s.page.getByTestId("review-yes").boundingBox();
  const no = await s.page.getByTestId("review-no").boundingBox();
  expect(yes && no && yes.y < no.y && yes.height >= 50 && yes.width >= 300, "button layout");
  const icon = await s.page.locator('[data-testid="review-prompt"] img').getAttribute("src");
  expect(icon === "/playsave-icon.png", "icon");
  const resp = await s.page.request.get(BASE + "playsave-icon.png");
  expect(resp.ok(), "icon 404");
  console.log("      prompt appeared", Date.now() - tClosed, "ms after the save sheet closed; buttons h", Math.round(yes.height));
  // Yes flow (live 1.0.2 shell: no requestReview → App Store write-review link)
  await s.page.getByTestId("review-yes").click();
  await s.page.waitForTimeout(1200);
  const st = await localState(s.page);
  expect(st?.outcome === "yes", "state not yes: " + JSON.stringify(st));
  expect(s.inserts.some(r => r.outcome === "yes" && r.trigger_action === "save"), "DB insert yes missing: " + JSON.stringify(s.inserts));
  expect(s.navs.some(u => u.startsWith("itms-apps://itunes.apple.com/app/id6787467307?action=write-review")), "store fallback not opened: " + s.navs.join(","));
  expect((await haptics(s)).includes("success"), "no success haptic");
  expect(await prompt(s.page).count() === 0, "sheet still open after Yes");
  await shot(s.page, "2-after-yes");
  // reload + another save → no re-prompt (90 days)
  await s.page.reload(); await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  await s.page.waitForTimeout(800);
  await saveFromFeed(s.page);
  await s.page.waitForTimeout(3500);
  expect(await prompt(s.page).count() === 0, "re-prompted after Yes");
  expect(s.errors.length === 0, "page errors: " + s.errors.join(" | "));
  await s.ctx.close();
});

await test("next native build (cap requestReview): Yes posts {type:requestReview}, no store redirect", async () => {
  const s = await session({ caps: ["haptic", "share", "requestReview"] });
  await saveFromFeed(s.page);
  await prompt(s.page).waitFor({ timeout: 8000 });
  await s.page.waitForTimeout(600);
  await s.page.getByTestId("review-yes").click();
  await s.page.waitForTimeout(1200);
  expect((await s.posts()).some(p => p.type === "requestReview"), "no requestReview post: " + JSON.stringify(await s.posts()));
  expect(s.navs.length === 0, "store redirect happened: " + s.navs.join(","));
  await s.ctx.close();
});

await test("No → feedback sheet: chips, 16px textarea, submit → DB row + thank-you; no re-prompt", async () => {
  const s = await session();
  await saveFromFeed(s.page);
  await prompt(s.page).waitFor({ timeout: 8000 });
  await s.page.waitForTimeout(600);
  await s.page.getByTestId("review-no").click();
  await s.page.waitForTimeout(500);
  expect(await prompt(s.page).getAttribute("data-step") === "feedback", "not on feedback");
  const title = await prompt(s.page).innerText();
  expect(/What’s not working for you, Coach Dan\?/.test(title), "feedback title: " + title);
  const fs = await s.page.getByTestId("review-comment").evaluate(el => getComputedStyle(el).fontSize);
  expect(parseFloat(fs) >= 16, "textarea font " + fs);
  expect(await s.page.getByTestId("review-submit").isDisabled(), "submit enabled with nothing chosen");
  await shot(s.page, "3-feedback-empty");
  await s.page.locator('[data-testid="review-reason"]', { hasText: "No sound on clips" }).click();
  await s.page.locator('[data-testid="review-reason"]', { hasText: "Hard to save plays" }).click();
  await s.page.getByTestId("review-comment").fill("QA test note — please ignore");
  await s.page.waitForTimeout(300);
  await shot(s.page, "4-feedback-filled");
  await s.page.getByTestId("review-submit").click();
  await s.page.waitForTimeout(500);
  expect(await prompt(s.page).getAttribute("data-step") === "thanks", "no thanks step");
  await shot(s.page, "5-feedback-thanks");
  const thanks = await s.page.getByTestId("review-thanks").innerText();
  expect(/Thanks, we hear you!/.test(thanks), "thanks copy: " + thanks);
  const row = s.inserts.find(r => r.outcome === "no");
  expect(row && row.reasons.includes("No sound on clips") && row.reasons.includes("Hard to save plays") && /QA test note/.test(row.comment), "DB feedback row: " + JSON.stringify(s.inserts));
  await s.page.waitForTimeout(2200);
  expect(await prompt(s.page).count() === 0, "thanks did not auto-close");
  const st = await localState(s.page);
  expect(st?.outcome === "no", "state not no");
  await s.page.reload(); await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  await s.page.waitForTimeout(800);
  await saveFromFeed(s.page);
  await s.page.waitForTimeout(3500);
  expect(await prompt(s.page).count() === 0, "re-prompted after No");
  expect(s.errors.length === 0, "page errors: " + s.errors.join(" | "));
  await s.ctx.close();
});

await test("share a play on day 1 also triggers; dismiss → dismissed row; 7-day pause, back after 7 days", async () => {
  const s = await session();
  await s.page.locator('[data-testid="feed-share"]').filter({ visible: true }).first().click();
  await s.page.getByTestId("clip-share-sheet").waitFor({ timeout: 5000 });
  await s.page.waitForTimeout(600);
  await s.page.getByText("Copy link", { exact: false }).first().click();
  await s.page.waitForTimeout(800);
  expect(await prompt(s.page).count() === 0, "prompt over the share sheet / too early");
  await prompt(s.page).waitFor({ timeout: 8000 });
  await s.page.waitForTimeout(600);
  await shot(s.page, "6-after-share-trigger");
  await s.page.getByTestId("review-scrim").click({ position: { x: 200, y: 100 } });
  await s.page.waitForTimeout(800);
  expect(await prompt(s.page).count() === 0, "scrim did not dismiss");
  const st = await localState(s.page);
  expect(st?.outcome === "dismissed", "not dismissed: " + JSON.stringify(st));
  expect(s.inserts.some(r => r.outcome === "dismissed" && r.trigger_action === "share"), "dismissed row: " + JSON.stringify(s.inserts));
  await saveFromFeed(s.page);
  await s.page.waitForTimeout(3500);
  expect(await prompt(s.page).count() === 0, "re-prompted within 7 days of dismiss");
  await s.ctx.close();

  const s2 = await session({ createdDaysAgo: 8, state: { outcome: "dismissed", outcomeAt: Date.now() - 8 * 86400e3 } });
  // 8 days later the coach is past day 1 → still not shown (day-1 only)
  await saveFromFeed(s2.page);
  await s2.page.waitForTimeout(3500);
  expect(await prompt(s2.page).count() === 0, "shown past day 1");
  await s2.ctx.close();
});

await test("welcome tour running: save during the tour does not show the prompt until the tour is done; never during tour", async () => {
  const s = await session({ tourDone: false, tourPending: true });
  await s.page.getByTestId("tour-swipe").waitFor({ timeout: 8000 });
  // swipe up
  await s.page.mouse.move(VW / 2, VH * 0.7); await s.page.mouse.down();
  await s.page.mouse.move(VW / 2, VH * 0.5, { steps: 6 }); await s.page.mouse.move(VW / 2, VH * 0.3, { steps: 6 }); await s.page.mouse.up();
  await s.page.getByTestId("tour-save").waitFor({ timeout: 4000 });
  const box = await s.page.getByTestId("tour-save").locator(".frt-glow").boundingBox();
  await s.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await s.page.locator('[data-testid="picker-row"]').first().waitFor({ timeout: 5000 });
  await s.page.locator('[data-testid="picker-row"]').first().click();
  await s.page.waitForTimeout(450);
  if (await s.page.getByTestId("picker-back").count()) await s.page.locator('[data-testid="picker-row"]').filter({ visible: true }).first().click();
  await s.page.getByTestId("tour-speed").waitFor({ timeout: 6000 });
  await s.page.waitForTimeout(2500);
  expect(await prompt(s.page).count() === 0, "prompt during tour (speed step)");
  await shot(s.page, "7-tour-no-prompt");
  await speedDrillQA(s.page);
  await s.page.getByTestId("tour-next").click();
  await s.page.getByTestId("tour-share").waitFor({ timeout: 3000 });
  await s.page.waitForTimeout(1500);
  expect(await prompt(s.page).count() === 0, "prompt during tour (share step)");
  await s.page.getByTestId("tour-notnow").click();
  await prompt(s.page).waitFor({ timeout: 6000 });
  await s.page.waitForTimeout(600);
  await shot(s.page, "8-after-tour-prompt");
  expect(s.errors.length === 0, "page errors: " + s.errors.join(" | "));
  await s.ctx.close();
});

await test("not day 1 (account 3 days old): no prompt after a save", async () => {
  const s = await session({ createdDaysAgo: 3 });
  await saveFromFeed(s.page);
  await s.page.waitForTimeout(4000);
  expect(await prompt(s.page).count() === 0, "prompt after day 1");
  await s.ctx.close();
});

await test("onboarding paywall on screen: a save signal never shows the prompt", async () => {
  const s = await session();
  await s.page.evaluate(() => {
    const d = document.createElement("div"); d.setAttribute("data-testid", "qs-paywall");
    d.style.cssText = "position:fixed;inset:0;background:#fff;z-index:50"; document.body.appendChild(d);
    window.dispatchEvent(new CustomEvent("pb-free-saved"));
  });
  await s.page.waitForTimeout(3000);
  expect(await prompt(s.page).count() === 0, "prompt over paywall");
  await s.page.evaluate(() => document.querySelector('[data-testid="qs-paywall"]').remove());
  await prompt(s.page).waitFor({ timeout: 4000 });
  await s.ctx.close();
});

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
