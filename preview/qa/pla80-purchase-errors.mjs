// PLA-80 QA: paywall waits for StoreKit prices, shows a retry message on failure,
// and purchase_failed carries the shell's reason / error code when present.
import { chromium, devices } from "playwright";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5280/";
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const CAPS = ["haptic", "share", "shareSetup", "haptics2", "splashHandoff", "statusBar", "theme"];
const QS = { name: "Heh", role: "Head coach", level: "High school", side: "Offense", sources: ["Instagram"], habit: "Group chat", goals: ["Save plays I find"], label: "", labelCat: null, promo: "" };
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome" });
let failures = 0;
function expect(c, m) { if (!c) throw new Error(m); }
async function test(name, fn) { try { await fn(); console.log("PASS  " + name); } catch (e) { failures++; console.log("FAIL  " + name + " :: " + e.message); } }

async function onboarding(step, { prices = null } = {}) {
  const ctx = await browser.newContext({ userAgent: devices["iPhone 15 Pro"].userAgent, viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  const user = { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated" };
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(user) }));
  const ph = [];
  await ctx.route(/posthog|i\.posthog\.com/, async r => {
    try { const b = r.request().postData() || ""; ph.push(b.slice(0, 200)); } catch {}
    await r.fulfill({ status: 200, body: "{\"status\":1}" });
  });
  await ctx.addInitScript(({ step, caps, key, user, QS, prices }) => {
    window.__posts = [];
    window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
    window.__pbShell = { version: "1.0.3", build: "27", env: "appstore", caps };
    if (prices) window.__pbPrices = prices;
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.onboarding.v2", JSON.stringify({ step, ...QS }));
    const exp = Math.floor(Date.now() / 1000) + 86400;
    localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400, expires_at: exp, user }));
  }, { step, caps: CAPS, key: AUTH_KEY, user, QS, prices });
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", e => errors.push(String(e.message)));
  await page.goto(BASE + "?onboarding=1", { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="onboarding"]').waitFor({ timeout: 25000 });
  await page.evaluate(() => window.__pbSplashRelease?.());
  await page.getByTestId("qs-paywall").waitFor({ timeout: 15000 });
  await page.waitForTimeout(500);
  return { ctx, page, errors };
}
const purchases = page => page.evaluate(() => window.__posts.filter(m => m.type === "purchase"));
const cta = page => page.getByTestId("qs-subscribe");

await test("no prices yet: Continue shows Loading App Store… and does not start a purchase", async () => {
  const s = await onboarding("paywall");
  const label = (await cta(s.page).innerText()).trim();
  expect(/Loading App Store/.test(label), "label was " + label);
  expect(await cta(s.page).isDisabled(), "button not disabled");
  await cta(s.page).click({ force: true });
  expect((await purchases(s.page)).length === 0, "purchase posted while loading");
  await s.page.screenshot({ path: "/workspace/pla80/qa-loading.png" });
  await s.ctx.close();
});

await test("prices arrive via pb-products: button becomes Continue and purchase posts", async () => {
  const s = await onboarding("paywall");
  await s.page.evaluate(() => { window.__pbPrices = { weekly: "$4.99", annual: "$49.99" }; window.dispatchEvent(new CustomEvent("pb-products", { detail: { prices: window.__pbPrices } })); });
  await s.page.waitForTimeout(400);
  const label = (await cta(s.page).innerText()).trim();
  expect(label === "Continue", "label was " + label);
  await cta(s.page).click();
  const p = await purchases(s.page);
  expect(p.length === 1 && p[0].plan === "annual", "purchase not posted: " + JSON.stringify(p));
  await s.ctx.close();
});

await test("prices never arrive: after 6 s button says Try again with a message, tap retries purchase", async () => {
  const s = await onboarding("paywall");
  await s.page.waitForTimeout(6800);
  const label = (await cta(s.page).innerText()).trim();
  expect(label === "Try again", "label was " + label);
  const note = await s.page.getByTestId("qs-purchase-note").innerText();
  expect(/Couldn't reach the App Store/.test(note), "note " + note);
  await cta(s.page).click();
  expect((await purchases(s.page)).length === 1, "retry did not post purchase");
  await s.page.screenshot({ path: "/workspace/pla80/qa-timeout.png" });
  await s.ctx.close();
});

await test("failed purchase (old shell, no reason): friendly retry message, button usable again", async () => {
  const s = await onboarding("paywall", { prices: { weekly: "$4.99", annual: "$49.99" } });
  await cta(s.page).click();
  await s.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-purchase-result", { detail: { success: false, plan: "annual" } })));
  await s.page.waitForTimeout(300);
  const note = await s.page.getByTestId("qs-purchase-note").innerText();
  expect(/couldn't complete the purchase\. Please try again/.test(note), "note " + note);
  expect(!(await cta(s.page).isDisabled()), "button still disabled");
  await s.page.screenshot({ path: "/workspace/pla80/qa-failed.png" });
  await s.ctx.close();
});

await test("cancelled purchase (new shell): no error message", async () => {
  const s = await onboarding("paywall", { prices: { weekly: "$4.99", annual: "$49.99" } });
  await cta(s.page).click();
  await s.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-purchase-result", { detail: { success: false, plan: "annual", reason: "cancelled", cancelled: true } })));
  await s.page.waitForTimeout(300);
  expect(await s.page.getByTestId("qs-purchase-note").count() === 0, "cancel showed an error");
  await s.ctx.close();
});

await test("products_not_loaded failure (new shell): connection retry message", async () => {
  const s = await onboarding("paywall", { prices: { weekly: "$4.99", annual: "$49.99" } });
  await cta(s.page).click();
  await s.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-purchase-result", { detail: { success: false, plan: "weekly", reason: "products_not_loaded", error_message: "No StoreKit product" } })));
  await s.page.waitForTimeout(300);
  const note = await s.page.getByTestId("qs-purchase-note").innerText();
  expect(/Couldn't reach the App Store/.test(note), "note " + note);
  await s.ctx.close();
});

await test("prices already present at open: Continue right away (no loading flash block)", async () => {
  const s = await onboarding("paywall", { prices: { weekly: "$4.99", annual: "$49.99" } });
  const label = (await cta(s.page).innerText()).trim();
  expect(label === "Continue", "label was " + label);
  expect(s.errors.length === 0, "page errors " + s.errors.join("; "));
  await s.page.screenshot({ path: "/workspace/pla80/qa-ready.png" });
  await s.ctx.close();
});

await browser.close();
console.log(failures ? failures + " failed" : "all passed");
process.exit(failures ? 1 : 0);
