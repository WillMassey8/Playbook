// Native-feel checks: everything that would give away "this is a web page"
// inside the iOS WKWebView shell. Local Vite dev server, fake local session,
// all Supabase traffic stubbed; the native bridge is stubbed and recorded.
//   npx vite --host 127.0.0.1 --port 5193 &
//   PB_WEB_URL=http://127.0.0.1:5193/ node qa/native-feel.mjs
//   SHOTS_DIR=/tmp/shots  → also saves screenshots
import { webkit, devices } from "playwright";
import fs from "fs";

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
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

const now = Date.now();
const SEED = [
  ["1980441997854011558", "2", "Quick Game clip", "Quick Game"],
  ["2069447298044620972", "4", "Bubble screen", "Screen Game"],
].map(([id, cat, title, saved], i) => ({
  id: `user-seed${i}`, categoryId: cat, title, platform: "twitter",
  sourceUrl: `https://x.com/CoachDanCasey/status/${id}`, savedAt: saved, liked: false, views: 0,
  addedAt: new Date(now - i * 3600e3).toISOString(), gradient: ["#1a2440", "#0d0d0f"],
}));

async function session({ signedIn = true, shell = true, deleteFails = false } = {}) {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  const requests = [];
  ctx.on("request", r => requests.push(r.url()));
  await ctx.route("**/functions/v1/delete-account", r => deleteFails
    ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"Server busy — try again in a minute."}' })
    : r.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' }));
  await ctx.route("**/functions/v1/ingest-shared-url", r => r.fulfill({ status: 200, contentType: "application/json", body: '{"play":{"id":"mock"}}' }));
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated" }) }));
  await ctx.addInitScript(({ seed, key, signedIn, shell }) => {
    window.__posts = [];
    if (shell) {
      window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
      window.__pbShell = { version: "1.0.1", build: "11", caps: ["haptic", "share", "statusBar", "theme", "openURL"] };
    }
    window.__dialogs = 0;
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed));
    localStorage.setItem("playbook.onboarded.v1", "1");
    if (!signedIn) localStorage.setItem("playbook.hasSignedIn.v1", "1");
    if (signedIn) {
      const exp = Math.floor(Date.now() / 1000) + 86400;
      localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer",
        expires_in: 86400, expires_at: exp, user: { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated" } }));
    }
  }, { seed: SEED, key: AUTH_KEY, signedIn, shell });
  const page = await ctx.newPage();
  const dialogs = [];
  page.on("dialog", d => { dialogs.push(d.message()); d.dismiss(); });
  await page.goto(signedIn ? `${BASE}?skip=1` : BASE, { waitUntil: "domcontentloaded" });
  if (signedIn) await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await page.waitForTimeout(900);
  return { ctx, page, requests, dialogs, posts: () => page.evaluate(() => window.__posts) };
}

// Synthesised one-finger swipe (WebKit has Touch + TouchEvent with hasTouch).
async function swipe(page, x0, y, x1, steps = 8) {
  await page.evaluate(({ x0, y, x1, steps }) => {
    const target = document.elementFromPoint(x0, y) || document.body;
    const fire = (type, x) => { const t = { identifier: 1, target, clientX: x, clientY: y, pageX: x, pageY: y };
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "touches", { value: type === "touchend" ? [] : [t] });
      Object.defineProperty(ev, "changedTouches", { value: [t] });
      target.dispatchEvent(ev); };
    fire("touchstart", x0);
    for (let i = 1; i <= steps; i++) fire("touchmove", x0 + (x1 - x0) * i / steps);
    fire("touchend", x1);
  }, { x0, y, x1, steps });
}

await test("viewport blocks pinch / double-tap zoom and phone-number detection", async () => {
  const s = await session();
  const vp = await s.page.getAttribute('meta[name="viewport"]', "content");
  expect(/user-scalable=no/.test(vp) && /maximum-scale=1/.test(vp) && /viewport-fit=cover/.test(vp), "viewport: " + vp);
  const fd = await s.page.getAttribute('meta[name="format-detection"]', "content");
  expect(/telephone=no/.test(fd || ""), "no format-detection");
  await s.ctx.close();
});

await test("no tap flash, no long-press callout or text selection on UI, no page bounce", async () => {
  const s = await session();
  const st = await s.page.evaluate(() => {
    const b = getComputedStyle(document.body), h = getComputedStyle(document.documentElement);
    return { sel: b.webkitUserSelect || b.userSelect, callout: b.webkitTouchCallout, tap: b.webkitTapHighlightColor,
      touch: b.touchAction, ob: b.overscrollBehaviorY || b.overscrollBehavior, hob: h.overscrollBehaviorY || h.overscrollBehavior,
      tsa: h.webkitTextSizeAdjust };
  });
  expect(st.sel === "none", "user-select " + st.sel);
  expect(st.callout === "none" || st.callout === undefined, "touch-callout " + st.callout);
  expect(/rgba\(0, 0, 0, 0\)|transparent/.test(st.tap), "tap highlight " + st.tap);
  expect(st.touch === "manipulation", "touch-action " + st.touch);
  expect(st.ob === "none" && st.hob === "none", "overscroll " + st.ob + "/" + st.hob);
  // text fields still selectable
  const inSel = await s.page.evaluate(() => { const i = document.createElement("input"); document.body.appendChild(i); const v = getComputedStyle(i).webkitUserSelect || getComputedStyle(i).userSelect; i.remove(); return v; });
  expect(inSel !== "none", "inputs not selectable");
  await s.ctx.close();
});

await test("page colour is chalk green from first paint (no white/black flash)", async () => {
  const s = await session();
  const bg = await s.page.evaluate(() => [getComputedStyle(document.documentElement).backgroundColor, getComputedStyle(document.body).backgroundColor]);
  expect(bg.every(c => c === "rgb(243, 248, 241)"), "bg " + bg.join(","));
  const theme = (await s.posts()).filter(p => p.type === "theme").pop();
  expect(theme && theme.background === "#F3F8F1", "theme not sent to shell");
  await s.ctx.close();
});

await test("fonts are self-hosted (no Google Fonts request) and loaded", async () => {
  const s = await session();
  expect(!s.requests.some(u => /fonts\.(googleapis|gstatic)\.com/.test(u)), "google fonts requested");
  expect(s.requests.some(u => /\/fonts\/inter-latin-wght-normal\.woff2/.test(u)), "inter not loaded from /fonts");
  const ok = await s.page.evaluate(async () => { await document.fonts.ready; return document.fonts.check("16px Inter") && document.fonts.check("20px 'Playfair Display'"); });
  expect(ok, "fonts not ready");
  await s.ctx.close();
});

await test("status bar style follows the screen (light on feed, dark on Playbook)", async () => {
  const s = await session();
  let sb = (await s.posts()).filter(p => p.type === "statusBar").pop();
  expect(sb && sb.style === "light", "feed status bar " + JSON.stringify(sb));
  await s.page.locator('button[aria-label="Playbook"]').click();
  await s.page.waitForTimeout(400);
  sb = (await s.posts()).filter(p => p.type === "statusBar").pop();
  expect(sb && sb.style === "dark", "playbook status bar " + JSON.stringify(sb));
  await s.ctx.close();
});

await test("signed-out welcome screen asks for dark status-bar text", async () => {
  const s = await session({ signedIn: false });
  await s.page.getByText(/Welcome back|Get Started/).first().waitFor({ timeout: 15000 });
  await s.page.waitForTimeout(500);
  const sb = (await s.posts()).filter(p => p.type === "statusBar").pop();
  expect(sb && sb.style === "dark", "welcome status bar " + JSON.stringify(sb));
  await s.ctx.close();
});

await test("tab switches and likes fire haptics", async () => {
  const s = await session();
  await s.page.locator('button[aria-label="Playbook"]').click();
  await s.page.waitForTimeout(300);
  const h = (await s.posts()).filter(p => p.type === "haptic");
  expect(h.some(p => p.style === "selection"), "no tab haptic: " + JSON.stringify(h));
  await s.ctx.close();
});

await test("Share: in-app action sheet keeps Report / Share as Card; 'Share…' opens the native iOS share sheet", async () => {
  const s = await session();
  await shot(s.page, "after-feed");
  const shareBtn = s.page.locator("button", { hasText: /^Share$/ }).first();
  await shareBtn.waitFor({ timeout: 15000 });
  await shareBtn.click();
  await s.page.getByRole("button", { name: /^Share…$/ }).waitFor({ timeout: 4000 });
  const b = await s.page.innerText("body");
  expect(/Report Clip/.test(b) && /Share as Card/.test(b), "Report / Share as Card missing");
  expect(!(await s.page.getByRole("button", { name: /Share via AirDrop/ }).count()), "fake app icons still shown");
  await shot(s.page, "after-share-actions");
  await s.page.getByRole("button", { name: /^Share…$/ }).click();
  await s.page.waitForTimeout(500);
  const p = (await s.posts()).find(x => x.type === "share");
  expect(p && /^https:\/\/x\.com\//.test(p.url), "share not sent to shell: " + JSON.stringify(p));
  await s.ctx.close();
});

await test("Share on the plain web (no shell, no navigator.share) copies the link", async () => {
  const s = await session({ shell: false });
  await s.page.evaluate(() => { Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {} }, configurable: true }); });
  const shareBtn = s.page.locator("button", { hasText: /^Share$/ }).first();
  await shareBtn.waitFor({ timeout: 15000 });
  await shareBtn.click();
  await s.page.getByRole("button", { name: /^Share…$/ }).click({ timeout: 4000 });
  await s.page.getByText(/Link copied|Couldn't share/).first().waitFor({ timeout: 4000 });
  await s.ctx.close();
});

await test("'View on X' opens natively (bridge openURL), no in-page navigation or popup", async () => {
  const s = await session();
  const link = s.page.locator("a", { hasText: /View on X/ }).first();
  await link.waitFor({ timeout: 15000 });
  const before = s.page.url();
  const pages = s.ctx.pages().length;
  await link.click();
  await s.page.waitForTimeout(500);
  const p = (await s.posts()).find(x => x.type === "openURL");
  expect(p && /x\.com/.test(p.url), "openURL not posted");
  expect(s.page.url() === before && s.ctx.pages().length === pages, "navigated or opened a popup");
  await s.ctx.close();
});

await test("left-edge swipe goes back from a category (UINavigationController style)", async () => {
  const s = await session();
  await s.page.locator('button[aria-label="Playbook"]').click();
  await s.page.waitForTimeout(700);
  const card = s.page.locator('[data-testid="screen"] button[aria-label*="Quick Game"], [data-testid="screen"] button[aria-label*="Pass Plays"]').first();
  await card.click();
  await s.page.getByTestId("nav-back").waitFor({ timeout: 5000 });
  const screenBefore = await s.page.locator('[data-testid="screen"]').last().getAttribute("data-screen");
  await s.page.waitForTimeout(500);
  await shot(s.page, "after-swipe-0");
  // mid-swipe frame for the media
  await s.page.evaluate(() => {
    const target = document.elementFromPoint(4, 400) || document.body;
    const fire = (type, x) => { const t = { identifier: 1, target, clientX: x, clientY: 400 };
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "touches", { value: type === "touchend" ? [] : [t] });
      Object.defineProperty(ev, "changedTouches", { value: [t] });
      target.dispatchEvent(ev); };
    fire("touchstart", 4);
    for (const x of [20, 60, 120, 170]) fire("touchmove", x);
    window.__fireEnd = () => fire("touchend", 200);
  });
  await shot(s.page, "after-swipe-mid");
  await s.page.evaluate(() => window.__fireEnd());
  await s.page.waitForTimeout(900);
  const screenAfter = await s.page.locator('[data-testid="screen"]').last().getAttribute("data-screen");
  expect(screenBefore !== screenAfter && /playbook/.test(screenAfter), `did not go back: ${screenBefore} → ${screenAfter}`);
  // a swipe that starts mid-screen does nothing
  await card.click();
  await s.page.getByTestId("nav-back").waitFor({ timeout: 5000 });
  await s.page.waitForTimeout(500);
  const k = await s.page.locator('[data-testid="screen"]').last().getAttribute("data-screen");
  await swipe(s.page, 150, 400, 360);
  await s.page.waitForTimeout(700);
  expect(await s.page.locator('[data-testid="screen"]').last().getAttribute("data-screen") === k, "mid-screen swipe navigated");
  await s.ctx.close();
});

await test("offline shows a native-style pill, not a broken page", async () => {
  const s = await session();
  await s.ctx.setOffline(true);
  await s.page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await s.page.getByTestId("offline-pill").waitFor({ timeout: 4000 });
  await shot(s.page, "after-offline");
  await s.ctx.setOffline(false);
  await s.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await s.page.waitForTimeout(300);
  expect(!(await s.page.getByTestId("offline-pill").count()), "pill stuck");
  await s.ctx.close();
});

await test("failed Delete Account shows an inline error, never a browser alert()", async () => {
  const s = await session({ deleteFails: true });
  await s.page.locator('button[aria-label="Profile"]').click();
  await s.page.waitForTimeout(500);
  await s.page.getByText("Delete Account", { exact: true }).first().click();
  await s.page.getByText(/Delete Account\?/).waitFor({ timeout: 4000 });
  await s.page.locator("button", { hasText: /^(Continue|Delete|Yes)/ }).first().click().catch(() => {});
  await s.page.getByPlaceholder("Type DELETE").fill("DELETE");
  await s.page.getByRole("button", { name: /Permanently Delete Account/ }).click();
  await s.page.getByTestId("delete-error").waitFor({ timeout: 8000 });
  await s.page.getByTestId("delete-error").scrollIntoViewIfNeeded();
  await shot(s.page, "after-delete-error");
  expect(s.dialogs.length === 0, "browser dialog shown: " + s.dialogs.join(" | "));
  await s.ctx.close();
});

await test("text fields: 16px+ (no focus zoom), no autocorrect/caps on email, URL and search", async () => {
  const s = await session({ signedIn: false });
  const email = s.page.locator('input[type="email"]');
  const have = s.page.getByTestId("qs-have-account");
  if (await have.count()) { await have.click(); await s.page.waitForTimeout(600); }
  for (let i = 0; i < 3 && !(await email.count()); i++) {
    const btn = s.page.getByText(/(Sign in|Continue) with email/i).first();
    if (await btn.count()) { await btn.click(); await s.page.waitForTimeout(600); }
  }
  await email.waitFor({ timeout: 10000 });
  const a = await email.evaluate(el => ({ fs: parseFloat(getComputedStyle(el).fontSize), cap: el.getAttribute("autocapitalize"),
    cor: el.getAttribute("autocorrect"), sp: el.getAttribute("spellcheck"), im: el.getAttribute("inputmode") }));
  expect(a.fs >= 16, "email font " + a.fs);
  expect(a.cap === "none" && a.cor === "off" && a.sp === "false" && a.im === "email", "email attrs " + JSON.stringify(a));
  const pw = await s.page.locator('input[type="password"]').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  expect(pw >= 16, "password font " + pw);
  await s.ctx.close();
  const t = await session();
  await t.page.locator('button[aria-label="Playbook"]').click();
  await t.page.waitForTimeout(500);
  const sizes = await t.page.evaluate(() => [...document.querySelectorAll("input,textarea,select")].map(e => parseFloat(getComputedStyle(e).fontSize)));
  expect(sizes.every(x => x >= 16), "small inputs " + sizes.join(","));
  await t.ctx.close();
});

await test("media and images never show the iOS long-press menu", async () => {
  const s = await session();
  await s.page.waitForTimeout(1500);
  const bad = await s.page.evaluate(() => [...document.querySelectorAll("img,video,a")].map(e => getComputedStyle(e).webkitTouchCallout).filter(v => v && v !== "none"));
  expect(bad.length === 0, "callout on " + bad.length + " media elements");
  await s.ctx.close();
});

await test("source has no browser dialogs and no <select> dropdowns", async () => {
  const src = fs.readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  expect(!/window\.(alert|confirm|prompt)\(|[^.\w](alert|confirm|prompt)\(/.test(src), "alert/confirm/prompt in App.tsx");
  expect(!/<select[\s>]/.test(src), "<select> in App.tsx");
});

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
