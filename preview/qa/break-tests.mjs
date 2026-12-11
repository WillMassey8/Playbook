// PlaySave "try to break it" regression tests for the web app the iOS shell loads.
// QA_LOGIN=skip (local dev only) uses the ?skip=1 preview bypass instead of a real account.
//
// Runs against the Vite dev server in iPhone-sized WebKit (closest engine to
// WKWebView). The native bridge, clipboard, navigator.share and the
// ingest-shared-url edge function are stubbed, so nothing is written to the
// production database.
//
//   cd preview && npx vite --host 127.0.0.1 --port 5179 &
//   npm i --no-save playwright && npx playwright install webkit
//   QA_LOGIN='email:password' node qa/break-tests.mjs     # throwaway Supabase user
//
import { webkit, devices } from "playwright";

const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5179/";
const QA = process.env.QA_LOGIN;
if (!QA) { console.error("Set QA_LOGIN=email:password for a throwaway test user"); process.exit(2); }

const browser = await webkit.launch();
let failures = 0;
const results = [];

async function session({ signedIn = true, seedPlays = 0 } = {}) {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  const ingests = [], auth = [];
  await ctx.route("**/functions/v1/ingest-shared-url", r => { ingests.push(JSON.parse(r.request().postData() || "{}")); return r.fulfill({ status: 200, contentType: "application/json", body: '{"play":{"id":"mock"}}' }); });
  await ctx.route("**/rest/v1/rpc/feed_like_counts**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await ctx.route("**/rest/v1/play_likes**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await ctx.route("**/rest/v1/plays?**", r => {
    if (r.request().method() === "GET") return r.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    return r.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  await ctx.route("**/auth/v1/signup**", r => { auth.push("signup"); return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "00000000-0000-0000-0000-000000000001", aud: "authenticated", role: "", email: "x@y.z", identities: [], user_metadata: {}, app_metadata: {}, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }) }); });
  await ctx.route("**/auth/v1/token?grant_type=password", r => { auth.push("signin"); return r.continue(); });
  await ctx.addInitScript(({ seedPlays }) => {
    window.__fx = [];
    const rec = (k, v) => window.__fx.push({ k, v });
    window.open = (u) => { rec("open", u); return {}; };
    if (navigator.clipboard) navigator.clipboard.writeText = async t => rec("clip", t);
    navigator.share = async d => rec("share", d);
    window.webkit = { messageHandlers: { playbook: { postMessage: m => rec("bridge", m) }, pbdiag: { postMessage: () => {} } } };
    if (seedPlays && !sessionStorage.getItem("seeded")) {
      sessionStorage.setItem("seeded", "1");
      const arr = [];
      for (let i = 0; i < seedPlays; i++) arr.push({ id: "user-seed" + i, categoryId: "3", title: "Seed " + i, platform: "twitter", sourceUrl: "https://x.com/seed/status/" + (1000 + i), savedAt: "Rub Routes", liked: false, views: 0, addedAt: new Date().toISOString(), gradient: ["#111", "#000"] });
      localStorage.setItem("playbook.userPlays.v1", JSON.stringify(arr));
    }
  }, { seedPlays });
  if (signedIn) await fakeSession(ctx);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(signedIn ? (QA === "skip" ? `${BASE}?skip=1` : `${BASE}?qaLogin=${encodeURIComponent(QA)}`) : BASE);
  if (signedIn) await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  else await page.getByRole("button", { name: "Get Started" }).waitFor({ timeout: 20000 });
  const fx = (k) => page.evaluate(k => window.__fx.filter(x => x.k === k).map(x => x.v), k);
  const body = async () => (await page.innerText("body")).replace(/\n+/g, " | ");
  const tab = async (t) => { await page.locator(`button[aria-label="${t}"]`).click(); await page.waitForTimeout(700); };
  return { ctx, page, ingests, auth, errors, fx, body, tab };
}

// QA_LOGIN=skip: a fake local session so share intake / ingest paths run (network is stubbed).
const fakeSession = (ctx) => QA === "skip" ? ctx.addInitScript(() => {
  if (sessionStorage.getItem("fakeSess")) return; sessionStorage.setItem("fakeSess", "1");
  localStorage.setItem("sb-riwjijzjqfdsfocnzria-auth-token", JSON.stringify({ access_token: "qa.local", refresh_token: "qa", token_type: "bearer",
    expires_in: 86400, expires_at: Math.floor(Date.now() / 1000) + 86400, user: { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated" } }));
}) : Promise.resolve();
async function test(name, fn) {
  try { await fn(); results.push(`PASS  ${name}`); }
  catch (e) { failures++; results.push(`FAIL  ${name}\n      ${e.message.split("\n")[0]}`); }
}
function expect(cond, msg) { if (!cond) throw new Error(msg); }
const hitNotNow = (page) => page.evaluate(() => {
  const b = [...document.querySelectorAll("button")].filter(b => b.innerText.trim() === "Not now").find(b => {
    const r = b.getBoundingClientRect(); const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return t && (b === t || b.contains(t)); });
  if (b) b.click(); return !!b;
});
const clickFeedShare = (page) => page.evaluate(() => {
  const b = [...document.querySelectorAll("button")].find(b => {
    if (b.innerText.trim() !== "Share") return false;
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.top > 40 && r.top < window.innerHeight - 40;
  });
  if (b) b.click();
  return !!b;
});

await test("tab bar buttons have accessible names", async () => {
  const s = await session();
  for (const t of ["Feed", "Playbook", "Profile"]) expect(await s.page.locator(`button[aria-label="${t}"]`).count() === 1, `no ${t} tab`);
  await s.ctx.close();
});

await test("new account: Playbook header and Liked Plays don't count sample clips", async () => {
  const s = await session();
  await s.tab("Playbook");
  const b = await s.body();
  expect(/0 plays ·/.test(b), `header was: ${b.slice(0, 60)}`);
  expect(/Liked Plays \| 0 plays/.test(b), "Liked Plays should start at 0");
  await s.ctx.close();
});

await test("liking a feed clip shows in Liked Plays and survives a reload", async () => {
  const s = await session();
  await s.page.getByRole("button", { name: "Like" }).first().click();
  await s.tab("Playbook");
  expect(/Liked Plays \| 1 play/.test(await s.body()), "like not counted");
  await s.page.reload(); await s.page.locator('button[aria-label="Playbook"]').waitFor();
  await s.tab("Playbook");
  await s.page.getByText("Liked Plays").first().click(); await s.page.waitForTimeout(800);
  expect(/1 clip/.test(await s.body()), "like lost after reload");
  await s.ctx.close();
});

await test("liked clip stays in Liked Plays after saving it; row count matches the list", async () => {
  const s = await session();
  const p = s.page;
  await p.getByRole("button", { name: "Like" }).first().click();
  await p.getByTestId("feed-save").first().click(); await p.waitForTimeout(700);
  await p.locator('[data-testid="picker-row"][data-cat="1"]').click(); await p.waitForTimeout(500);
  await p.locator('[data-testid="picker-row"][data-cat="3"]').click();
  await p.waitForTimeout(2500);
  await s.tab("Playbook");
  const row = (await s.body()).match(/Liked Plays \| (\d+) play/);
  expect(row && row[1] === "1", `Liked Plays row: ${row && row[1]}`);
  await p.getByText("Liked Plays").first().click(); await p.waitForTimeout(1000);
  expect(/Liked Plays \| 1 clip/.test(await s.body()), "saved clip dropped out of Liked Plays");
  await s.ctx.close();
});

await test("share sheet: Copy Link copies, app icons share, Report opens support", async () => {
  const s = await session();
  await s.page.getByText("Share", { exact: true }).first().waitFor({ timeout: 15000 });
  expect(await clickFeedShare(s.page), "feed Share button not found"); await s.page.waitForTimeout(500);
  await s.page.getByText("Copy Link", { exact: true }).click(); await s.page.waitForTimeout(300);
  expect((await s.fx("clip")).some(u => /^https:\/\//.test(u)), "Copy Link did not write the clipboard");
  await s.page.waitForTimeout(1400);
  expect(await clickFeedShare(s.page), "feed Share button not found (2)"); await s.page.waitForTimeout(500);
  await s.page.locator('[aria-label="Share via Messages"]').click(); await s.page.waitForTimeout(300);
  expect((await s.fx("share")).length === 1, "share target did not call navigator.share");
  expect(await clickFeedShare(s.page), "feed Share button not found (3)"); await s.page.waitForTimeout(500);
  await s.page.getByText("Report Clip", { exact: true }).click(); await s.page.waitForTimeout(300);
  const opened = (await s.fx("bridge")).filter(m => m.type === "openURL").map(m => m.url);
  expect(opened.some(u => /support\.html\?report=/.test(u)), `Report Clip opened: ${opened}`);
  expect(!(await s.fx("open")).some(u => /^mailto:/.test(u)), "Report Clip still uses window.open(mailto:)");
  await s.ctx.close();
});

const openImport = async (s) => { await s.tab("Profile"); await s.page.getByText("Sharing & Import", { exact: true }).click(); await s.page.waitForTimeout(600); };
const importUrl = async (s, url) => {
  await s.page.locator("input").first().fill(url);
  await s.page.getByText("Continue", { exact: true }).click(); await s.page.waitForTimeout(600);
  // Duplicates are stopped before the picker opens.
  const row = s.page.locator('[data-testid="picker-row"][data-cat="20"]').first();
  try { await row.waitFor({ timeout: 4000 }); } catch { return; }
  await row.click(); await s.page.waitForTimeout(1500);
};

await test("import: rejects unsupported links and junk", async () => {
  const s = await session();
  await openImport(s);
  for (const junk of ["https://www.google.com/search?q=football", "x".repeat(600), "   "]) {
    await s.page.locator("input").first().fill(junk);
    expect(await s.page.getByRole("button", { name: "Continue" }).isDisabled(), `Continue enabled for ${junk.slice(0, 30)}`);
  }
  await s.ctx.close();
});

await test("import: canonicalizes, persists to account, blocks duplicates", async () => {
  const s = await session();
  await openImport(s);
  await importUrl(s, "https://twitter.com/CoachDanCasey/status/2109849384997294188?s=20");
  await openImport(s);
  await importUrl(s, "https://x.com/CoachDanCasey/status/2109849384997294188");
  expect(s.ingests.length === 1, `expected 1 ingest, got ${s.ingests.length}`);
  expect(s.ingests[0].source_url === "https://x.com/CoachDanCasey/status/2109849384997294188", `not canonical: ${s.ingests[0].source_url}`);
  await s.tab("Playbook");
  expect(/1 play ·/.test(await s.body()), "duplicate import was added");
  await s.ctx.close();
});

await test("import: 6th save hits the free-plan paywall", async () => {
  const s = await session({ seedPlays: 5 });
  await openImport(s);
  await importUrl(s, "https://x.com/CoachDanCasey/status/2109849384997294188");
  expect(/You've used your 5 free saves/.test(await s.body()), "paywall not shown");
  expect(s.ingests.length === 0, "gated import still hit the server");
  await s.ctx.close();
});

await test("share intake overlay goes away after declining the paywall", async () => {
  const s = await session({ seedPlays: 5 });
  await s.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-add-categorized", { detail: { items: [{ url: "https://x.com/CoachDanCasey/status/2069447298044620972" }] } })));
  await s.page.waitForTimeout(1800);
  await s.page.locator('[data-testid="picker-row"][data-cat="20"]').first().click();
  await s.page.waitForTimeout(900);
  expect(await hitNotNow(s.page), "paywall Not now missing"); await s.page.waitForTimeout(700);
  expect(await s.page.getByTestId("picker").count() === 0, "intake picker still open");
  await s.tab("Playbook");
  expect(/Playbook \|/.test(await s.body()), "still trapped behind the overlay");
  await s.ctx.close();
});

await test("email sign-in: wrong password says so; rapid taps send one request", async () => {
  const s = await session({ signedIn: false });
  await s.page.getByText("I already have an account", { exact: true }).click(); await s.page.waitForTimeout(500);
  await s.page.getByText(/sign in with email/i).first().click(); await s.page.waitForTimeout(500);
  await s.page.locator("input").first().fill(QA.split(":")[0]);
  await s.page.locator("input[type=password]").fill("definitely-wrong-1");
  await s.page.evaluate(() => { const el = [...document.querySelectorAll("[role=button]")].find(e => e.innerText.trim() === "Continue"); el.click(); setTimeout(() => el.click(), 30); setTimeout(() => el.click(), 60); });
  await s.page.waitForTimeout(4000);
  const b = await s.body();
  expect(/That email and password don't match/.test(b), "wrong-password message missing");
  expect(!/Account created/.test(b), "still says Account created");
  expect(s.auth.filter(x => x === "signin").length === 1, `sign-in requests: ${s.auth.join(",")}`);
  await s.ctx.close();
});

await test("onboarding: progress bar from screen 2; paywall Continue sends one purchase", async () => {
  const s = await session({ signedIn: false });
  const p = s.page;
  await p.getByRole("button", { name: "Get Started" }).click(); await p.waitForTimeout(600);
  const first = await s.body();
  expect(/Keep your plays safe\./.test(first), `screen 2 wrong: ${first.slice(0, 60)}`);
  expect(!/\d\/\d/.test(first), "old step counter shown");
  expect(await p.getByRole("progressbar").count() === 1, "no progress bar");
  await s.ctx.close();
  // Signed in, mid-onboarding at the paywall (as after "Save your first play").
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await ctx.addInitScript(() => {
    window.__fx = [];
    window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__fx.push({ k: "bridge", v: m }) } } };
    if (sessionStorage.getItem("seeded")) return; sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.onboarding.v2", JSON.stringify({ step: "paywall", role: "Head coach", sources: ["X"], goals: ["Build my playbook"], savedCat: null }));
    localStorage.setItem("sb-riwjijzjqfdsfocnzria-auth-token", JSON.stringify({ access_token: "qa.local", refresh_token: "qa", token_type: "bearer",
      expires_in: 86400, expires_at: Math.floor(Date.now() / 1000) + 86400, user: { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated" } }));
  });
  const q = await ctx.newPage();
  await q.goto(BASE);
  await q.getByTestId("qs-subscribe").waitFor({ timeout: 20000 });
  const b = (await q.innerText("body")).replace(/\s+/g, " ");
  expect(/\$49\.99\/year/.test(b) && /Save 81%/.test(b) && /\$4\.99\/week/.test(b), "prices wrong: " + b.slice(0, 160));
  expect(!/\$0\.96|steal/i.test(b), "forbidden copy");
  await q.evaluate(() => { const el = document.querySelector('[data-testid="qs-subscribe"]'); el.click(); setTimeout(() => el.click(), 40); setTimeout(() => el.click(), 80); });
  await q.waitForTimeout(400);
  const buys = (await q.evaluate(() => window.__fx.filter(x => x.k === "bridge").map(x => x.v))).filter(m => m.type === "purchase");
  expect(buys.length === 1 && buys[0].plan === "annual", `purchase requests: ${JSON.stringify(buys)}`);
  await ctx.close();
});

await test("TikTok clips show the TikTok glyph, not Instagram's", async () => {
  const s = await session();
  const ok = await s.page.evaluate(() => {
    const a = [...document.querySelectorAll("a")].find(a => a.innerText.includes("View on TikTok"));
    if (!a) return "no tiktok clip in feed";
    return a.querySelector("rect[rx='4.5']") ? "instagram glyph" : "ok";
  });
  expect(ok === "ok" || ok === "no tiktok clip in feed", ok);
  await s.ctx.close();
});

await browser.close();
console.log(results.join("\n"));
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
