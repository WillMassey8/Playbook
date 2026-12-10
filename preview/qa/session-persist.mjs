// PlaySave session-persistence tests.
//
// A signed-in coach must stay signed in across reload, cold load, expired
// access tokens, offline launches, and failed refreshes. Get Started is only
// for a first-time visitor. Explicit Sign Out goes to Welcome back / sign-in.
//
//   cd preview && npx vite --host 127.0.0.1 --port 5179 &
//   QA_LOGIN='email:password' node qa/session-persist.mjs
//
import { webkit, devices } from "playwright";

const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5179/";
const QA = process.env.QA_LOGIN;
if (!QA) { console.error("Set QA_LOGIN=email:password for a throwaway test user"); process.exit(2); }
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const HAS_KEY = "playbook.hasSignedIn.v1";
const BACKUP_KEY = "playbook.sessionBackup.v1";

const browser = await webkit.launch();
let failures = 0;
const results = [];

function expect(cond, msg) { if (!cond) throw new Error(msg); }
async function test(name, fn) {
  try { await fn(); results.push(`PASS  ${name}`); }
  catch (e) { failures++; results.push(`FAIL  ${name}\n      ${e.message.split("\n")[0]}`); }
}
const bodyOf = async (page) => (await page.innerText("body")).replace(/\n+/g, " | ");
const isLanding = (b) => /Get Started/.test(b) && /I already have an account/.test(b);
const isSignedIn = async (page) =>
  (await page.locator('button[aria-label="Playbook"]').count()) === 1;
const isWelcome = (b) => /Welcome back/.test(b) && /Sign in to open your playbook/.test(b);

async function watchLanding(ctx) {
  await ctx.addInitScript(() => {
    window.__seenLanding = false;
    const tick = () => {
      const t = document.body ? document.body.innerText : "";
      if (/Get Started/.test(t) && /I already have an account/.test(t)) window.__seenLanding = true;
    };
    const mo = new MutationObserver(tick);
    const start = () => {
      mo.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
      tick();
    };
    if (document.documentElement) start();
    else document.addEventListener("DOMContentLoaded", start);
  });
}

async function signedInContext() {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  await watchLanding(ctx);
  const page = await ctx.newPage();
  await page.goto(`${BASE}?qaLogin=${encodeURIComponent(QA)}`, { waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  // Drop the qaLogin query so later reloads test real session restore, not a
  // fresh password sign-in.
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  await page.evaluate(() => { window.__seenLanding = false; });
  return { ctx, page };
}

function expireAccessToken() {
  return function ({ authKey, backupKey }) {
    const raw = localStorage.getItem(authKey) || localStorage.getItem(backupKey);
    if (!raw) throw new Error("no stored session");
    const data = JSON.parse(raw);
    const sess = data.currentSession && typeof data.currentSession === "object" ? data.currentSession : data;
    const parts = String(sess.access_token || "").split(".");
    if (parts.length < 2) throw new Error("bad access token");
    const pad = parts[1] + "===".slice((parts[1].length + 3) % 4);
    const payload = JSON.parse(atob(pad.replace(/-/g, "+").replace(/_/g, "/")));
    payload.exp = Math.floor(Date.now() / 1000) - 120;
    const newP = btoa(JSON.stringify(payload)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    sess.access_token = [parts[0], newP, parts[2] || ""].join(".");
    sess.expires_at = payload.exp;
    sess.expires_in = 0;
    const next = data.currentSession ? JSON.stringify(data) : JSON.stringify(sess);
    localStorage.setItem(authKey, next);
    localStorage.setItem(backupKey, next);
    return sess.expires_at;
  };
}

await test("first-time visitor still sees Get Started", async () => {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Get Started" }).waitFor({ timeout: 20000 });
  expect(isLanding(await bodyOf(page)), "expected first-run landing");
  await ctx.close();
});

await test("sign in, reload, and a new page stay signed in with no landing flash", async () => {
  const { ctx, page } = await signedInContext();
  const seenOnFirst = await page.evaluate(() => window.__seenLanding);
  expect(!seenOnFirst, "Get Started flashed during first sign-in restore");
  expect(await isSignedIn(page), "not signed in after qa login");

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  expect(await isSignedIn(page), "not signed in after reload");
  const seenOnReload = await page.evaluate(() => window.__seenLanding);
  expect(!seenOnReload, "Get Started flashed on reload");
  expect(!isLanding(await bodyOf(page)), "landing visible after reload");

  const page2 = await ctx.newPage();
  await page2.goto(BASE, { waitUntil: "domcontentloaded" });
  await page2.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  expect(await isSignedIn(page2), "not signed in on cold new page");
  const seenCold = await page2.evaluate(() => window.__seenLanding);
  expect(!seenCold, "Get Started flashed on cold new page");
  await ctx.close();
});

await test("expired access token refreshes silently and stays signed in", async () => {
  const { ctx, page } = await signedInContext();
  const before = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || "null")?.access_token
    || JSON.parse(localStorage.getItem(k) || "null")?.currentSession?.access_token, AUTH_KEY);
  expect(!!before, "missing access token");
  await page.evaluate(expireAccessToken(), { authKey: AUTH_KEY, backupKey: BACKUP_KEY });

  // Trigger a refresh by reloading. Token endpoint should succeed.
  const refreshes = [];
  await page.route("**/auth/v1/token**", async route => {
    refreshes.push(route.request().url());
    await route.continue();
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  expect(await isSignedIn(page), "signed out after expiring the access token");
  const after = await page.evaluate((k) => {
    const raw = localStorage.getItem(k);
    const data = raw ? JSON.parse(raw) : null;
    const sess = data?.currentSession || data;
    return sess?.access_token || null;
  }, AUTH_KEY);
  expect(!!after && after !== before, "access token was not refreshed");
  expect(refreshes.length >= 1, "no refresh request was sent");
  expect(!isLanding(await bodyOf(page)), "landing shown during silent refresh");
  await ctx.close();
});

await test("offline reload stays signed in", async () => {
  const { ctx, page } = await signedInContext();
  await page.evaluate(expireAccessToken(), { authKey: AUTH_KEY, backupKey: BACKUP_KEY });
  // Block Auth / API (the real "offline refresh" case) but still load the app.
  await page.route("**/*supabase.co/**", route => route.abort());
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  expect(await isSignedIn(page), "signed out on offline reload");
  expect(!isLanding(await bodyOf(page)), "landing on offline reload");
  const seen = await page.evaluate(() => window.__seenLanding);
  expect(!seen, "Get Started flashed while offline");
  await ctx.close();
});

await test("a forced refresh failure does not sign out", async () => {
  const { ctx, page } = await signedInContext();
  await page.evaluate(expireAccessToken(), { authKey: AUTH_KEY, backupKey: BACKUP_KEY });
  await page.route("**/auth/v1/token**", route =>
    route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"unavailable"}' }));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  expect(await isSignedIn(page), "signed out after a 500 refresh");
  expect(!isLanding(await bodyOf(page)), "landing after a 500 refresh");
  const stillHas = await page.evaluate(({ k, b }) => !!(localStorage.getItem(k) || localStorage.getItem(b)), { k: AUTH_KEY, b: BACKUP_KEY });
  expect(stillHas, "cached session was cleared after a 500 refresh");
  await ctx.close();
});

await test("explicit Sign Out returns to sign-in, not Get Started", async () => {
  const { ctx, page } = await signedInContext();
  await page.locator('button[aria-label="Profile"]').click();
  await page.waitForTimeout(600);
  const signOut = page.getByText("Sign Out", { exact: true });
  await signOut.click();
  // Confirm if a confirm step exists
  const confirm = page.getByText("Sign Out", { exact: true });
  if (await page.getByText("Sign out of PlaySave", { exact: false }).count()
      || await page.getByRole("button", { name: "Sign Out" }).count() > 0) {
    const btn = page.getByRole("button", { name: "Sign Out" }).last();
    if (await btn.count()) await btn.click();
  }
  await page.waitForTimeout(1200);
  const b = await bodyOf(page);
  expect(!await isSignedIn(page), "still signed in after Sign Out");
  expect(isWelcome(b) || /Sign in with email|Continue with email|Welcome back/.test(b), `expected welcome/sign-in, got: ${b.slice(0, 120)}`);
  expect(!isLanding(b), "Get Started shown after Sign Out");
  const flag = await page.evaluate((k) => localStorage.getItem(k), HAS_KEY);
  expect(flag === "1", "has-signed-in flag was cleared on Sign Out");
  await ctx.close();
});

await test("clearing localStorage session with the signed-in flag still skips Get Started", async () => {
  const { ctx, page } = await signedInContext();
  await page.evaluate(({ authKey, backupKey, hasKey }) => {
    localStorage.removeItem(authKey);
    localStorage.removeItem(backupKey);
    localStorage.setItem(hasKey, "1");
  }, { authKey: AUTH_KEY, backupKey: BACKUP_KEY, hasKey: HAS_KEY });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  const b = await bodyOf(page);
  expect(!isLanding(b), "Get Started shown after session key was cleared");
  expect(isWelcome(b) || /Sign in with email|Continue with email|Welcome back/.test(b), `expected re-auth, got: ${b.slice(0, 160)}`);
  expect(!await isSignedIn(page), "unexpectedly still signed in with no tokens");
  await ctx.close();
});

await browser.close();
console.log(results.join("\n"));
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
