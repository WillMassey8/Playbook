// PostHog analytics QA (src/lib/analytics.ts). NOTHING is sent to PostHog: every
// request to *.posthog.com is intercepted and answered locally; we decode the
// bodies and assert on them.
//
// The production BUILD is served from disk under the real hostnames
// (https://playbook-pink.vercel.app, a preview host, localhost) through
// Playwright routes, so the hostname-based environment rules run for real.
// Supabase (auth, RPC, edge functions) is mocked.
//
//   node qa/analytics.mjs                 (builds into $TMPDIR first)
//   PB_DIST=/path/to/dist node qa/analytics.mjs   (reuse a build made with VERCEL_GIT_COMMIT_SHA=qa1234567…)
import { webkit, devices } from "playwright";
import { execSync } from "node:child_process";
import { readFileSync, existsSync, mkdtempSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SHA = "qa12345";
let DIST = process.env.PB_DIST;
if (!DIST) {
  DIST = mkdtempSync(join(tmpdir(), "pb-analytics-dist-"));
  console.log("building into " + DIST);
  execSync(`npx vite build --outDir ${DIST} --emptyOutDir`, { cwd: join(here, ".."), stdio: "pipe",
    env: { ...process.env, VERCEL_GIT_COMMIT_SHA: SHA + "ffffffff", VERCEL_ENV: "" } });
}
const PROD = "https://playbook-pink.vercel.app";
const PREVIEW = "https://playbook-git-feat-x-wills-projects.vercel.app";
const SUPABASE = "https://riwjijzjqfdsfocnzria.supabase.co";
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".mp4": "video/mp4",
  ".woff2": "font/woff2", ".woff": "font/woff", ".png": "image/png", ".json": "application/json" };

const browser = await webkit.launch();
let failures = 0;
const ONLY = process.env.PB_ONLY ? new RegExp(process.env.PB_ONLY) : null;
async function test(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  try { await fn(); console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e && e.message).split("\n")[0]); }
}
function expect(c, m) { if (!c) throw new Error(m); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ─── PostHog interception ────────────────────────────────────────────────────
function decodeBody(buf, url) {
  if (!buf) return [];
  let b = buf;
  if (b.length > 2 && b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b);
  let text = b.toString("utf8");
  if (text.startsWith("data=")) {
    text = decodeURIComponent(text.slice(5));
    if (!text.startsWith("{") && !text.startsWith("[")) text = Buffer.from(text, "base64").toString("utf8");
  }
  let j; try { j = JSON.parse(text); } catch { return []; }
  const arr = Array.isArray(j) ? j : Array.isArray(j.batch) ? j.batch.map(e => ({ ...e, api_key: e.api_key ?? j.api_key })) : [j];
  return arr.filter(e => e && e.event);
}

// ─── Supabase mocks + a page factory ─────────────────────────────────────────
const json = (r, status, body) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const FEED_ROWS = Array.from({ length: 10 }, (_, i) => ({
  id: "g" + i, source_url: `https://x.com/CoachQA/status/91000000000000000${i}`, title: "QA feed clip " + i,
  category_name: "Pass Plays", source_platform: "twitter", thumbnail_url: null, embed_url: null,
  created_at: new Date(Date.now() - i * 60e3).toISOString(),
}));
const serverState = new Map();
const srv = uid => { if (!serverState.has(uid)) serverState.set(uid, { actions: new Set(), plays: new Set(), pro: false }); return serverState.get(uid); };
const LIMIT = 5;
const usageOf = s => ({ used: s.actions.size, saves: [...s.actions].filter(a => a.startsWith("save:")).length,
  shares: [...s.actions].filter(a => a.startsWith("share:")).length, limit: LIMIT, is_pro: s.pro });

/**
 * opts: host (origin), path ("/?qa=1"), webdriver (false = pretend to be a human), shell ({version,build,env}|null),
 *       uid/email (seed a signed-in session), hasSignedIn, authMode ("existing"|"new") for the email form.
 */
async function open(opts = {}) {
  const { host = PROD, path = "/", webdriver = false, shell = null, uid = null, email = "coach.qa@gmail.com",
    hasSignedIn = false, authMode = "existing" } = opts;
  const ph = { requests: 0, events: [], keys: new Set(), paths: [] };
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  ctx.on("page", () => {});
  const origin = new URL(host).origin;
  const user = (id, created = "2025-01-01T00:00:00Z") => ({ id, email, aud: "authenticated", created_at: created,
    last_sign_in_at: new Date().toISOString(), app_metadata: { provider: "email" } });
  const s = uid ? srv(uid) : null;

  await ctx.route(/posthog\.com/, async r => {
    const req = r.request();
    const pth = new URL(req.url()).pathname;
    ph.paths.push(pth);
    if (/\/(e|i\/v0\/e|batch|capture|s)\/?(\?|$)/.test(pth + "?")) {
      ph.requests++;
      for (const e of decodeBody(req.postDataBuffer(), req.url())) { ph.events.push(e); if (e.api_key) ph.keys.add(e.api_key); }
      return json(r, 200, { status: 1 });
    }
    ph.requests += 0;
    return json(r, 200, { featureFlags: {}, config: { enable_collect_everything: false }, sessionRecording: { endpoint: "/s/", sampleRate: "1.00", minimumDurationMilliseconds: 0 }, captureDeadClicks: false });
  });
  await ctx.route(`${SUPABASE}/**`, async r => {
    const req = r.request(); const u = new URL(req.url()); const p = u.pathname;
    if (p.endsWith("/auth/v1/token")) {
      if (authMode === "new") return json(r, 400, { error: "invalid_grant", error_description: "Invalid login credentials" });
      const id = uid ?? "00000000-0000-0000-0000-0000000000e1";
      return json(r, 200, { access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400,
        expires_at: Math.floor(Date.now() / 1000) + 86400, user: user(id) });
    }
    if (p.endsWith("/auth/v1/signup")) {
      const id = "00000000-0000-0000-0000-0000000000e2";
      return json(r, 200, { access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400,
        expires_at: Math.floor(Date.now() / 1000) + 86400,
        user: { ...user(id, new Date().toISOString()), identities: [{ id }] } });
    }
    if (p.endsWith("/auth/v1/logout")) return r.fulfill({ status: 204, body: "" });
    if (p.includes("/auth/v1/")) return json(r, 200, user(uid ?? "00000000-0000-0000-0000-0000000000e1"));
    if (p.endsWith("/functions/v1/delete-account")) return json(r, 200, { ok: true });
    if (p.endsWith("/functions/v1/ingest-shared-url")) {
      const body = JSON.parse(req.postData() || "{}");
      if (s && !s.plays.has(body.source_url)) {
        if (!s.pro && s.actions.size >= LIMIT && !s.actions.has("save:" + body.source_url))
          return json(r, 402, { error: "free_limit_reached", code: "free_limit_reached" });
        s.actions.add("save:" + body.source_url); s.plays.add(body.source_url);
      }
      return json(r, 200, { play: { id: "p1", source_url: body.source_url } });
    }
    if (p.endsWith("/rpc/get_free_usage")) return json(r, 200, s ? usageOf(s) : { used: 0, saves: 0, shares: 0, limit: LIMIT, is_pro: false });
    if (p.endsWith("/rpc/record_free_share")) {
      const body = JSON.parse(req.postData() || "{}"); if (s) s.actions.add("share:" + body.p_item_key);
      return json(r, 200, s ? usageOf(s) : {});
    }
    if (p.endsWith("/rpc/sync_entitlement")) return json(r, 200, s ? usageOf(s) : {});
    if (p.endsWith("/rpc/feed_plays")) return json(r, 200, FEED_ROWS);
    return json(r, 200, []);
  });
  // The built site, served from disk under the chosen hostname.
  await ctx.route(url => url.origin === origin, async r => {
    const u = new URL(r.request().url());
    let f = join(DIST, decodeURIComponent(u.pathname));
    if (u.pathname === "/" || !existsSync(f) || !extname(f)) f = join(DIST, "index.html");
    return r.fulfill({ status: 200, contentType: MIME[extname(f)] ?? "application/octet-stream", body: readFileSync(f) });
  });
  await ctx.route(url => !/^(https?:\/\/)(localhost|127\.0\.0\.1|playbook|riwjijzjqfdsfocnzria|.*posthog)/.test(url.href) && url.origin !== origin,
    r => r.fulfill({ status: 204, body: "" }));

  await ctx.addInitScript(({ webdriver, shell, uid, email, hasSignedIn, key }) => {
    Object.defineProperty(navigator, "webdriver", { get: () => webdriver });
    try { Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {}, write: async () => {} } }); } catch { /* */ }
    window.__shellMsgs = [];
    if (shell) {
      window.__pbShell = { ...shell, caps: ["haptic", "share", "freeLimit"] };
      window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__shellMsgs.push(m) } } };
    }
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    if (hasSignedIn) localStorage.setItem("playbook.hasSignedIn.v1", "1");
    if (uid) {
      localStorage.setItem("playbook.hasSignedIn.v1", "1");
      const exp = Math.floor(Date.now() / 1000) + 86400;
      localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer",
        expires_in: 86400, expires_at: exp,
        user: { id: uid, email, aud: "authenticated", created_at: "2025-01-01T00:00:00Z", last_sign_in_at: "2025-01-01T00:00:00Z", app_metadata: { provider: "email" } } }));
    }
  }, { webdriver, shell, uid, email, hasSignedIn, key: AUTH_KEY });

  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(origin + path, { waitUntil: "domcontentloaded" });
  const names = () => ph.events.map(e => e.event);
  const find = (name, pred = () => true) => ph.events.filter(e => e.event === name && pred(e.properties || {}, e));
  const waitFor = async (name, pred, ms = 9000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (find(name, pred).length) return find(name, pred).at(-1); await sleep(250); }
    throw new Error(`no "${name}" event (seen: ${[...new Set(names())].join(", ") || "none"})`);
  };
  return { ctx, page, ph, errors, names, find, waitFor, s };
}
const SUPER = ["app_version", "platform", "environment", "is_internal"];

// ─── Pure classification ─────────────────────────────────────────────────────
// (Same module the app uses; imported through a tiny esbuild-free dynamic eval is overkill,
//  so the matrix below drives the real build with different hostnames instead.)

// ─── 1. Hostname / environment rules (real build, real code path) ────────────
await test("production host, real user: sends events with super properties (web)", async () => {
  const t = await open({ uid: "00000000-0000-0000-0000-00000000b001", email: "coach.one@gmail.com" });
  const pv = await t.waitFor("$pageview", p => p.screen_name === "feed");
  for (const k of SUPER) expect(k in pv.properties, "missing super property " + k);
  expect(pv.properties.platform === "web", "platform " + pv.properties.platform);
  expect(pv.properties.environment === "production", "environment " + pv.properties.environment);
  expect(pv.properties.is_internal === false, "is_internal " + pv.properties.is_internal);
  expect(pv.properties.app_version === `web+${SHA}`, "app_version " + pv.properties.app_version);
  expect(pv.properties.$current_url === `${PROD}/feed`, "$current_url " + pv.properties.$current_url);
  expect([...t.ph.keys].every(k => k === "phc_sV4c4RE8hgk5mSfPevgBZnNRyuqBet4PJHxYPDyBn3RA"), "wrong project key: " + [...t.ph.keys]);
  const idf = await t.waitFor("$identify");
  if (process.env.PB_DEBUG) console.log(JSON.stringify(idf).slice(0, 900));
  expect(idf.properties.distinct_id === "00000000-0000-0000-0000-00000000b001" || idf.distinct_id === "00000000-0000-0000-0000-00000000b001", "identify distinct id");
  expect((idf.$set ?? idf.properties.$set)?.email === "coach.one@gmail.com", "email person property missing");
  expect(!JSON.stringify(t.ph.events).includes("status/91000"), "clip URL leaked into events");
  expect(t.errors.length === 0, "page errors: " + t.errors.join(" | "));
  await t.ctx.close();
});

await test("iOS shell (App Store build): platform=ios_app, app_version from the bridge", async () => {
  const t = await open({ shell: { version: "1.0.1", build: "12", env: "appstore" }, uid: "00000000-0000-0000-0000-00000000b002" });
  const pv = await t.waitFor("$pageview");
  expect(pv.properties.platform === "ios_app", "platform " + pv.properties.platform);
  expect(pv.properties.app_version === "1.0.1 (12)", "app_version " + pv.properties.app_version);
  expect(pv.properties.environment === "production" && pv.properties.is_internal === false, "not production: " + pv.properties.environment);
  await t.ctx.close();
});

await test("iOS shell build 11 (no env field) still reports version, treated as production", async () => {
  const t = await open({ shell: { version: "1.0.1", build: "11" }, uid: "00000000-0000-0000-0000-00000000b003" });
  const pv = await t.waitFor("$pageview");
  expect(pv.properties.app_version === "1.0.1 (11)" && pv.properties.environment === "production", JSON.stringify(pv.properties).slice(0, 200));
  await t.ctx.close();
});

for (const env of ["testflight", "simulator", "debug"]) {
  await test(`iOS shell env=${env}: is_internal=true, environment=test`, async () => {
    const t = await open({ shell: { version: "1.0.1", build: "12", env }, uid: "00000000-0000-0000-0000-00000000b004" });
    const pv = await t.waitFor("$pageview");
    expect(pv.properties.is_internal === true && pv.properties.environment === "test" && pv.properties.platform === "ios_app",
      JSON.stringify({ i: pv.properties.is_internal, e: pv.properties.environment, p: pv.properties.platform }));
    await t.ctx.close();
  });
}

// ─── Session replay (PLA-27) ─────────────────────────────────────────────────
const snaps = t => t.ph.events.filter(e => e.event === "$snapshot");
await test("replay: App Store shell build records (masked inputs), no console/network capture", async () => {
  const t = await open({ shell: { version: "1.0.1", build: "15", env: "appstore" }, uid: "00000000-0000-0000-0000-00000000c001", email: "coach.replay@gmail.com" });
  await t.waitFor("$pageview");
  const t0 = Date.now(); while (!snaps(t).length && Date.now() - t0 < 12000) await sleep(300);
  expect(snaps(t).length > 0, "no $snapshot events (paths: " + [...new Set(t.ph.paths)].join(",") + ")");
  const blob = JSON.stringify(snaps(t));
  expect(!blob.includes("coach.replay@gmail.com"), "account email appears unmasked in the recording");
  expect(!/"plugin":"rrweb\/console@1"/.test(blob), "console logs recorded");
  expect(!/"plugin":"posthog\/network@1"/.test(blob), "network requests recorded");
  expect(t.errors.length === 0, "page errors: " + t.errors.join(" | "));
  await t.ctx.close();
});
await test("replay: production web (human browser) records too", async () => {
  const t = await open({ uid: "00000000-0000-0000-0000-00000000c002" });
  await t.waitFor("$pageview");
  const t0 = Date.now(); while (!snaps(t).length && Date.now() - t0 < 12000) await sleep(300);
  expect(snaps(t).length > 0, "no $snapshot events");
  await t.ctx.close();
});
await test("replay: password / email inputs are masked in the snapshot", async () => {
  const t = await open({ shell: { version: "1.0.1", build: "15", env: "appstore" } });
  await t.waitFor("$pageview");
  await t.page.waitForTimeout(500);
  const inputs = await t.page.locator("input").count();
  if (inputs) await t.page.locator("input").first().fill("SECRET-INPUT-VALUE-123").catch(() => {});
  await t.page.waitForTimeout(3500);
  expect(!JSON.stringify(snaps(t)).includes("SECRET-INPUT-VALUE-123"), "typed input text appears in recording");
  await t.ctx.close();
});
for (const [label, o] of [
  ["Vercel preview host", { host: PREVIEW, uid: "00000000-0000-0000-0000-00000000c003" }],
  ["localhost", { host: "http://localhost:4173", uid: "00000000-0000-0000-0000-00000000c004" }],
  ["TestFlight build", { shell: { version: "1.0.1", build: "15", env: "testflight" }, uid: "00000000-0000-0000-0000-00000000c005" }],
  ["simulator build", { shell: { version: "1.0.1", build: "15", env: "simulator" }, uid: "00000000-0000-0000-0000-00000000c006" }],
  ["automated browser", { webdriver: true, uid: "00000000-0000-0000-0000-00000000c007" }],
  ["?qa=1 run", { path: "/?qa=1", uid: "00000000-0000-0000-0000-00000000c008" }],
  ["internal account (qa+x@)", { uid: "00000000-0000-0000-0000-00000000c009", email: "qa+one@gmail.com" }],
]) {
  await test(`replay: never records on ${label}`, async () => {
    const t = await open(o);
    await t.page.waitForTimeout(6000);
    expect(snaps(t).length === 0, "recorded a snapshot on " + label);
    expect(!t.ph.paths.some(x => /recorder|lazy-recorder/.test(x)), "recorder script requested");
    await t.ctx.close();
  });
}

await test("automated browser (navigator.webdriver) sends nothing", async () => {
  const t = await open({ webdriver: true, uid: "00000000-0000-0000-0000-00000000b005" });
  await sleep(6000);
  expect(t.ph.requests === 0 && t.ph.events.length === 0, `sent ${t.ph.events.length} events / ${t.ph.requests} requests`);
  await t.ctx.close();
});

for (const q of ["?qa=1", "?skip=1", "?qaLogin=a:b", "?shareTest=1"]) {
  await test(`QA/skip-login flag ${q} sends nothing (even if it looks like a real browser)`, async () => {
    const t = await open({ path: "/" + q, webdriver: false, uid: "00000000-0000-0000-0000-00000000b006" });
    await sleep(5000);
    expect(t.ph.events.length === 0, `sent ${t.ph.events.length} events`);
    await t.ctx.close();
  });
}

await test("Vercel preview host sends nothing", async () => {
  const t = await open({ host: PREVIEW, uid: "00000000-0000-0000-0000-00000000b007" });
  await sleep(5000);
  expect(t.ph.events.length === 0, `sent ${t.ph.events.length} events`);
  await t.ctx.close();
});

await test("localhost sends nothing", async () => {
  const t = await open({ host: "http://localhost:4173", uid: "00000000-0000-0000-0000-00000000b008" });
  await sleep(5000);
  expect(t.ph.events.length === 0, `sent ${t.ph.events.length} events`);
  await t.ctx.close();
});

await test("?ph_force=1 in an automated browser: events are tagged is_internal=true, environment=test", async () => {
  const t = await open({ path: "/?ph_force=1", webdriver: true, uid: "00000000-0000-0000-0000-00000000b009" });
  const pv = await t.waitFor("$pageview");
  expect(pv.properties.is_internal === true && pv.properties.environment === "test", JSON.stringify({ i: pv.properties.is_internal, e: pv.properties.environment }));
  await t.ctx.close();
});

await test("?ph_force=1 is ignored for a real user on the production host (no spoofing)", async () => {
  const t = await open({ path: "/?ph_force=1", webdriver: false, uid: "00000000-0000-0000-0000-00000000b00a", email: "coach.two@gmail.com" });
  const pv = await t.waitFor("$pageview");
  expect(pv.properties.is_internal === false && pv.properties.environment === "production", "force flag leaked into production");
  await t.ctx.close();
});

await test("known test account (qa@local.test) is flagged is_internal after identify", async () => {
  const t = await open({ uid: "00000000-0000-0000-0000-00000000b00b", email: "qa@local.test" });
  await t.waitFor("$identify");
  await t.page.locator('button[aria-label="Playbook"]').click();
  const pv = await t.waitFor("$pageview", p => p.screen_name === "playbook");
  expect(pv.properties.is_internal === true, "is_internal not set for qa@local.test");
  await t.ctx.close();
});

// ─── 2. Core events through the real UI ──────────────────────────────────────
const U = i => `https://x.com/CoachQA/status/72000000000000000${i}`;
const visible = async (page, testId) => {
  const btns = page.getByTestId(testId); const n = await btns.count();
  for (let k = 0; k < n; k++) { const b = await btns.nth(k).boundingBox(); if (b && b.y > 0 && b.y + b.height < 844) return btns.nth(k); }
  return null;
};
const scrollToCard = async (page, i) => {
  await page.evaluate(i => {
    const sc = [...document.querySelectorAll("div")].find(d => d.style.scrollSnapType === "y mandatory" && d.clientHeight > 300);
    if (sc) sc.scrollTo({ top: i * sc.clientHeight, behavior: "instant" });
  }, i);
  await page.waitForTimeout(700);
};

await test("feed: pageviews, feed_clip_viewed, clip_saved (feed + custom category), category_created, clip_liked, clip_shared", async () => {
  const uid = "00000000-0000-0000-0000-00000000c001";
  const t = await open({ uid, email: "coach.three@gmail.com", shell: { version: "1.0.1", build: "12", env: "appstore" } });
  await t.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  const fv = await t.waitFor("feed_clip_viewed", p => !!p.clip_platform);
  expect(fv.properties.platform === "ios_app", "feed_clip_viewed clobbered the platform super property: " + fv.properties.platform);
  // save with a brand-new category typed by the coach
  await scrollToCard(t.page, 0);
  await (await visible(t.page, "feed-save")).click();
  await t.page.getByTestId("picker").waitFor({ timeout: 6000 });
  await t.page.getByTestId("picker-create").first().click();
  await t.page.getByPlaceholder(/name|e\.g\./i).first().fill("Secret Wristband Calls");
  await t.page.getByTestId("picker-create-submit").click();
  await t.page.waitForTimeout(1500);
  const cc = await t.waitFor("category_created");
  expect(cc.properties.is_subcategory === false, "is_subcategory");
  const cs = await t.waitFor("clip_saved", p => p.source === "feed");
  expect(cs.properties.category === "custom", "custom category name must not be sent, got " + cs.properties.category);
  expect(!JSON.stringify(t.ph.events).includes("Wristband"), "custom category text leaked");
  // like + share (copy link)
  await scrollToCard(t.page, 1);
  await (await t.page.locator('button[aria-label="Like"]:visible').first()).click();
  await t.waitFor("clip_liked");
  await (await visible(t.page, "feed-share")).click();
  await t.page.waitForTimeout(500);
  await t.page.getByText("Copy Link", { exact: true }).last().click();
  await t.waitFor("clip_shared", p => p.method === "copy_link");
  // screens
  await t.page.locator('button[aria-label="Playbook"]').click();
  await t.waitFor("$pageview", p => p.screen_name === "playbook");
  const bad = t.ph.events.filter(e => e.event !== "$snapshot" && SUPER.some(k => !(k in (e.properties || {}))));
  expect(bad.length === 0, "events missing super properties: " + bad.map(e => e.event).join(","));
  expect(t.errors.length === 0, "page errors: " + t.errors.join(" | "));
  await t.ctx.close();
});

await test("share extension + paste a link saves send clip_saved with the right source", async () => {
  const uid = "00000000-0000-0000-0000-00000000c002";
  const t = await open({ uid, email: "coach.four@gmail.com" });
  await t.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await t.page.evaluate(url => window.dispatchEvent(new CustomEvent("pb-add-categorized",
    { detail: { items: [{ url, categoryId: "20", categoryName: "Shot Plays" }] } })), U(1));
  const se = await t.waitFor("clip_saved", p => p.source === "share_extension");
  expect(se.properties.category === "Shot Plays", "category " + se.properties.category);
  // paste a link (deep import sheet → the shared picker)
  await t.page.evaluate(() => window.dispatchEvent(new Event("pb-open-import")));
  await t.page.locator('input[type="url"], input[placeholder*="http" i], input[placeholder*="link" i]').first().fill(U(2));
  await t.page.getByText(/^(Continue|Next|Save)/).last().click().catch(() => {});
  await t.page.waitForTimeout(800);
  const row = t.page.locator('[data-testid="picker-row"][data-cat="20"]').first();
  if (await row.count()) await row.click();
  await t.waitFor("clip_saved", p => p.source === "paste_link");
  await t.ctx.close();
});

await test("5 actions → limit_reached, paywall_viewed(limit), plan_selected, blocked save, purchase + restore events", async () => {
  const uid = "00000000-0000-0000-0000-00000000c003";
  const t = await open({ uid, email: "coach.five@gmail.com", shell: { version: "1.0.1", build: "12", env: "appstore" } });
  await t.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  for (let i = 1; i <= 5; i++) {
    await t.page.evaluate(url => window.dispatchEvent(new CustomEvent("pb-add-categorized",
      { detail: { items: [{ url, categoryId: "20", categoryName: "Shot Plays" }] } })), U(10 + i));
    await t.page.waitForTimeout(700);
  }
  const lr = await t.waitFor("limit_reached");
  expect(lr.properties.used === 5 && lr.properties.limit === 5, "limit_reached props " + JSON.stringify(lr.properties));
  const pw = await t.waitFor("paywall_viewed", p => p.trigger === "limit");
  expect(!!pw, "no paywall_viewed(limit)");
  await t.page.locator('[data-testid="limit-paywall"] [data-plan="weekly"]').click();
  await t.waitFor("plan_selected", p => p.plan === "weekly" && p.trigger === "limit");
  await t.page.getByTestId("limit-paywall").getByRole("button", { name: /Upgrade|Unlock|Subscribe|Continue/i }).first().click();
  await t.waitFor("purchase_started", p => p.plan === "weekly");
  await t.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-purchase-result", { detail: { success: false, plan: "weekly" } })));
  await t.waitFor("purchase_failed", p => p.plan === "weekly");
  await t.page.getByText(/Restore/).first().click();
  await t.waitFor("restore_tapped");
  await t.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-purchase-result", { detail: { success: false, plan: "restore" } })));
  await t.waitFor("restore_completed", p => p.success === false);
  // keep browsing, then try a 6th save from the feed → blocked
  await t.page.getByTestId("lp-keep-browsing").click();
  await t.page.waitForTimeout(400);
  await scrollToCard(t.page, 2);
  await (await visible(t.page, "feed-save")).click();
  await t.waitFor("save_blocked_by_limit");
  await t.page.getByTestId("lp-keep-browsing").click().catch(() => {});
  await t.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-purchase-result", { detail: { success: true, plan: "weekly" } })));
  await t.waitFor("purchase_completed", p => p.plan === "weekly");
  expect(t.errors.length === 0, "page errors: " + t.errors.join(" | "));
  await t.ctx.close();
});

await test("profile: signed_out and account_deleted capture then reset (new anonymous id, identity dropped)", async () => {
  const uid = "00000000-0000-0000-0000-00000000c004";
  const t = await open({ uid, email: "coach.six@gmail.com" });
  await t.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await t.waitFor("$identify");
  await t.page.locator('button[aria-label="Profile"]').click();
  await t.page.getByRole("button", { name: /^Sign Out/ }).first().click();
  await t.page.getByText(/Sign out of PlaySave\?/).waitFor({ timeout: 6000 });
  await t.page.getByRole("button", { name: /^Sign Out$/ }).last().click();
  const so = await t.waitFor("signed_out");
  expect((so.properties.distinct_id ?? so.distinct_id) === uid, "signed_out should be attributed to the user");
  const pv = await t.waitFor("$pageview", p => /^(auth_|onboarding_welcome)/.test(p.screen_name));
  const afterId = pv.properties.distinct_id ?? pv.distinct_id;
  expect(afterId && afterId !== uid, "distinct_id was not reset after sign out");
  expect(pv.properties.environment === "production", "super properties lost after reset");
  await t.ctx.close();
});

await test("profile: account_deleted is captured", async () => {
  const uid = "00000000-0000-0000-0000-00000000c005";
  const t = await open({ uid, email: "coach.seven@gmail.com" });
  await t.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await t.page.locator('button[aria-label="Profile"]').click();
  await t.page.getByRole("button", { name: /^Delete Account/ }).first().click();
  await t.page.getByText(/Delete Account\?/).waitFor({ timeout: 6000 });
  await t.page.locator("button", { hasText: /^(Continue|Delete|Yes)/ }).first().click();
  await t.page.getByPlaceholder("Type DELETE").fill("DELETE");
  await t.page.getByRole("button", { name: /Permanently Delete Account/ }).click();
  const ad = await t.waitFor("account_deleted");
  expect((ad.properties.distinct_id ?? ad.distinct_id) === uid, "account_deleted attributed to the user");
  await t.ctx.close();
});

await test("email sign-in → signed_in + identify; new account → sign_up_completed", async () => {
  const uid = "00000000-0000-0000-0000-00000000c006";
  const t = await open({ hasSignedIn: true, authMode: "existing", email: "coach.eight@gmail.com", uid: null });
  await t.page.getByTestId("qs-have-account").click();
  await t.page.getByText("Sign in with email").click();
  await t.page.fill('input[type=email]', "coach.eight@gmail.com");
  await t.page.fill('input[type=password]', "hunter22");
  await t.page.getByText("Continue", { exact: true }).click();
  const si = await t.waitFor("signed_in", p => p.method === "email");
  expect(si, "no signed_in");
  await t.waitFor("$identify");
  await t.ctx.close();
  const n = await open({ hasSignedIn: true, authMode: "new", email: "new.coach@gmail.com", uid: null });
  await n.page.getByTestId("qs-have-account").click();
  await n.page.getByText("Sign in with email").click();
  await n.page.fill('input[type=email]', "new.coach@gmail.com");
  await n.page.fill('input[type=password]', "hunter22");
  await n.page.getByText("Continue", { exact: true }).click();
  await n.waitFor("sign_up_completed", p => p.method === "email");
  expect(!n.find("signed_in").length, "new account also counted as signed_in");
  await n.ctx.close();
  void uid;
});

await test("onboarding: screens, paywall_viewed(onboarding), plan_selected, onboarding_completed", async () => {
  const t = await open({});
  const pg = t.page;
  const at = (step) => pg.locator(`[data-testid="onboarding"][data-step="${step}"]`).waitFor({ timeout: 15000 });
  await at("welcome");
  await t.waitFor("$pageview", p => p.screen_name === "onboarding_welcome");
  await pg.getByTestId("qs-get-started").click();
  await at("name");
  await pg.getByTestId("qs-name").fill("Dan");
  await pg.getByTestId("qs-continue").click();
  for (const [step, pick] of [["role", "Head coach"], ["level", "High school"], ["side", "Offense"]]) {
    await at(step);
    await pg.getByRole("radio", { name: pick }).click();
    await pg.getByTestId("qs-continue").click();
    await t.waitFor("onboarding_answer", p => p.question === step && p.answer === pick);
  }
  await at("sources");
  await pg.getByRole("checkbox", { name: "X", exact: true }).click();
  await pg.getByTestId("qs-continue").click();
  await at("habit");
  await pg.getByRole("radio", { name: "Screen recordings" }).click();
  await pg.getByTestId("qs-continue").click();
  await t.waitFor("onboarding_answer", p => p.question === "habit" && p.answer === "Screen recordings");
  await at("goals");
  await pg.getByRole("checkbox", { name: "Organize my playbook" }).click();
  await pg.getByTestId("qs-continue").click();
  await at("compare");
  await pg.getByTestId("qs-continue").click();
  await at("thanks");
  await pg.getByTestId("qs-continue").click();
  await at("building");
  await pg.getByText("Your playbook is ready").waitFor({ timeout: 8000 });
  await at("results");
  await pg.getByTestId("qs-continue").click();
  await at("label");
  await pg.getByTestId("picker").waitFor({ timeout: 8000 }); await pg.locator('[data-testid="picker-row"][aria-label$="Open"]').first().click(); await pg.waitForTimeout(500); await pg.locator('[data-testid="picker-row"]:not([aria-label$="Open"])').nth(1).click();
  await at("celebrate"); // auto-advances after ~2.2 s
  await t.waitFor("onboarding_demo_labeled");
  expect(!t.find("clip_saved").length, "demo label fired clip_saved");
  await at("signin");
  await t.waitFor("$pageview", p => p.screen_name === "onboarding_signin");
  await pg.getByTestId("qs-other-options").click();
  await pg.fill('input[type=email]', "coach.qa@gmail.com");
  await pg.fill('input[type=password]', "hunter22");
  await pg.getByText("Continue", { exact: true }).click();
  await t.waitFor("signed_in", p => p.method === "email");
  expect(!t.find("onboarding_completed").length, "onboarding_completed fired before the paywall");
  await at("paywall");
  await t.waitFor("paywall_viewed", p => p.trigger === "onboarding");
  await pg.getByRole("radio", { name: /Weekly/ }).click();
  await t.waitFor("plan_selected", p => p.trigger === "onboarding" && p.plan === "weekly");
  await pg.getByTestId("qs-paywall-close").click();
  await t.waitFor("onboarding_completed", p => p.plan === "free" && p.level === "High school" && p.side === "Offense" && p.habit === "Screen recordings");
  for (const sname of ["welcome", "name", "role", "level", "side", "sources", "habit", "goals", "compare", "thanks", "building", "results", "label", "celebrate", "signin", "paywall"])
    expect(t.find("$pageview").some(e => e.properties.screen_name === "onboarding_" + sname), "no onboarding_" + sname + " pageview");
  expect(t.find("paywall_viewed").length === 1, "paywall_viewed fired " + t.find("paywall_viewed").length + "x");
  await t.ctx.close();
});

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nall analytics checks passed");
process.exit(failures ? 1 : 0);
