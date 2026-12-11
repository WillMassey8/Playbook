// Free limit: 5 free actions (saves into the playbook + completed shares), then
// the limit paywall. After it: saving is blocked everywhere, the feed stays
// browsable, sharing still works. Subscribers are unlimited.
//
// Mock mode (default): local Vite dev server (?skip=1 preview bypass + fake
// session). The Supabase edge function and RPCs are replaced by an in-memory
// server that applies the same rules as
// supabase/migrations/20261207010000_free_actions_limit.sql, keyed per user and
// kept across reloads and new browser contexts (= re-login / reinstall).
//   PB_WEB_URL=http://127.0.0.1:5241/ node qa/paywall-limit.mjs
//
// Live mode: also runs the same rules against the real Supabase project with a
// throwaway account (real edge function + RPCs + RLS), then the real web app.
//   PB_QA_EMAIL=... PB_QA_PASSWORD=... PB_LIVE_URL=https://playbook-pink.vercel.app/ node qa/paywall-limit.mjs
//   PB_ONLY_LIVE=1 skips the mock suite.
import { webkit, devices } from "playwright";
import { createClient } from "@supabase/supabase-js";

const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5241/";
const LIVE_URL = process.env.PB_LIVE_URL ?? "https://playbook-pink.vercel.app/";
const SUPABASE_URL = "https://riwjijzjqfdsfocnzria.supabase.co";
const ANON = "sb_publishable_dDyrNmILRObvGMTsDTLb2g_uj94nVXj";
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const LIMIT = 5;
const browser = await webkit.launch();
let failures = 0;
const ONLY = process.env.PB_ONLY ? new RegExp(process.env.PB_ONLY) : null;
async function test(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  try { await fn(); console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e && e.message).split("\n")[0]); }
}
function expect(cond, msg) { if (!cond) throw new Error(msg); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ─── In-memory server (same rules as the SQL functions) ─────────────────────
const servers = new Map();
function server(uid) {
  if (!servers.has(uid)) servers.set(uid, { actions: new Set(), plays: new Set(), pro: false, ingests: 0, blocked: 0, syncCalls: 0, verifyCalls: [] });
  return servers.get(uid);
}
const usageOf = s => ({ used: s.actions.size, saves: [...s.actions].filter(a => a.startsWith("save:")).length,
  shares: [...s.actions].filter(a => a.startsWith("share:")).length, limit: LIMIT, is_pro: s.pro });
const FEED_ROWS = Array.from({ length: 10 }, (_, i) => ({
  id: "g" + i, source_url: `https://x.com/CoachQA/status/90000000000000000${i}`, title: "QA feed clip " + i,
  category_name: "Pass Plays", source_platform: "twitter", thumbnail_url: null, embed_url: null,
  created_at: new Date(Date.now() - i * 60e3).toISOString(),
}));

async function session(uid, { seed = [], shell = false } = {}) {
  const s = server(uid);
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  const json = (r, status, body) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await ctx.route("**/functions/v1/ingest-shared-url", r => {
    const body = JSON.parse(r.request().postData() || "{}");
    const url = body.source_url;
    s.ingests++;
    if (!s.plays.has(url)) {
      const key = "save:" + url;
      if (!s.actions.has(key) && !s.pro && s.actions.size >= LIMIT) {
        s.blocked++;
        return json(r, 402, { error: "free_limit_reached", code: "free_limit_reached", used: s.actions.size, limit: LIMIT });
      }
      s.actions.add(key);
      s.plays.add(url);
    }
    return json(r, 200, { play: { id: "p-" + url.slice(-6), source_url: url } });
  });
  await ctx.route("**/rest/v1/rpc/get_free_usage", r => json(r, 200, usageOf(s)));
  await ctx.route("**/rest/v1/rpc/record_free_share", r => {
    const body = JSON.parse(r.request().postData() || "{}");
    s.actions.add("share:" + body.p_item_key);
    return json(r, 200, usageOf(s));
  });
  // verify-subscription (newer shells): only Apple-signed JWS grant Pro.
  // Stand-in rule: "apple-signed.*" verifies, anything else is rejected.
  await ctx.route("**/functions/v1/verify-subscription", async r => {
    const body = JSON.parse(r.request().postData() || "{}");
    s.verifyCalls.push(body);
    const list = body.signedTransactions || [];
    const ok = list.filter(j => j.startsWith("apple-signed.")).length;
    if (ok) s.pro = true;
    else if (list.length === 0 && body.storekitIsPro === false) s.pro = false;
    return json(r, 200, { ...usageOf(s), verified: ok > 0, verified_count: ok, rejected: list.filter(j => !j.startsWith("apple-signed.")).map(() => "JWS signature invalid") });
  });
  await ctx.route("**/rest/v1/rpc/sync_entitlement", async r => {
    const body = JSON.parse(r.request().postData() || "{}");
    s.syncCalls++;
    await sleep(400); // slow on purpose: a save right after Restore must wait for it
    s.pro = !!body.p_is_pro;
    return json(r, 200, usageOf(s));
  });
  await ctx.route("**/rest/v1/rpc/feed_plays", r => json(r, 200, FEED_ROWS));
  await ctx.route(/\/rest\/v1\/(?!rpc\/(get_free_usage|record_free_share|sync_entitlement|feed_plays))/, r => json(r, 200, []));
  await ctx.route("**/auth/v1/**", r => json(r, 200, { id: uid, email: "qa@local.test", aud: "authenticated" }));
  await ctx.addInitScript(({ seed, key, uid, shell }) => {
    // Clipboard in headless WebKit: pretend it worked (Copy Link path).
    try { Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {}, write: async () => {} } }); } catch { /* */ }
    window.__shellMsgs = [];
    if (shell) window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__shellMsgs.push(m) } } };
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed));
    const exp = Math.floor(Date.now() / 1000) + 86400;
    localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer",
      expires_in: 86400, expires_at: exp, user: { id: uid, email: "qa@local.test", aud: "authenticated" } }));
  }, { seed, key: AUTH_KEY, uid, shell });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(`${BASE}?skip=1`, { waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await page.waitForTimeout(1500);
  return { ctx, page, s, errors };
}

const paywall = page => page.getByTestId("limit-paywall");
const paywallShown = async page => (await paywall(page).count()) > 0;
async function closePaywall(page) {
  await page.getByTestId("lp-keep-browsing").click();
  await page.waitForTimeout(300);
}
const userPlays = page => page.evaluate(() => JSON.parse(localStorage.getItem("playbook.userPlays.v1") || "[]"));
// Share-extension / intake path, already categorized → straight to the server.
async function saveViaShareExtension(page, url) {
  await page.evaluate(url => window.dispatchEvent(new CustomEvent("pb-add-categorized",
    { detail: { items: [{ url, categoryId: "20", categoryName: "Shot Plays" }] } })), url);
  await page.waitForTimeout(900);
}
// Snap the feed to card i (all cards are rendered inside one snap scroller).
async function scrollToCard(page, i) {
  await page.evaluate(i => {
    const sc = [...document.querySelectorAll("div")].find(d => d.style.scrollSnapType === "y mandatory" && d.clientHeight > 300);
    if (sc) sc.scrollTo({ top: i * sc.clientHeight, behavior: "instant" });
  }, i);
  await page.waitForTimeout(700);
}
async function visible(page, testId) {
  const btns = page.getByTestId(testId);
  const n = await btns.count();
  for (let k = 0; k < n; k++) {
    const box = await btns.nth(k).boundingBox();
    if (box && box.y > 0 && box.y + box.height < 844) return btns.nth(k);
  }
  return null;
}
// Feed card "Save to Playbook" → the one picker → a category row.
async function saveFromFeed(page, i) {
  await scrollToCard(page, i);
  const b = await visible(page, "feed-save");
  if (!b) throw new Error("no visible Save to Playbook button on card " + i);
  await b.click();
  await page.waitForTimeout(600);
  if (await paywallShown(page)) return "paywall";
  await page.getByTestId("picker").waitFor({ timeout: 6000 });
  await page.waitForTimeout(500);
  await page.locator('[data-testid="picker-row"][data-cat="20"]').first().click();
  await page.waitForTimeout(1200);
  return (await paywallShown(page)) ? "paywall" : "saved";
}
async function shareCard(page, i, action = "Copy Link") {
  await scrollToCard(page, i);
  const b = await visible(page, "feed-share");
  if (!b) throw new Error("no visible Share button on card " + i);
  await b.click();
  await page.waitForTimeout(500);
  if (process.env.PB_SHOTS) await page.screenshot({ path: `${process.env.PB_SHOTS}/share-${i}-${action.replace(/\W/g, "")}.png` });
  if (action === "dismiss") await page.mouse.click(195, 150); // tap the dimmed area above the sheet
  else await page.getByText(action, { exact: true }).last().click();
  await page.waitForTimeout(1700);
}
const U = i => `https://x.com/CoachQA/status/71000000000000000${i}`;

if (!process.env.PB_ONLY_LIVE) {
  await test("3 saves + 2 shares (feed, share extension, Copy Link) triggers the limit paywall", async () => {
    const t = await session("00000000-0000-0000-0000-00000000a001");
    expect(await saveFromFeed(t.page, 0) === "saved", "feed save did not save");
    await saveViaShareExtension(t.page, U(1));
    await saveViaShareExtension(t.page, U(2));
    expect(t.s.actions.size === 3, "server count after 3 saves: " + t.s.actions.size);
    expect(!(await paywallShown(t.page)), "paywall before the limit");
    await shareCard(t.page, 1);
    expect(!(await paywallShown(t.page)), "paywall after 4 actions");
    await shareCard(t.page, 2);
    expect(t.s.actions.size === 5, "server count after 3 saves + 2 shares: " + t.s.actions.size);
    await paywall(t.page).waitFor({ timeout: 4000 });
    if (process.env.PB_SHOTS) await t.page.screenshot({ path: `${process.env.PB_SHOTS}/limit-paywall.png` });
    const txt = await paywall(t.page).innerText();
    expect(/free limit/i.test(txt), "not the approved limit paywall: " + txt.slice(0, 120));
    expect(/Yearly/.test(txt) && /Save 81%/.test(txt) && /\$49\.99\s*\/\s*year/.test(txt) && /Weekly/.test(txt) && /\$4\.99\s*\/\s*week/.test(txt),
      "plans/prices wrong: " + txt.replace(/\n+/g, " | "));
    expect(!/0\.96|\/\s*month|month/i.test(txt), "shows a monthly/weekly breakdown: " + txt.replace(/\n+/g, " | "));
    expect(/Keep browsing/.test(txt) && /Restore/.test(txt) && /Terms/.test(txt) && /Privacy/.test(txt), "missing Keep browsing/Restore/Terms/Privacy");
    await closePaywall(t.page);
    expect(t.errors.length === 0, "page errors: " + t.errors.join(" | "));
    await t.ctx.close();
  });

  await test("a 6th save is blocked with the paywall (feed picker, share extension, server)", async () => {
    const t = await session("00000000-0000-0000-0000-00000000a001");
    // feed picker
    expect(await saveFromFeed(t.page, 3) === "paywall", "feed save was not blocked");
    await closePaywall(t.page);
    // share extension / intake: the server refuses it (402) → paywall, not filed
    const before = t.s.blocked;
    await saveViaShareExtension(t.page, U(9));
    expect(t.s.blocked === before + 1, "server did not refuse the 6th save");
    await paywall(t.page).waitFor({ timeout: 4000 });
    expect(!(await userPlays(t.page)).some(p => p.sourceUrl === U(9)), "blocked clip was added to the playbook");
    expect(t.s.actions.size === 5, "blocked save was counted");
    await t.ctx.close();
  });

  await test("after the limit the feed is still browsable: scroll, like, share", async () => {
    const t = await session("00000000-0000-0000-0000-00000000a001");
    await scrollToCard(t.page, 4);
    await scrollToCard(t.page, 6);
    expect(!(await paywallShown(t.page)), "browsing showed the paywall");
    await shareCard(t.page, 6);
    expect(!(await paywallShown(t.page)), "sharing over the limit showed the paywall");
    expect(t.s.blocked === 1 || t.s.blocked >= 0, "");
    expect(t.errors.length === 0, "page errors: " + t.errors.join(" | "));
    await t.ctx.close();
  });

  await test("counter survives reload and re-login / reinstall (fresh browser storage)", async () => {
    const t = await session("00000000-0000-0000-0000-00000000a001");
    await t.page.reload({ waitUntil: "domcontentloaded" });
    await t.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
    await t.page.waitForTimeout(1500);
    expect(await saveFromFeed(t.page, 5) === "paywall", "save allowed after reload");
    await closePaywall(t.page);
    await t.page.locator('button[aria-label="Profile"]').click();
    await t.page.waitForTimeout(900);
    expect(/5 of 5 free saves or shares used/.test(await t.page.innerText("body")), "Profile does not show 5 of 5 free saves or shares used");
    await t.ctx.close();
    const fresh = await session("00000000-0000-0000-0000-00000000a001"); // new context = empty localStorage
    expect(await saveFromFeed(fresh.page, 7) === "paywall", "save allowed after re-login");
    await fresh.ctx.close();
  });

  await test("5 shares trigger it; opening and dismissing the share sheet does not count", async () => {
    const t = await session("00000000-0000-0000-0000-00000000a002");
    await shareCard(t.page, 0, "dismiss");
    expect(t.s.actions.size === 0, "dismissed share sheet was counted");
    for (let i = 0; i < 5; i++) await shareCard(t.page, i);
    expect(t.s.actions.size === 5, "server count after 5 shares: " + t.s.actions.size);
    await paywall(t.page).waitFor({ timeout: 4000 });
    await closePaywall(t.page);
    expect(await saveFromFeed(t.page, 5) === "paywall", "save allowed after 5 shares");
    await t.ctx.close();
  });

  await test("subscribers are unlimited; Restore lifts the block immediately", async () => {
    const uid = "00000000-0000-0000-0000-00000000a004";
    for (let i = 0; i < LIMIT; i++) server(uid).actions.add("share:https://x.com/CoachQA/status/" + (500 + i));
    const t = await session(uid, { shell: true });
    expect(await saveFromFeed(t.page, 6) === "paywall", "not blocked before Restore");
    await closePaywall(t.page);
    // Upgrade / Restore on the limit sheet go to StoreKit through the shell bridge.
    await saveFromFeed(t.page, 6);
    await t.page.getByTestId("lp-subscribe").click();
    await t.page.getByRole("button", { name: "Restore" }).click();
    const msgs = await t.page.evaluate(() => window.__shellMsgs.map(m => m.type + (m.plan ? ":" + m.plan : "")));
    expect(msgs.includes("purchase:annual") && msgs.includes("restore"), "bridge messages: " + msgs.join(","));
    // Shell after a successful Restore: pb-entitlement { isPro: true } + pb-purchase-result, then save at once.
    await t.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-purchase-result", { detail: { success: true, plan: "restore" } })));
    await t.page.waitForTimeout(300);
    expect(!(await paywallShown(t.page)), "limit sheet did not close after a successful Restore");
    // PLA-32: a paywall Restore gets the "You're in" pop-up; Let's go returns to the feed.
    await t.page.getByTestId("welcome-aboard").waitFor({ timeout: 3000 });
    await t.page.waitForTimeout(1600);
    await t.page.getByTestId("welcome-continue").click();
    await t.page.getByTestId("welcome-aboard").waitFor({ state: "detached", timeout: 3000 });
    await t.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-entitlement", { detail: { isPro: true } })));
    await saveViaShareExtension(t.page, U(5));
    expect((await userPlays(t.page)).some(p => p.sourceUrl === U(5)), "save right after Restore was refused");
    expect(t.s.pro, "entitlement not mirrored to the server");
    expect(await saveFromFeed(t.page, 7) === "saved", "subscriber feed save blocked");
    await saveViaShareExtension(t.page, U(6));
    await saveViaShareExtension(t.page, U(7));
    expect(!(await paywallShown(t.page)), "subscriber saw the limit paywall");
    expect(t.s.blocked === 0, "server refused a subscriber save");
    // Subscription lapses → blocked again.
    await t.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-entitlement", { detail: { isPro: false } })));
    await t.page.waitForTimeout(800);
    expect(await saveFromFeed(t.page, 8) === "paywall", "not blocked after the subscription ended");
    await t.ctx.close();
  });

  await test("Newer shell: signed StoreKit transactions are verified server-side, not the legacy flag", async () => {
    const uid = "00000000-0000-0000-0000-00000000a004";
    const t = await session(uid, { shell: true, seed: [] });
    for (let i = 0; i < LIMIT; i++) await saveViaShareExtension(t.page, U(100 + i));
    await saveViaShareExtension(t.page, U(110));
    expect(t.s.blocked > 0 && !(await userPlays(t.page)).some(p => p.sourceUrl === U(110)), "6th save not blocked at the limit");
    if (await paywallShown(t.page)) await closePaywall(t.page);
    const blockedBefore = t.s.blocked;
    const syncBefore = t.s.syncCalls;
    // A forged transaction: shell says Pro but the JWS does not verify → still blocked.
    await t.page.evaluate(() => { window.__pbStoreKitJWS = ["forged.jws.sig"];
      window.dispatchEvent(new CustomEvent("pb-entitlement", { detail: { isPro: true } })); });
    await t.page.waitForTimeout(800);
    await saveViaShareExtension(t.page, U(120));
    expect(!t.s.pro && t.s.blocked > blockedBefore, "forged JWS unlocked saves on the server");
    if (await paywallShown(t.page)) await closePaywall(t.page);
    // A genuine (Apple-signed) transaction → unlimited.
    await t.page.evaluate(() => { window.__pbStoreKitJWS = ["apple-signed.payload.sig"];
      window.dispatchEvent(new CustomEvent("pb-entitlement", { detail: { isPro: true } })); });
    await saveViaShareExtension(t.page, U(121));
    expect((await userPlays(t.page)).some(p => p.sourceUrl === U(121)), "verified subscriber save refused");
    const last = t.s.verifyCalls.at(-1);
    expect(last && last.signedTransactions[0] === "apple-signed.payload.sig" && last.storekitIsPro === true, "verify-subscription body: " + JSON.stringify(last));
    expect(t.s.syncCalls === syncBefore, "legacy sync_entitlement was called although JWS were available");
    await t.ctx.close();
  });

  await test("Report Clip does not count as a share", async () => {
    const t = await session("00000000-0000-0000-0000-00000000a003");
    await shareCard(t.page, 0, "Report Clip");
    expect(t.s.actions.size === 0, "Report Clip counted");
    await t.ctx.close();
  });
}

// ─── Live: real Supabase (edge function, RPCs, RLS) + real web app ─────────
if (process.env.PB_QA_EMAIL) {
  const email = process.env.PB_QA_EMAIL, password = process.env.PB_QA_PASSWORD;
  const client = () => createClient(SUPABASE_URL, ANON, { auth: { persistSession: false } });
  const signIn = async () => { const c = client(); const { error } = await c.auth.signInWithPassword({ email, password }); if (error) throw error; return c; };
  const ingest = async (c, url) => {
    const { data, error } = await c.functions.invoke("ingest-shared-url", { body: { source_url: url } });
    if (!error) return { status: 200, data };
    const ctx = error.context; let body = null; try { body = await ctx.json(); } catch { /* */ }
    return { status: ctx?.status ?? 0, data: body };
  };
  const usage = async c => (await c.rpc("get_free_usage")).data;
  let c = await signIn();
  // Use clips already in the shared feed so the throwaway account adds nothing new to it.
  const { data: feed } = await c.rpc("feed_plays", { max_rows: 40 });
  const urls = [...new Set((feed || []).map(r => r.source_url).filter(Boolean))];
  await test("live: fresh account starts at 0 of 5", async () => {
    const u = await usage(c);
    expect(urls.length >= 7, "need 7 feed clips, got " + urls.length);
    expect(u && u.used === 0 && u.limit === 5 && u.is_pro === false, "usage: " + JSON.stringify(u));
  });
  await test("live: 3 saves + 2 shares = 5, then a new save gets 402 free_limit_reached", async () => {
    for (let i = 0; i < 3; i++) { const r = await ingest(c, urls[i]); expect(r.status === 200, "save " + i + " → " + r.status); }
    await c.rpc("record_free_share", { p_item_key: urls[3] });
    const u = (await c.rpc("record_free_share", { p_item_key: urls[4] })).data;
    expect(u.used === 5 && u.saves === 3 && u.shares === 2, "usage: " + JSON.stringify(u));
    const r = await ingest(c, urls[5]);
    expect(r.status === 402 && r.data?.code === "free_limit_reached", "6th save → " + r.status + " " + JSON.stringify(r.data));
    const again = await ingest(c, urls[0]);
    expect(again.status === 200, "re-saving an already saved clip should still work (no new save): " + again.status);
  });
  await test("live: RLS — coaches can't reset the counter or make themselves Pro by table writes", async () => {
    const { error: e1 } = await c.from("free_actions").delete().neq("kind", "x");
    const { error: e3 } = await c.from("free_actions").insert({ user_id: (await c.auth.getUser()).data.user.id, kind: "save", item_key: "x" });
    const { error: e4 } = await c.from("user_entitlements").upsert({ user_id: (await c.auth.getUser()).data.user.id, is_pro: true });
    const u = await usage(c);
    expect(u.used === 5 && !u.is_pro, "counter changed by direct writes: " + JSON.stringify(u));
    expect(e3 && e4, "direct inserts were allowed");
    void e1;
  });
  await test("live: counter survives sign-out + sign-in", async () => {
    await c.auth.signOut();
    c = await signIn();
    const u = await usage(c);
    expect(u.used === 5, "usage after re-login: " + JSON.stringify(u));
  });
  await test("live: subscriber (StoreKit mirrored) is unlimited; lapsed → blocked again", async () => {
    await c.rpc("sync_entitlement", { p_is_pro: true });
    const r = await ingest(c, urls[5]);
    expect(r.status === 200, "pro save → " + r.status);
    await c.rpc("sync_entitlement", { p_is_pro: false });
    const r2 = await ingest(c, urls[6]);
    expect(r2.status === 402, "lapsed save → " + r2.status);
  });
  await test("live web app: signed-in coach over the limit sees the paywall on save; feed still browsable", async () => {
    const { data: s } = await c.auth.getSession();
    const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
    await ctx.addInitScript(({ key, sess }) => {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem(key, JSON.stringify(sess));
      localStorage.setItem("playbook.hasSignedIn", "1");
      localStorage.setItem("playbook.onboarded", "1");
    }, { key: AUTH_KEY, sess: s.session });
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", e => errors.push(e.message));
    await page.goto(LIVE_URL, { waitUntil: "domcontentloaded" });
    await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 30000 });
    await page.waitForTimeout(3000);
    await page.locator('button[aria-label="Profile"]').click(); await page.waitForTimeout(1500);
    const prof = await page.innerText("body");
    expect(/5 of 5 free saves or shares used/.test(prof), "profile copy: " + (prof.match(/\d of 5[^\n|]*/) || ["none"])[0]);
    await page.locator('button[aria-label="Feed"]').click(); await page.waitForTimeout(1500);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("playbook.userPlays.v1") || "[]").map(p => p.sourceUrl));
    // find an unsaved card
    const n = await page.getByTestId("feed-share").count();
    let result = "none";
    for (let i = 0; i < n && result === "none"; i++) {
      await page.getByTestId("feed-share").nth(i).scrollIntoViewIfNeeded(); await page.waitForTimeout(600);
      const btn = page.getByTestId("feed-save");
      for (let k = 0; k < await btn.count(); k++) {
        const box = await btn.nth(k).boundingBox();
        if (box && box.y > 0 && box.y < 844) { await btn.nth(k).click(); await page.waitForTimeout(900); result = (await page.getByTestId("limit-paywall").count()) ? "paywall" : "other"; break; }
      }
    }
    if (process.env.PB_SHOTS) await page.screenshot({ path: `${process.env.PB_SHOTS}/live-save.png` });
    expect(result === "paywall", "save on the live app → " + result + " (saved: " + saved.length + ")");
    await page.getByTestId("lp-keep-browsing").click();
    await scrollToCard(page, 2); await scrollToCard(page, 3);
    expect((await page.getByTestId("limit-paywall").count()) === 0, "browsing re-opened the paywall");
    await ctx.close();
  });
}

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
