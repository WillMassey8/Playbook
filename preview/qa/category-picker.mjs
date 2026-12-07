// Category picker + Playbook category screens (feat/sleek-category-picker).
// Runs on a local Vite dev server with the ?skip=1 preview bypass and a fake
// local session, so no real account is touched. Ingest + REST are stubbed.
//   PB_WEB_URL=http://127.0.0.1:5192/ node qa/category-picker.mjs
//   RECORD_DIR=/tmp/vids  → also records the picker and browsing flows (390×844)
import { webkit, devices } from "playwright";

const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5185/";
const RECORD = process.env.RECORD_DIR;
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const browser = await webkit.launch();
let failures = 0;
const results = [];
async function test(name, fn) {
  try { await fn(); results.push("PASS  " + name); console.log("PASS  " + name); }
  catch (e) { failures++; results.push("FAIL  " + name + "\n      " + String(e.message).split("\n")[0]); console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); }
}
function expect(cond, msg) { if (!cond) throw new Error(msg); }
const bodyOf = async (page) => (await page.innerText("body")).replace(/\n+/g, " | ");

const now = Date.now();
const SEED = [
  ["1980441997854011558", "2", "Quick Game clip", "Quick Game"],
  ["2115479115969", "3", "Mesh vs Cover 3", "Rub Routes"],
  ["2069447298044620972", "4", "Bubble screen", "Screen Game"],
  ["2069095673417318780", "8", "Inside Zone Slice", "Inside Zone"],
].map(([id, cat, title, saved], i) => ({
  id: `user-seed${i}`, categoryId: cat, title, platform: "twitter",
  sourceUrl: `https://x.com/CoachDanCasey/status/${id}`, savedAt: saved, liked: false, views: 0,
  addedAt: new Date(now - i * 3600e3).toISOString(), gradient: ["#1a2440", "#0d0d0f"],
}));
const fiveSaved = Array.from({ length: 5 }, (_, i) => ({
  id: "user-cap" + i, categoryId: "3", title: "Cap Clip " + i, platform: "twitter",
  sourceUrl: "https://x.com/seed/status/" + (7000 + i), savedAt: "Rub Routes", liked: false, views: 0,
  addedAt: new Date(now - i * 1000).toISOString(), gradient: ["#111", "#000"],
}));

async function session({ seed = SEED, reducedMotion, record, savedCount } = {}) {
  const opts = { ...devices["iPhone 15 Pro"] };
  if (reducedMotion) opts.reducedMotion = "reduce";
  if (record) opts.recordVideo = { dir: RECORD, size: { width: 390, height: 844 } };
  const ctx = await browser.newContext(opts);
  const ingests = [];
  await ctx.route("**/functions/v1/ingest-shared-url", r => {
    ingests.push(JSON.parse(r.request().postData() || "{}"));
    return r.fulfill({ status: 200, contentType: "application/json", body: '{"play":{"id":"mock"}}' });
  });
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated" }) }));
  await ctx.addInitScript(({ seed, key, savedCount }) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed));
    if (savedCount != null) localStorage.setItem("playbook.savedCount.v1", String(savedCount));
    // Fake local session so share intake runs (all network is stubbed).
    const exp = Math.floor(Date.now() / 1000) + 86400;
    localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer",
      expires_in: 86400, expires_at: exp, user: { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated" } }));
  }, { seed, key: AUTH_KEY, savedCount });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(`${BASE}?skip=1`, { waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await page.waitForTimeout(800);
  return { ctx, page, ingests, errors };
}
const share = (page, urls) => page.evaluate(urls => window.dispatchEvent(new CustomEvent("pb-add-categorized",
  { detail: { items: urls.map(url => ({ url })) } })), urls);
const row = (page, id) => page.locator(`[data-testid="picker-row"][data-cat="${id}"]`).first();
const picker = (page) => page.getByTestId("picker");
const userPlays = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("playbook.userPlays.v1") || "[]"));
async function close(s, name) {
  const v = s.page.video();
  await s.ctx.close();
  if (v && name) { const p = await v.path(); const fs = await import("fs"); fs.renameSync(p, `${RECORD}/${name}.webm`); }
}
const U1 = "https://x.com/CoachDanCasey/status/2109849384997294188";
const U2 = "https://x.com/CoachDanCasey/status/2109849384997294100";
const U3 = "https://x.com/CoachDanCasey/status/2109849384997294111";

await test("share pickup opens the picker sheet with thumbnail, title and suggestions", async () => {
  const s = await session();
  await share(s.page, [U1]);
  await picker(s.page).waitFor({ timeout: 8000 });
  expect(await s.page.getByTestId("picker-thumb").count() === 1, "no clip thumbnail");
  const b = await bodyOf(s.page);
  expect(/File this play/.test(b), "no title");
  expect(/Recent|Suggested/.test(b) && /All categories/.test(b), "no recent/suggested + all sections: " + b.slice(0, 200));
  expect(await picker(s.page).getAttribute("role") === "dialog", "picker is not a dialog");
  expect(await s.page.getByRole("button", { name: /Expand sheet|Shrink sheet/ }).count() === 1, "grabber is not a labelled button");
  expect(s.ingests.length === 1, "share was not ingested once");
  await close(s);
});

await test("pick a category then a subcategory files the clip in one tap each", async () => {
  const s = await session({ record: !!RECORD });
  await share(s.page, [U1]);
  await picker(s.page).waitFor({ timeout: 8000 });
  await s.page.waitForTimeout(700);
  await row(s.page, "1").click();              // Pass Plays drills in
  await s.page.getByTestId("picker-back").waitFor({ timeout: 3000 });
  await s.page.waitForTimeout(500);
  await row(s.page, "5").click();              // a Pass Plays subcategory
  await s.page.getByTestId("toast").filter({ hasText: /Saved to/ }).waitFor({ timeout: 5000 });
  await s.page.waitForTimeout(900);
  expect(await picker(s.page).count() === 0, "picker did not close after filing");
  const p = (await userPlays(s.page)).find(x => x.sourceUrl === U1);
  expect(p && p.categoryId === "5", "clip not filed in subcategory: " + JSON.stringify(p && p.categoryId));
  expect(s.ingests.some(i => i.category_name), "server was not told the category name");
  await s.page.locator('button[aria-label="Playbook"]').click(); await s.page.waitForTimeout(1200);
  await close(s, "picker-flow");
});

await test("Undo on the Saved toast puts the clip back in To file", async () => {
  const s = await session();
  await share(s.page, [U1]);
  await picker(s.page).waitFor({ timeout: 8000 });
  await row(s.page, "20").click();
  await s.page.getByRole("button", { name: "Undo" }).click({ timeout: 5000 });
  await s.page.waitForTimeout(600);
  const p = (await userPlays(s.page)).find(x => x.sourceUrl === U1);
  expect(p && p.categoryId === "inbox", "undo did not return the clip to inbox: " + (p && p.categoryId));
  await close(s);
});

await test("create a new category inline and file into it", async () => {
  const s = await session();
  await share(s.page, [U1]);
  await picker(s.page).waitFor({ timeout: 8000 });
  await s.page.getByTestId("picker-create").first().click();
  await s.page.getByLabel("New category name").fill("Red Zone");
  await s.page.getByTestId("picker-create-submit").click();
  await s.page.getByTestId("toast").filter({ hasText: /Red Zone/ }).waitFor({ timeout: 5000 });
  const cats = await s.page.evaluate(() => JSON.parse(localStorage.getItem("playbook.customCategories.v1") || "[]"));
  expect(cats.some(c => c.name === "Red Zone"), "custom category not stored");
  const p = (await userPlays(s.page)).find(x => x.sourceUrl === U1);
  expect(p && cats.some(c => c.id === p.categoryId), "clip not in new category");
  expect(s.ingests.some(i => i.category_name === "Red Zone"), "server not told the new category name");
  await s.page.waitForTimeout(800);
  await s.page.locator('button[aria-label="Playbook"]').click(); await s.page.waitForTimeout(800);
  expect(/Red Zone/.test(await bodyOf(s.page)), "new category not on Playbook");
  await close(s);
});

await test("search in the picker filters and offers Create", async () => {
  const s = await session();
  await share(s.page, [U1]);
  await picker(s.page).waitFor({ timeout: 8000 });
  await s.page.getByTestId("picker-search").fill("mesh");
  await s.page.waitForTimeout(300);
  let b = await bodyOf(s.page);
  expect(/Create “mesh”|Create "mesh"/i.test(b) || await s.page.getByTestId("picker-create-from-search").count() === 1, "no create-from-search");
  await s.page.getByTestId("picker-search").fill("inside");
  await s.page.waitForTimeout(300);
  expect(await row(s.page, "8").count() === 1, "Inside Zone not found by search");
  expect(await row(s.page, "3").count() === 0, "search did not filter out Rub Routes");
  await close(s);
});

await test("dismiss: drag the grabber down closes and keeps the clip in To file", async () => {
  const s = await session();
  await share(s.page, [U1]);
  await picker(s.page).waitFor({ timeout: 8000 });
  await s.page.waitForTimeout(700);
  const g = await s.page.getByTestId("picker-grabber").boundingBox();
  await s.page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await s.page.mouse.down();
  for (let i = 1; i <= 12; i++) { await s.page.mouse.move(g.x + g.width / 2, g.y + i * 30); await s.page.waitForTimeout(16); }
  await s.page.mouse.up();
  await s.page.waitForTimeout(900);
  expect(await picker(s.page).count() === 0, "drag did not dismiss the sheet");
  await s.page.locator('button[aria-label="Playbook"]').click(); await s.page.waitForTimeout(700);
  expect(await s.page.getByTestId("to-file-tray").count() === 1, "no To file tray for the dismissed clip");
  await s.page.getByTestId("to-file-tray").click();
  await picker(s.page).waitFor({ timeout: 4000 });
  await s.page.getByTestId("picker-close").click(); await s.page.waitForTimeout(800);
  expect(await picker(s.page).count() === 0, "Not now did not close");
  await close(s);
});

await test("queue: three shares are filed one after another (1 of 3 → 3 of 3)", async () => {
  const s = await session({ seed: [] });
  await share(s.page, [U1, U2, U3]);
  await picker(s.page).waitFor({ timeout: 10000 });
  await s.page.waitForTimeout(600);
  expect(/1 of 3/.test(await s.page.getByTestId("picker-queue").innerText()), "queue pill not 1 of 3");
  await row(s.page, "20").click(); await s.page.waitForTimeout(1300);
  expect(/2 of 3/.test(await s.page.getByTestId("picker-queue").innerText()), "did not advance to 2 of 3");
  await s.page.getByTestId("picker-skip").click(); await s.page.waitForTimeout(1000);
  expect(/3 of 3/.test(await s.page.getByTestId("picker-queue").innerText()), "skip did not advance to 3 of 3");
  await row(s.page, "7").click(); await s.page.waitForTimeout(600);
  await row(s.page, "8").click(); await s.page.waitForTimeout(1500);
  expect(await picker(s.page).count() === 0, "picker still open after the last clip");
  const plays = await userPlays(s.page);
  const cat = u => plays.find(p => p.sourceUrl === u)?.categoryId;
  expect(cat(U1) === "20" && cat(U2) === "inbox" && cat(U3) === "8", `queue results ${cat(U1)} ${cat(U2)} ${cat(U3)}`);
  await close(s);
});

await test("6th save shows the free-plan paywall, never $0.96", async () => {
  const s = await session({ seed: fiveSaved, savedCount: 5 });
  await share(s.page, [U1]);
  await picker(s.page).waitFor({ timeout: 8000 });
  await row(s.page, "20").click();
  await s.page.waitForTimeout(1200);
  const b = await bodyOf(s.page);
  expect(/free limit|5 free saves|Get Unlimited|Unlimited/i.test(b), "paywall not shown: " + b.slice(0, 200));
  expect(!/0\.96/.test(b), "paywall shows $0.96");
  expect(/4\.99/.test(b), "paywall missing $4.99");
  const p = (await userPlays(s.page)).find(x => x.sourceUrl === U1);
  expect(!p || p.categoryId === "inbox", "gated clip was filed anyway");
  await close(s);
});

await test("feed Save opens the same picker; saved state is a compact pill, not a repeating toast", async () => {
  const s = await session({ seed: [] });
  await s.page.locator('button[aria-label="Feed"]').click();
  await s.page.getByTestId("feed-save").first().click();
  await picker(s.page).waitFor({ timeout: 5000 });
  await row(s.page, "20").click();
  await s.page.getByTestId("toast").filter({ hasText: /Saved to/ }).waitFor({ timeout: 5000 });
  await s.page.waitForTimeout(800);
  expect(await s.page.getByTestId("feed-saved-pill").count() >= 1, "no saved pill");
  // Relaunch: no toast should appear on its own
  await s.page.reload({ waitUntil: "domcontentloaded" });
  await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  await s.page.waitForTimeout(2500);
  expect(await s.page.getByTestId("toast").count() === 0, "a toast appeared on launch");
  await close(s);
});

await test("browse: category grid with covers and counts, drill into category and subcategory, back labels", async () => {
  const s = await session({ record: !!RECORD });
  const p = s.page;
  await p.locator('button[aria-label="Playbook"]').click(); await p.waitForTimeout(900);
  const cards = p.getByTestId("category-card");
  expect(await cards.count() >= 5, "expected Liked + 4 category cards");
  const label = await cards.nth(1).getAttribute("aria-label");
  expect(/Pass Plays, 3 plays/.test(label || ""), "Pass Plays card label: " + label);
  await cards.nth(1).click(); await p.waitForTimeout(900);
  expect(await p.getByTestId("nav-back").getAttribute("aria-label") === "Back to Playbook", "back label");
  expect(await p.getByTestId("subcategory-card").count() >= 5, "subcategory row missing");
  expect(await p.getByTestId("pb-clip-tile").count() === 3, "clip grid count");
  await p.getByTestId("subcategory-card").first().click(); await p.waitForTimeout(900);
  expect(await p.getByTestId("nav-back").getAttribute("aria-label") === "Back to Pass Plays", "sub back label");
  await p.getByTestId("nav-back").click(); await p.waitForTimeout(800);
  await p.getByLabel("Search Pass Plays").fill("mesh"); await p.waitForTimeout(400);
  expect(await p.getByTestId("pb-clip-tile").count() === 1, "in-category search did not filter");
  await p.getByLabel("Search Pass Plays").fill(""); await p.waitForTimeout(600);
  await p.getByTestId("nav-back").click(); await p.waitForTimeout(800);
  await cards.nth(4).click(); await p.waitForTimeout(900);   // Trick Plays: empty
  expect(await p.getByTestId("empty-state").count() === 1, "no empty state");
  await p.getByTestId("nav-back").click(); await p.waitForTimeout(900);
  await close(s, "browse-flow");
});

await test("select → move (via picker) → undo, and select → remove → undo", async () => {
  const s = await session();
  const p = s.page;
  await p.locator('button[aria-label="Playbook"]').click(); await p.waitForTimeout(700);
  await p.getByTestId("category-card").nth(1).click(); await p.waitForTimeout(800);
  await p.getByTestId("select-toggle").click();
  await p.getByTestId("pb-clip-tile").nth(0).click();
  await p.getByTestId("pb-clip-tile").nth(1).click();
  expect(/Move \(2\)/.test(await p.getByTestId("select-toolbar").innerText()), "toolbar count");
  await p.getByTestId("select-move").click();
  await picker(p).waitFor({ timeout: 4000 });
  await row(p, "20").click();
  await p.getByTestId("toast").filter({ hasText: /Moved/ }).waitFor({ timeout: 5000 });
  let plays = await userPlays(p);
  expect(plays.filter(x => x.categoryId === "20").length === 2, "move did not apply");
  await p.getByRole("button", { name: "Undo" }).click(); await p.waitForTimeout(700);
  plays = await userPlays(p);
  expect(plays.filter(x => x.categoryId === "20").length === 0, "move undo failed");
  await p.waitForTimeout(800);
  if (!(await p.getByTestId("select-toolbar").count())) await p.getByTestId("select-toggle").click();
  await p.getByTestId("pb-clip-tile").nth(0).click();
  await p.getByTestId("select-remove").click();
  await p.getByTestId("toast").filter({ hasText: /Removed 1 play/ }).waitFor({ timeout: 5000 });
  expect((await userPlays(p)).length === 3, "remove did not apply");
  await p.getByRole("button", { name: "Undo" }).click(); await p.waitForTimeout(700);
  expect((await userPlays(p)).length === 4, "remove undo failed");
  await close(s);
});

await test("reduced motion: sheet appears without animation", async () => {
  const s = await session({ reducedMotion: true });
  await share(s.page, [U1]);
  await picker(s.page).waitFor({ timeout: 8000 });
  const dur = await s.page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-testid="picker"], [data-testid="picker"] *')];
    return Math.max(0, ...els.map(e => { const cs = getComputedStyle(e);
      return Math.max(...cs.animationDuration.split(",").map(parseFloat), ...cs.transitionDuration.split(",").map(parseFloat)); }));
  });
  expect(dur <= 0.01, "animation/transition still runs: " + dur + "s");
  await close(s);
});

await test("accessibility: picker and category controls are ≥44pt and labelled", async () => {
  const s = await session();
  await share(s.page, [U1]);
  await picker(s.page).waitFor({ timeout: 8000 });
  await s.page.waitForTimeout(700);
  const bad = await s.page.evaluate(() => [...document.querySelectorAll('[data-testid="picker"] button')]
    .filter(b => b.getBoundingClientRect().width > 0)
    .filter(b => { const r = b.getBoundingClientRect(); return r.height < 44 || r.width < 44 || !(b.getAttribute("aria-label") || b.innerText.trim()); })
    .map(b => (b.getAttribute("aria-label") || b.innerText.trim() || b.outerHTML.slice(0, 60)) + ` ${Math.round(b.getBoundingClientRect().width)}x${Math.round(b.getBoundingClientRect().height)}`));
  expect(bad.length === 0, "small/unlabelled picker buttons: " + bad.join("; "));
  await s.page.getByTestId("picker-close").click(); await s.page.waitForTimeout(800);
  await s.page.locator('button[aria-label="Playbook"]').click(); await s.page.waitForTimeout(700);
  await s.page.getByTestId("category-card").nth(1).click(); await s.page.waitForTimeout(800);
  const bad2 = await s.page.evaluate(() => [...document.querySelectorAll('[data-testid="screen"] button, [data-testid="screen"] [role=button]')]
    .filter(b => b.getBoundingClientRect().width > 0 && b.getBoundingClientRect().right <= window.innerWidth)
    .filter(b => { const r = b.getBoundingClientRect(); return r.height < 44 || r.width < 44 || !(b.getAttribute("aria-label") || b.innerText.trim()); })
    .map(b => (b.getAttribute("aria-label") || b.innerText.trim().slice(0, 30)) + ` ${Math.round(b.getBoundingClientRect().width)}x${Math.round(b.getBoundingClientRect().height)}`));
  expect(bad2.length === 0, "small/unlabelled category buttons: " + bad2.join("; "));
  expect(s.errors.length === 0, "page errors: " + s.errors.join(" | "));
  await close(s);
});

await browser.close();
console.log("\n" + results.join("\n"));
console.log(`\n${results.length - failures}/${results.length} passed`);
process.exit(failures ? 1 : 0);
