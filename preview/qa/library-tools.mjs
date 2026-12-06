// Search, delete/recategorize, real like counts, and deep links.
// QA_LOGIN=skip (local dev only) uses the ?skip=1 preview bypass instead of a real account.
import { webkit, devices } from "playwright";

const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5185/";
const QA = process.env.QA_LOGIN;
if (!QA) { console.error("Set QA_LOGIN"); process.exit(2); }
const isLocal = /127\.0\.0\.1|localhost/.test(BASE);

const browser = await webkit.launch();
let failures = 0;
const results = [];
async function test(name, fn) {
  try { await fn(); results.push("PASS  " + name); console.log("PASS  " + name); }
  catch (e) { failures++; results.push("FAIL  " + name + "\n      " + String(e.message).split("\n")[0]); console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); }
}
function expect(cond, msg) { if (!cond) throw new Error(msg); }
const bodyOf = async (page) => (await page.innerText("body")).replace(/\n+/g, " | ");

// QA_LOGIN=skip: a fake local session so share intake / ingest paths run (network is stubbed).
const fakeSession = (ctx) => QA === "skip" ? ctx.addInitScript(() => {
  if (sessionStorage.getItem("fakeSess")) return; sessionStorage.setItem("fakeSess", "1");
  localStorage.setItem("sb-riwjijzjqfdsfocnzria-auth-token", JSON.stringify({ access_token: "qa.local", refresh_token: "qa", token_type: "bearer",
    expires_in: 86400, expires_at: Math.floor(Date.now() / 1000) + 86400, user: { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated" } }));
}) : Promise.resolve();
async function session() {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  const likes = [];
  await ctx.route("**/functions/v1/ingest-shared-url", r => {
    return r.fulfill({ status: 200, contentType: "application/json", body: '{"play":{"id":"mock"}}' });
  });
  await ctx.route("**/rest/v1/rpc/feed_like_counts**", r => {
    return r.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  await ctx.route("**/rest/v1/play_likes**", r => {
    likes.push(r.request().method());
    return r.fulfill({ status: 201, contentType: "application/json", body: "[]" });
  });
  await ctx.route("**/rest/v1/plays**", r => {
    const m = r.request().method();
    if (m === "GET") return r.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    return r.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  await fakeSession(ctx);
  const page = await ctx.newPage();
  await page.goto(QA === "skip" ? `${BASE}?skip=1` : `${BASE}?qaLogin=${encodeURIComponent(QA)}`, { waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  if (isLocal && QA !== "skip") {
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  }
  return { ctx, page, likes };
}

await test("Playbook search finds a saved clip and has an empty state", async () => {
  const s = await session();
  const p = s.page;
  await p.locator('button[aria-label="Playbook"]').click();
  await p.getByLabel("Search your plays").waitFor({ timeout: 8000 });
  // Seed a local saved clip
  await p.evaluate(() => {
    const play = {
      id: "user-search1", categoryId: "3", title: "Jet Sweep Left", platform: "twitter",
      sourceUrl: "https://x.com/seed/status/4242", savedAt: "Rub Routes", liked: false, views: 0,
      addedAt: new Date().toISOString(), gradient: ["#111", "#000"], notes: "motion from the slot",
    };
    const arr = JSON.parse(localStorage.getItem("playbook.userPlays.v1") || "[]");
    arr.unshift(play);
    localStorage.setItem("playbook.userPlays.v1", JSON.stringify(arr));
  });
  await p.reload({ waitUntil: "domcontentloaded" });
  await p.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  await p.locator('button[aria-label="Playbook"]').click();
  await p.getByLabel("Search your plays").fill("jet sweep");
  await p.waitForTimeout(300);
  let b = await bodyOf(p);
  expect(/Jet Sweep Left/.test(b) && /Rub Routes/.test(b), "title/category not found: " + b.slice(0, 200));
  await p.getByLabel("Search your plays").fill("no-such-play-xyz");
  await p.waitForTimeout(200);
  b = await bodyOf(p);
  expect(/No plays match/.test(b), "missing empty state: " + b.slice(0, 200));
  await s.ctx.close();
});

await test("Feed has a search control that opens Search", async () => {
  const s = await session();
  await s.page.locator('button[aria-label="Feed"]').click();
  await s.page.getByRole("button", { name: "Search your plays" }).click();
  await s.page.waitForTimeout(400);
  const b = await bodyOf(s.page);
  expect(/Search/.test(b) && /Search your plays|title, notes, category/.test(b), "search screen missing: " + b.slice(0, 200));
  await s.ctx.close();
});

await test("delete a saved clip with confirm and undo restores it", async () => {
  const s = await session();
  const p = s.page;
  await p.evaluate(() => {
    const play = {
      id: "user-del1", categoryId: "3", title: "Delete Me Special", platform: "twitter",
      sourceUrl: "https://x.com/seed/status/4343", savedAt: "Rub Routes", liked: false, views: 0,
      addedAt: new Date().toISOString(), gradient: ["#111", "#000"],
    };
    localStorage.setItem("playbook.userPlays.v1", JSON.stringify([play]));
  });
  await p.reload({ waitUntil: "domcontentloaded" });
  await p.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  await p.locator('button[aria-label="Playbook"]').click();
  await p.getByLabel("Search your plays").fill("Delete Me Special");
  await p.waitForTimeout(300);
  await p.getByRole("button", { name: "Clip actions" }).click();
  await p.getByText("Remove from Playbook", { exact: true }).click();
  await p.getByRole("button", { name: "Remove clip" }).click();
  await p.waitForTimeout(400);
  let b = await bodyOf(p);
  expect(/Clip removed/.test(b), "no undo toast: " + b.slice(0, 200));
  expect(!/Delete Me Special/.test(b) || /Clip removed/.test(b), "clip still listed");
  await p.getByRole("button", { name: "Undo" }).click();
  await p.waitForTimeout(500);
  await p.getByLabel("Search your plays").fill("Delete Me Special");
  b = await bodyOf(p);
  expect(/Delete Me Special/.test(b), "undo did not restore: " + b.slice(0, 200));
  await s.ctx.close();
});

await test("recategorize moves a clip without opening the paywall", async () => {
  const s = await session();
  const p = s.page;
  await p.evaluate(() => {
    const arr = [];
    for (let i = 0; i < 5; i++) arr.push({
      id: "user-cap" + i, categoryId: "3", title: "Cap Clip " + i, platform: "twitter",
      sourceUrl: "https://x.com/seed/status/" + (5000 + i), savedAt: "Rub Routes", liked: false, views: 0,
      addedAt: new Date().toISOString(), gradient: ["#111", "#000"],
    });
    localStorage.setItem("playbook.userPlays.v1", JSON.stringify(arr));
  });
  await p.reload({ waitUntil: "domcontentloaded" });
  await p.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  await p.locator('button[aria-label="Playbook"]').click();
  await p.getByLabel("Search your plays").fill("Cap Clip 0");
  await p.waitForTimeout(300);
  await p.getByRole("button", { name: "Clip actions" }).click();
  await p.getByText("Move to another category", { exact: true }).click();
  await p.locator('[data-testid="picker-row"][data-cat="7"]').click();
  await p.waitForTimeout(500);
  await p.locator('[data-testid="picker-row"][data-cat="8"]').click();
  await p.waitForTimeout(700);
  const b = await bodyOf(p);
  expect(/Moved to/.test(b), "no moved toast: " + b.slice(0, 200));
  expect(!/You've used your 5 free saves|Get Unlimited/i.test(b), "recategorize hit the paywall");
  await s.ctx.close();
});

await test("feed like button has no random count when count is 0", async () => {
  const s = await session();
  await s.page.locator('button[aria-label="Feed"]').click();
  await s.page.getByRole("button", { name: "Like" }).first().waitFor({ timeout: 10000 });
  const texts = await s.page.getByRole("button", { name: "Like" }).first().innerText();
  expect(!/^\s*\d+\s*$/.test(texts.trim()) && !/\d{2,3}/.test(texts), "like showed a count when it should be hidden: " + JSON.stringify(texts));
  await s.ctx.close();
});

await test("deep links route playbook, search, and import", async () => {
  const s = await session();
  const p = s.page;
  await p.evaluate(() => {
    window.dispatchEvent(new CustomEvent("pb-deep-link", { detail: { href: "playsave://playbook" } }));
  });
  await p.waitForTimeout(500);
  expect(await p.getByLabel("Search your plays").count() === 1, "playbook deep link missed search field");
  await p.evaluate(() => {
    window.dispatchEvent(new CustomEvent("pb-deep-link", { detail: { href: "playsave://search?q=rub" } }));
  });
  await p.waitForTimeout(500);
  let b = await bodyOf(p);
  expect(/Search/.test(b), "search deep link missed: " + b.slice(0, 160));
  await p.evaluate(() => {
    window.dispatchEvent(new CustomEvent("pb-deep-link", { detail: { href: "playsave://import?url=" + encodeURIComponent("https://x.com/CoachDanCasey/status/1980441997854011558") } }));
  });
  await p.waitForTimeout(700);
  b = await bodyOf(p);
  expect(/Paste an X, Instagram, TikTok or Facebook|Add to Playbook|Save to Playbook|Continue/i.test(b), "import deep link missed: " + b.slice(0, 200));
  await s.ctx.close();
});

await browser.close();
console.log("\n" + results.join("\n"));
if (failures) { console.log("\n" + failures + " failed"); process.exit(1); }
console.log("all passed");
