// PLA-38b review-prompt engagement gate — headless iPhone-emulated headless QA.
import { chromium, devices } from "playwright";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5199/";
const SHOTS = process.env.SHOTS_DIR ?? "/workspace/pla38b-qa/shots";
const VW = 393, VH = 852;
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/opt/google/chrome/chrome" });
let failures = 0, passes = 0;
async function test(name, fn) {
  try { await fn(); passes++; console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n").slice(0, 3).join(" / ")); }
}
function expect(c, m) { if (!c) throw new Error(m); }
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

async function session({ createdDaysAgo = 0, tourDone = true, tourPending = false, state = null, gate = null, serverSaves = null } = {}) {
  const ctx = await browser.newContext({ userAgent: devices["iPhone 15 Pro"].userAgent, viewport: { width: VW, height: VH }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const inserts = [];
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, play: {} }) }));
  await ctx.route("**/rest/v1/**", r => {
    const req = r.request();
    if (req.url().includes("app_review_feedback") && req.method() === "POST") {
      inserts.push(JSON.parse(req.postData() || "{}"));
      return r.fulfill({ status: 201, contentType: "application/json", body: "" });
    }
    if (req.url().includes("rpc/get_free_usage") && serverSaves != null) {
      return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ used: serverSaves, saves: serverSaves, shares: 0, limit: 5, is_pro: false }) });
    }
    return r.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  const user = { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated",
    created_at: new Date(now - createdDaysAgo * 86400e3 - 3600e3).toISOString(), user_metadata: { full_name: "Dan Casey" } };
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(user) }));
  await ctx.addInitScript(({ key, user, seed, tourDone, tourPending, state, gate }) => {
    window.webkit = { messageHandlers: { playbook: { postMessage: () => {} } } };
    window.__pbShell = { version: "1.0.2", build: "20", caps: ["haptic", "share"] };
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed));
    localStorage.setItem("playbook.onboarded.v1", "1");
    localStorage.setItem("playbook.coachName.v1", "Dan");
    localStorage.setItem("playbook.schoolOnboardingDone.v1", "1");
    if (tourDone) localStorage.setItem("playbook.tourDone.v1", "1");
    if (tourPending) localStorage.setItem("playbook.tourPending.v1", "1");
    if (state) localStorage.setItem("pb.reviewPrompt.v1", JSON.stringify(state));
    if (gate) localStorage.setItem("pb.reviewGate.v1", JSON.stringify(gate));
    const exp = Math.floor(Date.now() / 1000) + 86400;
    localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400, expires_at: exp, user }));
  }, { key: AUTH_KEY, user, seed: SEED, tourDone, tourPending, state, gate });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await open(page);
  return { ctx, page, errors, inserts };
}
async function open(page) {
  await page.goto(`${BASE}?skip=1&review_variant=${process.env.REVIEW_VARIANT ?? "loving_2_saves"}`, { waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await page.waitForTimeout(800);
}
async function reload(page) {
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await page.waitForTimeout(800);
}
async function saveFromFeed(page) {
  const save = page.locator('[data-testid="feed-save"]').filter({ visible: true }).first();
  await save.waitFor({ timeout: 10000 });
  await save.click();
  await page.locator('[data-testid="picker-row"]').first().waitFor({ timeout: 5000 });
  await page.locator('[data-testid="picker-row"]').first().click();
  await page.waitForTimeout(450);
  if (await page.getByTestId("picker-back").count()) await page.locator('[data-testid="picker-row"]').filter({ visible: true }).first().click();
  await page.waitForTimeout(700);
}
async function swipeNext(page) {
  await page.evaluate(() => { let p = document.querySelector('[data-testid=feed-card-active]'); while (p) { const s = getComputedStyle(p); if ((s.overflowY === 'scroll' || s.overflowY === 'auto') && p.scrollHeight > p.clientHeight + 4) { p.scrollBy({ top: p.clientHeight, behavior: 'smooth' }); return; } p = p.parentElement; } });
  await page.waitForTimeout(900);
}
const prompt = (page) => page.getByTestId("review-prompt");
const gate = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("pb.reviewGate.v1") || "null"));
const noPrompt = async (page, ms, msg) => { await page.waitForTimeout(ms); expect(await prompt(page).count() === 0, msg); };

await test("tour finished, then a save: NO prompt (the Dec 27 bug)", async () => {
  const s = await session({ tourDone: false, tourPending: true });
  await s.page.getByTestId("tour-skip").waitFor({ timeout: 8000 });
  await s.page.getByTestId("tour-skip").click();
  await s.page.waitForTimeout(1500);
  const g1 = await gate(s.page);
  expect(g1 && g1.sessions === 1 && g1.tourSession === 1, "tour session not recorded: " + JSON.stringify(g1));
  await saveFromFeed(s.page);
  await noPrompt(s.page, 9000, "prompt showed right after the tour");
  await s.page.screenshot({ path: `${SHOTS}/1-tour-then-save-no-prompt.png` });
  // still same session after more saves
  await swipeNext(s.page); await saveFromFeed(s.page);
  await noPrompt(s.page, 8000, "prompt showed in the tour session after 2 saves");
  expect(s.errors.length === 0, "page errors: " + s.errors.join(" | "));
  await s.ctx.close();
});

await test("first session, 3 saves: NO prompt", async () => {
  const s = await session();
  for (let i = 0; i < 3; i++) { await saveFromFeed(s.page); if (i < 2) await swipeNext(s.page); }
  await noPrompt(s.page, 9000, "prompt showed in the first session");
  const g = await gate(s.page);
  expect(g.sessions === 1, "sessions " + g.sessions);
  expect(g.saves >= 3, "saves not counted: " + JSON.stringify(g));
  await s.page.screenshot({ path: `${SHOTS}/2-first-session-3-saves-no-prompt.png` });
  await s.ctx.close();
});

let cooldownState = null;
await test("second session (cold open), 2 saves: prompt shows, with gate reason", async () => {
  const s = await session();
  await saveFromFeed(s.page);
  await noPrompt(s.page, 4000, "prompt in first session");
  await reload(s.page); // cold open → session 2
  const g = await gate(s.page);
  expect(g.sessions === 2, "sessions after cold open " + g.sessions);
  await swipeNext(s.page);
  await saveFromFeed(s.page); // 2nd save total
  await prompt(s.page).waitFor({ timeout: 10000 });
  await s.page.waitForTimeout(700);
  const reason = await prompt(s.page).getAttribute("data-gate-reason");
  console.log("      review_gate_reason =", reason);
  expect(reason === "session2_plus_2_saves;session=2;saves=2", "gate reason: " + reason);
  await s.page.screenshot({ path: `${SHOTS}/3-second-session-2-saves-prompt.png` });
  // dismiss via scrim → 7-day cooldown
  await s.page.getByTestId("review-scrim").click({ position: { x: 200, y: 100 } });
  await s.page.waitForTimeout(900);
  cooldownState = await s.page.evaluate(() => JSON.parse(localStorage.getItem("pb.reviewPrompt.v1") || "null"));
  expect(cooldownState?.outcome === "dismissed", "not dismissed");
  expect(s.errors.length === 0, "page errors: " + s.errors.join(" | "));
  await s.ctx.close();
});

await test("cooldown: dismissed → no prompt on the next eligible save; back after 7 days", async () => {
  const g2 = { sessions: 1, lastSeenAt: now, hiddenAt: null, firstOpenAt: now - 3600e3, saves: 2, tourDoneAt: 0, tourSession: 0 };
  const s = await session({ state: { outcome: "dismissed", outcomeAt: now - 2 * 86400e3 }, gate: g2 });
  await saveFromFeed(s.page);
  await noPrompt(s.page, 8000, "re-prompted within 7 days of dismiss");
  await s.ctx.close();
  const s2 = await session({ state: { outcome: "dismissed", outcomeAt: now - 8 * 86400e3 }, gate: g2 });
  await saveFromFeed(s2.page);
  await prompt(s2.page).waitFor({ timeout: 10000 });
  await s2.ctx.close();
});

await test("cooldown: answered No → no prompt for 90 days", async () => {
  const g2 = { sessions: 1, lastSeenAt: now, hiddenAt: null, firstOpenAt: now - 3600e3, saves: 2, tourDoneAt: 0, tourSession: 0 };
  const s = await session({ state: { outcome: "no", outcomeAt: now - 30 * 86400e3 }, gate: g2 });
  await saveFromFeed(s.page);
  await noPrompt(s.page, 8000, "re-prompted within 90 days of No");
  await s.ctx.close();
  const s2 = await session({ state: { outcome: "yes", outcomeAt: now - 30 * 86400e3 }, gate: g2 });
  await saveFromFeed(s2.page);
  await noPrompt(s2.page, 8000, "re-prompted within 90 days of Yes");
  await s2.ctx.close();
});

await test("second session but tour finished < 10 min ago (cold reopen right after tour): NO prompt", async () => {
  const g = { sessions: 1, lastSeenAt: now, hiddenAt: null, firstOpenAt: now - 600e3, saves: 3, tourDoneAt: now - 3 * 60e3, tourSession: 1 };
  const s = await session({ gate: g });
  expect((await gate(s.page)).sessions === 2, "not session 2");
  await saveFromFeed(s.page);
  await noPrompt(s.page, 8000, "prompt within 10 min of tour");
  await s.ctx.close();
});

await test("7-day window: first open 8 days ago → NO prompt even when engaged", async () => {
  const g = { sessions: 2, lastSeenAt: now, hiddenAt: null, firstOpenAt: now - 8 * 86400e3, saves: 4, tourDoneAt: 0, tourSession: 0 };
  const s = await session({ createdDaysAgo: 8, gate: g });
  await saveFromFeed(s.page);
  await noPrompt(s.page, 8000, "prompt after 7-day window");
  await s.ctx.close();
});

await test("7-day window: account 3 days old (was blocked by the old 24 h rule) + engaged → prompt", async () => {
  const g = { sessions: 1, lastSeenAt: now, hiddenAt: null, firstOpenAt: now - 3 * 86400e3, saves: 2, tourDoneAt: 0, tourSession: 0 };
  const s = await session({ createdDaysAgo: 3, gate: g });
  await saveFromFeed(s.page);
  await prompt(s.page).waitFor({ timeout: 10000 });
  await s.ctx.close();
});

await test("server free-tier save count is used when higher (session 2, 0 local saves, 2 server saves) → prompt", async () => {
  const g = { sessions: 1, lastSeenAt: now, hiddenAt: null, firstOpenAt: now - 3600e3, saves: 0, tourDoneAt: 0, tourSession: 0 };
  const s = await session({ gate: g, serverSaves: 2 });
  // share trigger avoids adding a local save
  await s.page.locator('[data-testid="feed-share"]').filter({ visible: true }).first().click();
  await s.page.getByTestId("clip-share-sheet").waitFor({ timeout: 5000 });
  await s.page.waitForTimeout(600);
  await s.page.getByText("Copy link", { exact: false }).first().click();
  await prompt(s.page).waitFor({ timeout: 10000 });
  const reason = await prompt(s.page).getAttribute("data-gate-reason");
  console.log("      review_gate_reason =", reason);
  expect(/saves=2$/.test(reason || ""), "server saves not used: " + reason);
  await s.ctx.close();
});

await test("never over the save prompt / post-tour school step / sign-in gate", async () => {
  for (const id of ["save-nudge", "post-tour-school-onboarding", "signup-gate"]) {
    const g = { sessions: 1, lastSeenAt: now, hiddenAt: null, firstOpenAt: now - 3600e3, saves: 2, tourDoneAt: 0, tourSession: 0 };
    const s = await session({ gate: g });
    await s.page.evaluate((id) => {
      const d = document.createElement("div"); d.setAttribute("data-testid", id); d.id = "qa-block";
      d.style.cssText = "position:fixed;inset:0;background:#fff;z-index:50"; document.body.appendChild(d);
      window.dispatchEvent(new CustomEvent("pb-free-saved"));
    }, id);
    await noPrompt(s.page, 3500, "prompt over " + id);
    await s.page.evaluate(() => document.getElementById("qa-block").remove());
    await prompt(s.page).waitFor({ timeout: 5000 });
    await s.ctx.close();
  }
});

await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
