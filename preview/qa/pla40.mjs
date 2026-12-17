
import { webkit, devices } from "playwright";
import fs from "fs";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5300/";
const OUT = process.env.OUT ?? "/workspace/pla40/shots";
fs.mkdirSync(OUT, { recursive: true });
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const IG1 = "https://instagram.com/p/DgwUfIXjbej?fqnt=MTlxbGk0ZXl2MHd0Mg==";
const IG2 = "https://instagram.com/p/Dg6NkjmhECR?hvrq=MXZsNHpyMW5wZzd6dw==";
const browser = await webkit.launch();
const results = [];
function expect(c, m) { if (!c) throw new Error(m); }
async function test(name, fn) { try { await fn(); results.push("PASS " + name); console.log("PASS " + name); } catch (e) { results.push("FAIL " + name + " :: " + e.message); console.log("FAIL " + name + " :: " + e.message); } }

async function ctxFor(feedRows, seed) {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await ctx.route("**/rest/v1/rpc/feed_pool**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(feedRows) }));
  await ctx.route("**/rest/v1/rpc/feed_plays**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(feedRows) }));
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: '{"play":{"id":"mock"}}' }));
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated" }) }));
  await ctx.addInitScript(({ key, seed }) => {
    const exp = Math.floor(Date.now()/1000)+86400;
    localStorage.setItem(key, JSON.stringify({ access_token:"qa.local.token", refresh_token:"qa", token_type:"bearer", expires_in:86400, expires_at:exp, user:{ id:"00000000-0000-0000-0000-0000000000aa", email:"qa@local.test", aud:"authenticated" } }));
    localStorage.setItem("playbook.onboarded.v1", "1");
    if (seed) localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed));
    if (seed && seed.recents) localStorage.setItem("playbook.recentCats.v1", JSON.stringify(seed.recents));
    if (seed && seed.recents) localStorage.setItem("playbook.userPlays.v1", "[]");
  }, { key: AUTH_KEY, seed });
  return ctx;
}
const inbox = (url, i) => ({ id: "user-inbox" + i, categoryId: "inbox", title: "New shared clip", platform: "instagram", sourceUrl: url, savedAt: null, liked: false, views: 0, addedAt: new Date().toISOString(), gradient: ["#1a2440","#0d0d0f"] });

await test("File this play: both IG shares show the whole clip (1 of 2 video, 2 of 2 photo)", async () => {
  const ctx = await ctxFor([], [inbox(IG1, 1), inbox(IG2, 2)]);
  const page = await ctx.newPage();
  await page.goto(BASE + "?skip=1", { waitUntil: "domcontentloaded" });
  const picker = page.getByTestId("picker");
  await picker.waitFor({ timeout: 30000 });
  await page.waitForTimeout(6000);
  const info = await page.evaluate(() => {
    const box = document.querySelector('[data-testid="picker-preview-box"]');
    const v = box?.querySelector("video");
    const ifr = box?.querySelector("iframe");
    return { text: document.querySelector('[data-testid="picker"]').innerText.slice(0, 60), video: v ? { src: v.currentSrc.slice(0, 50), fit: getComputedStyle(v).objectFit, w: v.videoWidth, h: v.videoHeight, paused: v.paused, t: v.currentTime } : null, iframe: !!ifr, box: box?.getBoundingClientRect().height, open: /Open in Instagram/.test(box?.innerText ?? ""), purple: /INSTAGRAM/.test(box?.innerText ?? "") };
  });
  console.log(JSON.stringify(info));
  await page.screenshot({ path: OUT + "/file-this-play-1of2.png" });
  expect(info.video && /cdninstagram/.test(info.video.src), "1 of 2 not playing IG CDN video: " + JSON.stringify(info));
  expect(info.video.fit === "contain", "preview not contain");
  expect(!info.open && !info.purple, "dead end shown");
  // file into Gap Schemes (top-level? Gap Schemes is subcategory of Run Plays) -> pick subcategory directly via recent? click row
  const rows = page.locator('[data-testid="picker-row"]');
  await page.locator('[data-testid="picker-row"][data-cat="7"]').first().click();
  await page.waitForTimeout(800);
  const sub = page.locator('[data-testid="picker-row"]').filter({ hasText: "Gap Schemes" }).first();
  if (await sub.count()) await sub.click();
  await page.waitForTimeout(2500);
  const info2 = await page.evaluate(() => {
    const box = document.querySelector('[data-testid="picker-preview-box"]');
    return { q: document.querySelector('[data-testid="picker-queue"]')?.textContent, photo: !!box?.querySelector('[data-testid="picker-ig-photo"]'), fit: box?.querySelector('[data-testid="picker-ig-photo"]') ? getComputedStyle(box.querySelector('[data-testid="picker-ig-photo"]')).objectFit : null, open: /Open in Instagram/.test(box?.innerText ?? ""), purple: /INSTAGRAM/.test(box?.innerText ?? "") };
  });
  console.log(JSON.stringify(info2));
  await page.screenshot({ path: OUT + "/file-this-play-2of2.png" });
  expect(info2.photo && !info2.open && !info2.purple, "2 of 2 photo not shown: " + JSON.stringify(info2));
  // last row reachable
  const st = await page.evaluate(() => {
    const list = document.querySelector('[data-testid="picker-list"]');
    list.scrollTop = list.scrollHeight;
    const rows = [...document.querySelectorAll('[data-testid="picker-row"]')];
    const last = rows[rows.length - 1].getBoundingClientRect();
    const sheet = document.querySelector('[data-testid="picker"]').getBoundingClientRect();
    return { lastBottom: last.bottom, sheetBottom: sheet.bottom, vh: innerHeight, lastText: rows[rows.length-1].innerText };
  });
  console.log(JSON.stringify(st));
  expect(st.lastBottom <= Math.min(st.sheetBottom, st.vh) - 8, "last row clipped in intake: " + JSON.stringify(st));
  await ctx.close();
});

const feedRows = [
  { id: "ig-feed-1", source_url: "https://instagram.com/p/DgwUfIXjbej?fqnt=MTlxbGk0ZXl2MHd0Mg==", source_platform: "instagram", title: "Gap Schemes clip", thumbnail_url: null, embed_url: "https://www.instagram.com/p/DgwUfIXjbej/embed/", category_name: "Gap Schemes", kind: "share", created_at: new Date().toISOString() },
  { id: "ig-feed-2", source_url: "https://instagram.com/p/Dg6NkjmhECR?hvrq=MXZsNHpyMW5wZzd6dw==", source_platform: "instagram", title: "Screen Game clip", thumbnail_url: null, embed_url: "https://www.instagram.com/p/Dg6NkjmhECR/embed/", category_name: "Screen Game", kind: "share", created_at: new Date(Date.now()-1000).toISOString() },
];

await test("Feed: IG clip plays whole frame in <video>, one IG link, no generic title, sound button; save sheet compact", async () => {
  const ctx = await ctxFor(feedRows, []);
  const page = await ctx.newPage();
  await page.goto(BASE + "?skip=1", { waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Feed"]').waitFor({ timeout: 30000 });
  await page.waitForTimeout(8000);
  const card = page.locator('[data-testid="feed-card-active"]');
  const info = await page.evaluate(() => {
    const c = document.querySelector('[data-testid="feed-card-active"]');
    const v = c?.querySelector("video");
    const t = c?.innerText ?? "";
    return { text: t.replace(/\n+/g, " | "), video: v ? { src: v.currentSrc.slice(0, 45), fit: getComputedStyle(v).objectFit, w: v.videoWidth, h: v.videoHeight, t: v.currentTime, paused: v.paused } : null, iframe: !!c?.querySelector("iframe"), photo: !!c?.querySelector('[data-testid="ig-photo"]'), sound: !!c?.querySelector('[data-testid="feed-sound"]'), viewOnIg: /View on IG/.test(t), orig: /View original on Instagram/.test(t), generic: /clip\b/.test(t) };
  });
  console.log(JSON.stringify(info));
  await page.screenshot({ path: OUT + "/feed-before-save.png" });
  expect((info.video && info.video.fit === "contain") || info.photo, "IG not direct video/photo: " + JSON.stringify(info));
  expect(!info.viewOnIg && info.orig, "duplicate link");
  expect(!/Gap Schemes clip|Screen Game clip/.test(info.text), "generic title shown");
  // open save sheet
  const save = card.locator('[data-testid="feed-save"], [data-testid="feed-saved-pill"]').first();
  if (await save.count()) { await save.click(); } else { console.log("no save button", await card.innerText()); }
  await page.getByTestId("picker").waitFor({ timeout: 8000 });
  await page.waitForTimeout(1500);
  const sh = await page.evaluate(() => {
    const s = document.querySelector('[data-testid="picker"]');
    const r = s.getBoundingClientRect();
    const layer = document.querySelector('[data-testid="picker-layer"]');
    const scrim = layer?.firstElementChild;
    return { top: r.top, height: r.height, vh: innerHeight, frac: r.height / innerHeight, detent: s.getAttribute("data-detent"), scrim: scrim ? getComputedStyle(scrim).backgroundColor : null };
  });
  console.log(JSON.stringify(sh));
  await page.screenshot({ path: OUT + "/feed-save-sheet.png" });
  const end = await page.evaluate(() => {
    const list = document.querySelector('[data-testid="picker-list"]');
    list.scrollTop = list.scrollHeight;
    const rows = [...document.querySelectorAll('[data-testid="picker-row"]')];
    const last = rows[rows.length - 1].getBoundingClientRect();
    return { lastBottom: last.bottom, vh: innerHeight, lastText: rows[rows.length-1].innerText, scrollable: list.scrollHeight > list.clientHeight };
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: OUT + "/feed-save-sheet-scrolled.png" });
  console.log(JSON.stringify(end));
  const play2 = await page.evaluate(async () => { const v = document.querySelector('[data-testid="feed-card-active"] video'); if (!v) return null; const a = v.currentTime; await new Promise(r => setTimeout(r, 1200)); return { a, b: v.currentTime, paused: v.paused }; });
  console.log("behind-sheet video", JSON.stringify(play2));
  const bg = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="picker"]')).backgroundColor);
  console.log("sheet bg", bg);
  expect(/rgb\(11, 36, 20\)/.test(bg), "sheet not forest ink: " + bg);
  expect(await page.locator('[data-testid="picker-grid"]').count() >= 1, "no tile grid");
  await page.evaluate(() => { document.querySelector('[data-testid="picker-list"]').scrollTop = 0; });
  await page.locator('[data-testid="picker-row"][data-cat="1"]').first().click();
  await page.getByTestId("picker-back").waitFor({ timeout: 4000 });
  await page.waitForTimeout(700);
  await page.screenshot({ path: OUT + "/feed-save-drill-pass-plays.png" });
  const subs = await page.locator('[data-testid="picker-row"]').allInnerTexts();
  console.log("drill tiles", JSON.stringify(subs.map(s => s.split("\n")[0])));
  expect(subs.some(s => /All Pass Plays/.test(s)) && subs.some(s => /Quick Game/.test(s)), "drill tiles missing");
  await page.getByTestId("picker-back").click(); await page.waitForTimeout(600);
  expect(await page.locator('[data-testid="picker-row"][data-cat="26"]').count() >= 1, "back did not return to root");
  expect(sh.frac <= 0.49, "sheet not compact");
  expect(end.lastBottom <= end.vh - 8, "last row clipped: " + JSON.stringify(end));
  await ctx.close();
});

await test("Feed save with Recents: 1-tap recent pills on top, tap files + toast", async () => {
  const ctx = await ctxFor(feedRows, []);
  await ctx.addInitScript(() => { localStorage.setItem("playbook.recentCats.v1", JSON.stringify(["10", "2", "22"])); });
  const page = await ctx.newPage();
  await page.goto(BASE + "?skip=1", { waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Feed"]').waitFor({ timeout: 30000 });
  await page.waitForTimeout(7000);
  const card = page.locator('[data-testid="feed-card-active"]');
  await card.locator('[data-testid="feed-save"], [data-testid="feed-saved-pill"]').first().click();
  await page.getByTestId("picker").waitFor({ timeout: 8000 });
  await page.waitForTimeout(1300);
  await page.screenshot({ path: OUT + "/feed-save-sheet-recents.png" });
  const pills = await page.locator('[data-testid="picker-recents"] [data-testid="picker-row"]').allInnerTexts();
  console.log("recents", JSON.stringify(pills));
  expect(pills.length === 3 && /Gap Schemes/.test(pills[0]), "recents wrong");
  await page.locator('[data-testid="picker-recents"] [data-testid="picker-row"]').first().click();
  await page.getByTestId("toast").filter({ hasText: /Saved to Gap Schemes/ }).waitFor({ timeout: 6000 });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: OUT + "/feed-after-recent-save.png" });
  expect(await page.getByTestId("picker").count() === 0, "sheet did not close after 1-tap");
  await ctx.close();
});

await browser.close();
fs.writeFileSync(OUT + "/results.txt", results.join("\n"));
