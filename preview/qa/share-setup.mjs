// PLA-29 Share Setup checklist + extension tag ingestion.
//   npx vite --host 127.0.0.1 --port 5193 &
//   PB_WEB_URL=http://127.0.0.1:5193/ node qa/share-setup.mjs   (SHOTS_DIR=/tmp/shots for screenshots)
import { webkit, devices } from "playwright";

const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5193/";
const SHOTS = process.env.SHOTS_DIR;
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const browser = await webkit.launch();
let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); }
}
function expect(cond, msg) { if (!cond) throw new Error(msg); }

async function session({ caps = ["haptic", "share", "shareSetup"], shell = true, meta = { full_name: "Will Massey" } } = {}) {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  const ingests = [];
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  // registered last so it wins over the catch-all above
  await ctx.route("**/functions/v1/ingest-shared-url", r => { ingests.push(r.request().postDataJSON()); r.fulfill({ status: 200, contentType: "application/json", body: '{"play":{"id":"mock"}}' }); });
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  const user = { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated", user_metadata: meta };
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(user) }));
  await ctx.addInitScript(({ key, shell, caps, user }) => {
    window.__posts = [];
    if (shell) {
      window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
      window.__pbShell = { version: "1.0.2", build: "16", caps };
    }
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.onboarded.v1", "1");
    const exp = Math.floor(Date.now() / 1000) + 86400;
    localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer",
      expires_in: 86400, expires_at: exp, user }));
  }, { key: AUTH_KEY, shell, caps, user });
  const page = await ctx.newPage();
  await page.goto(`${BASE}?skip=1`, { waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await page.waitForTimeout(800);
  return { ctx, page, ingests, posts: () => page.evaluate(() => window.__posts) };
}
const openProfile = async (page) => { await page.locator('button[aria-label="Profile"]').click(); await page.waitForTimeout(700); };
const setState = (page, st) => page.evaluate(st => { window.__pbShareSetup = st; window.dispatchEvent(new CustomEvent("pb-share-setup", { detail: st })); }, st);

await test("Get started checklist shows on 1.0.2 shells, asks native for state with the Coach display name (last name)", async () => {
  const s = await session();
  await openProfile(s.page);
  const group = s.page.getByText("Get started");
  expect(await group.count() === 1, "no Get started group");
  expect(await s.page.getByText("Pin to your share bar").count() === 1, "no pin row");
  expect(await s.page.getByText("Set up").count() >= 1, "pin row not in Set up state");
  const posts = await s.posts();
  const st = posts.find(p => p.type === "shareSetup" && p.action === "state");
  expect(st && st.firstName === "Massey", "state request missing display name (last name of Will Massey): " + JSON.stringify(st));
  if (SHOTS) await s.page.screenshot({ path: `${SHOTS}/web-checklist-todo.png` });
  await s.ctx.close();
});

await test("checkmark state follows native pb-share-setup", async () => {
  const s = await session();
  await openProfile(s.page);
  await setState(s.page, { pinned: true, firstShare: true, shareCount: 3 });
  await s.page.waitForTimeout(300);
  expect(await s.page.getByText("Done").count() === 2, "both rows should be Done");
  if (SHOTS) await s.page.screenshot({ path: `${SHOTS}/web-checklist-done.png` });
  await s.ctx.close();
});

await test("tapping the pin row opens the native prompt", async () => {
  const s = await session();
  await openProfile(s.page);
  await s.page.getByText("Pin to your share bar").click();
  await s.page.waitForTimeout(300);
  expect((await s.posts()).some(p => p.type === "shareSetup" && p.action === "open"), "no open post");
  await s.ctx.close();
});

await test("hidden on older shells (no shareSetup cap) and in the browser", async () => {
  const a = await session({ caps: ["haptic", "share"] });
  await openProfile(a.page);
  expect(await a.page.getByText("Get started").count() === 0, "shown on old shell");
  await a.ctx.close();
  const b = await session({ shell: false });
  await openProfile(b.page);
  expect(await b.page.getByText("Get started").count() === 0, "shown in browser");
  await b.ctx.close();
});

await test("leading 'Coach' is stripped from the name", async () => {
  const s = await session({ meta: { name: "Coach Dan Casey" } });
  await openProfile(s.page);
  const st = (await s.posts()).find(p => p.type === "shareSetup" && p.action === "state");
  expect(st && st.firstName === "Casey", "got " + JSON.stringify(st));
  await s.ctx.close();
});

await test("extension tag files the shared clip into that folder (no picker)", async () => {
  const s = await session();
  const url = "https://www.instagram.com/reel/DQa1b2c3d4e/";
  await s.page.evaluate(url => window.dispatchEvent(new CustomEvent("pb-add-categorized",
    { detail: { items: [{ url, tag: "Red Zone", thumb: "x-thumb.jpg" }] } })), url);
  await s.page.waitForTimeout(1500);
  const plays = await s.page.evaluate(() => JSON.parse(localStorage.getItem("playbook.userPlays.v1") || "[]"));
  const p = plays.find(p => /DQa1b2c3d4e/.test(p.sourceUrl));
  expect(p && p.categoryId !== "inbox" && p.savedAt === "Red Zone", "not filed under tag: " + JSON.stringify(p));
  expect(s.ingests.length === 1, "ingest calls " + s.ingests.length);
  expect(await s.page.getByTestId("picker").count() === 0, "picker opened for a tagged clip");
  expect((await s.posts()).some(m => m.type === "categorizedIngested" && m.urls.includes(url)), "not acked to native");
  await s.ctx.close();
});

await test("untagged extension share still opens the picker (unchanged)", async () => {
  const s = await session();
  await s.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-add-categorized",
    { detail: { items: [{ url: "https://x.com/CoachDanCasey/status/2109849384997294188" }] } })));
  await s.page.getByTestId("picker").waitFor({ timeout: 8000 });
  await s.ctx.close();
});

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
