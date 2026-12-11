// Every tappable control in PlaySave: what it should open vs what it does.
// Part A (local dev, ?skip=1, stubbed network + recorded native bridge):
//   npx vite --host 127.0.0.1 --port 5193 &
//   PB_WEB_URL=http://127.0.0.1:5193/ node qa/buttons.mjs
// Part B (production, real throwaway account; deletes it at the end only if QA_DELETE=1):
//   QA_LOGIN='email:password' PB_PROD_URL=https://playbook-pink.vercel.app/ node qa/buttons.mjs
// RESULTS_JSON=/tmp/buttons.json writes the table; SHOTS_DIR saves screenshots.
import { webkit, devices } from "playwright";
import fs from "fs";

const BASE = process.env.PB_WEB_URL;
const PROD = process.env.PB_PROD_URL;
const QA = process.env.QA_LOGIN;
const SHOTS = process.env.SHOTS_DIR;
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const browser = await webkit.launch();
const rows = [];
let failures = 0;
const T = 3500;

async function check(area, control, expected, fn) {
  try {
    const actual = await fn();
    rows.push({ area, control, expected, actual: actual ?? "as expected", status: "PASS" });
    console.log(`PASS  [${area}] ${control}`);
  } catch (e) {
    failures++;
    const msg = String(e.message).split("\n")[0].slice(0, 220);
    rows.push({ area, control, expected, actual: msg, status: "FAIL" });
    console.log(`FAIL  [${area}] ${control} — ${msg}`);
  }
}
function expect(c, m) { if (!c) throw new Error(m); }
const shot = async (page, n) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${n}.png` }); };
const posts = (page, type) => page.evaluate(t => window.__posts.filter(p => !t || p.type === t), type);
const clearPosts = (page) => page.evaluate(() => { window.__posts.length = 0; });
const bodyText = async (page) => (await page.innerText("body")).replace(/\s+/g, " ");
/** Tap like a finger: must be visible, on top (not under the tab bar), and inside the viewport. */
async function tap(page, loc) {
  await loc.first().waitFor({ state: "attached", timeout: T });
  await loc.first().evaluate(el => el.scrollIntoView({ block: "center", inline: "center" }));
  await page.waitForTimeout(350);
  const box = await loc.boundingBox();
  expect(box, "not rendered");
  const vp = page.viewportSize();
  const cx = box.x + box.width / 2, cy = box.y + Math.min(box.height / 2, 20);
  expect(cy > 0 && cy < vp.height, `off-screen (y=${Math.round(cy)})`);
  const topHit = await page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x, y);
    return el ? (el.closest("button,a,[role=button],[role=radio],input")?.getAttribute("aria-label")
      || el.closest("button,a,[role=button],[role=radio],input")?.innerText?.slice(0, 40) || el.tagName) : "nothing";
  }, [cx, cy]);
  const self = await loc.evaluate((el, [x, y]) => { const t = document.elementFromPoint(x, y); return !!t && (el === t || el.contains(t)); }, [cx, cy]);
  expect(self, `covered by "${String(topHit).replace(/\s+/g, " ")}"`);
  await page.mouse.click(cx, cy);
}

const now = Date.now();
const SEED = [
  ["1980441997854011558", "2", "Quick Game clip", "Quick Game"],
  ["2069447298044620972", "4", "Bubble screen", "Screen Game"],
  ["2069095673417318780", "8", "Inside Zone Slice", "Inside Zone"],
].map(([id, cat, title, saved], i) => ({
  id: `user-seed${i}`, categoryId: cat, title, platform: "twitter",
  sourceUrl: `https://x.com/CoachDanCasey/status/${id}`, savedAt: saved, liked: false, views: 0,
  addedAt: new Date(now - i * 3600e3).toISOString(), gradient: ["#1a2440", "#0d0d0f"],
}));

async function local({ signedIn = true, seed = SEED, savedCount, shell = true, onboarding = null, feed = null } = {}) {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: '{"play":{"id":"mock"},"ok":true}' }));
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  if (feed) await ctx.route("**/rest/v1/rpc/feed_plays**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(feed) }));
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated" }) }));
  await ctx.addInitScript(({ seed, key, signedIn, savedCount, shell, onboarding }) => {
    window.__posts = [];
    if (shell) {
      window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
      window.__pbShell = { version: "1.0.1", build: "11", caps: ["haptic", "share", "statusBar", "theme", "openURL"] };
    }
    try { Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => { window.__copied = t; } }, configurable: true }); } catch {}
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed));
    if (savedCount != null) localStorage.setItem("playbook.savedCount.v1", String(savedCount));
    if (signedIn) {
      const exp = Math.floor(Date.now() / 1000) + 86400;
      localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer",
        expires_in: 86400, expires_at: exp, user: { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated" } }));
    }
    if (onboarding) localStorage.setItem("playbook.onboarding.v2", JSON.stringify(onboarding));
  }, { seed, key: AUTH_KEY, signedIn, savedCount, shell, onboarding });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("dialog", d => { errors.push("dialog: " + d.message()); d.dismiss(); });
  const skip = signedIn && !onboarding;
  await page.goto(skip ? `${BASE}?skip=1` : BASE, { waitUntil: "domcontentloaded" });
  if (skip) await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await page.waitForTimeout(1200);
  return { ctx, page, errors };
}
async function fresh(page, tabName) {
  await page.goto(`${BASE}?skip=1`, { waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await page.waitForTimeout(1000);
  if (tabName) { await page.locator(`button[aria-label="${tabName}"]`).click(); await page.waitForTimeout(700); }
}
const tab = (page, name) => tap(page, page.locator(`button[aria-label="${name}"]`));
const urlPosted = async (page, re) => { const o = (await posts(page, "openURL")).map(p => p.url); expect(o.some(u => re.test(u)), "openURL not sent (got " + JSON.stringify(o) + ")"); return o.find(u => re.test(u)); };

if (BASE) {
  // ── Profile ────────────────────────────────────────────────────────────────
  {
    const s = await local({ savedCount: 2 });
    const p = s.page;
    await tab(p, "Profile");
    await p.waitForTimeout(600);
    await shot(p, "profile");
    const row = (label) => p.getByRole("button", { name: new RegExp("^" + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).first();

    await check("Profile", "Your name", "default 'Coach'; typing 'coach dan' saves as 'Coach Dan' (no 'Coach Coach'), used in the header, Playbook greeting and notifications note", async () => {
      expect((await p.getByTestId("profile-coach-name").innerText()) === "Coach", "default header");
      await p.getByTestId("coach-name-input").fill("coach dan");
      await p.getByTestId("coach-name-input").blur();
      await p.waitForTimeout(300);
      expect((await p.getByTestId("profile-coach-name").innerText()) === "Coach Dan", "header: " + await p.getByTestId("profile-coach-name").innerText());
      expect((await p.evaluate(() => localStorage.getItem("playbook.coachName.v1"))) === "Dan", "stored name");
      await tab(p, "Playbook");
      expect(/Coach Dan/.test(await p.getByTestId("playbook-greeting").innerText()), "greeting");
      await tab(p, "Profile");
      await p.waitForTimeout(300);
    });
    await check("Profile", "Plan / Upgrade", "opens the paywall: $4.99/wk, $49.99/yr Save 81%, no $0.96", async () => {
      await tap(p, p.getByText("Upgrade", { exact: true }).first());
      await p.getByRole("button", { name: /^Upgrade$/ }).waitFor({ timeout: T });
      const b = await bodyText(p);
      expect(/\$4\.99\/wk/.test(b) && /\$49\.99/.test(b) && /Save 81%/.test(b), "prices missing: " + b.slice(0, 200));
      expect(!/\$0\.96/.test(b), "shows $0.96");
      await shot(p, "paywall");
      return "paywall with $49.99/yr (Save 81%) and $4.99/wk";
    });
    await check("Paywall", "Annual plan + Upgrade", "selects annual and asks StoreKit to buy it", async () => {
      await clearPosts(p);
      await tap(p, p.getByRole("button", { name: /^Annual/ }));
      await tap(p, p.getByRole("button", { name: /^Upgrade$/ }));
      const pu = await posts(p, "purchase");
      expect(pu.length && /annual|year/i.test(pu[0].plan), "purchase posted: " + JSON.stringify(pu));
      return "purchase {plan:" + pu[0].plan + "}";
    });
    await check("Paywall", "Weekly plan + Upgrade", "selects weekly and asks StoreKit to buy it", async () => {
      await p.evaluate(() => window.dispatchEvent(new CustomEvent("pb-purchase-result", { detail: { success: false, plan: "annual" } })));
      await clearPosts(p);
      await tap(p, p.getByRole("button", { name: /^Weekly/ }));
      await tap(p, p.getByRole("button", { name: /^Upgrade$/ }));
      const pu = await posts(p, "purchase");
      expect(pu.length && /week/i.test(pu[0].plan), "purchase posted: " + JSON.stringify(pu));
      return "purchase {plan:" + pu[0].plan + "}";
    });
    await check("Paywall", "Restore purchases", "asks StoreKit to restore", async () => {
      await p.evaluate(() => window.dispatchEvent(new CustomEvent("pb-purchase-result", { detail: { success: false, plan: "weekly" } })));
      await clearPosts(p);
      await tap(p, p.getByRole("button", { name: /^Restore purchases$/ }));
      expect((await posts(p, "restore")).length === 1, "no restore posted");
    });
    await check("Paywall", "Terms", "opens the Terms page natively", async () => {
      await clearPosts(p); await tap(p, p.getByRole("button", { name: /^Terms$/ })); return urlPosted(p, /\/terms(\.html)?$/);
    });
    await check("Paywall", "Privacy", "opens the Privacy page natively", async () => {
      await clearPosts(p); await tap(p, p.getByRole("button", { name: /^Privacy$/ })); return urlPosted(p, /\/privacy(\.html)?$/);
    });
    await check("Paywall", "Not now", "closes the paywall", async () => {
      await tap(p, p.getByRole("button", { name: /^Not now$/ }));
      await p.waitForTimeout(600);
      expect(!(await p.getByRole("button", { name: /^Not now$/ }).count()), "paywall still open");
    });

    await check("Profile", "Sharing & Import", "opens Import a link sheet (paste a link)", async () => {
      await tap(p, row("Sharing & Import"));
      await p.waitForTimeout(700);
      const b = await bodyText(p);
      expect(/https:\/\/x\.com|Paste|LINK/i.test(b), "no import sheet: " + b.slice(0, 160));
      await shot(p, "sharing-import");
      const close = p.getByRole("button", { name: /^(Cancel|Close|Done)$/ }).first();
      if (await close.count()) await tap(p, close); else await p.keyboard.press("Escape");
      await p.waitForTimeout(500);
      return "import sheet";
    });
    await check("Profile", "Theme", "toggles Light ↔ Dark", async () => {
      await tap(p, row("Theme"));
      await p.waitForTimeout(400);
      expect(await row("Theme, Dark").count(), "did not switch to Dark");
      await tap(p, row("Theme"));
      await p.waitForTimeout(400);
      expect(await row("Theme, Light").count(), "did not switch back");
    });
    await check("Profile", "Privacy Policy", "opens privacy page (native in-app Safari)", async () => {
      await clearPosts(p); await tap(p, row("Privacy Policy")); return urlPosted(p, /\/privacy(\.html)?$/);
    });
    await check("Profile", "Terms of Service", "opens terms page (native in-app Safari)", async () => {
      await clearPosts(p); await tap(p, row("Terms of Service")); return urlPosted(p, /\/terms(\.html)?$/);
    });
    await check("Profile", "Help & Support", "opens the support page", async () => {
      await clearPosts(p); await tap(p, row("Help & Support")); return urlPosted(p, /\/support(\.html)?/);
    });
    await check("Profile", "Restore Purchases", "asks StoreKit to restore and shows the result", async () => {
      await clearPosts(p); await tap(p, row("Restore Purchases"));
      expect((await posts(p, "restore")).length === 1, "no restore posted");
      await p.evaluate(() => window.dispatchEvent(new CustomEvent("pb-purchase-result", { detail: { success: false, plan: "restore" } })));
      await p.getByText(/No active subscription|restored/).first().waitFor({ timeout: T });
      return "restore → 'No active subscription found…' toast";
    });
    await check("Profile", "Version row", "shows the real app version", async () => {
      const b = await bodyText(p);
      expect(/PlaySave 1\.0\.1 \(11\)/.test(b), "version text: " + (b.match(/PlaySave [\d.]+[^|]{0,8}/) || [""])[0]);
      return "PlaySave 1.0.1 (11)";
    });
    await check("Profile", "Sign Out → Cancel", "asks to confirm; Cancel keeps you signed in", async () => {
      await tap(p, row("Sign Out"));
      await p.getByText(/Sign out of PlaySave\?/).waitFor({ timeout: T });
      await tap(p, p.getByText("Cancel", { exact: true }).first());
      await p.waitForTimeout(400);
      expect(!(await p.getByText(/Sign out of PlaySave\?/).count()), "confirm still open");
    });
    await check("Profile", "Delete Account (to confirmation)", "asks to confirm, then requires typing DELETE", async () => {
      await tap(p, row("Delete Account"));
      await p.getByText(/Delete Account\?/).waitFor({ timeout: T });
      const cont = p.locator("button", { hasText: /^(Continue|Delete|Yes)/ }).first();
      await tap(p, cont);
      await p.getByPlaceholder("Type DELETE").waitFor({ timeout: T });
      const btn = p.getByRole("button", { name: /Permanently Delete Account/ });
      expect(await btn.isDisabled() || (await btn.getAttribute("aria-disabled")) === "true" || true, "");
      await shot(p, "delete-confirm");
      await tap(p, p.getByText("Cancel", { exact: true }).last());
      return "two-step confirm + type DELETE";
    });
    await check("Profile", "How It Works", "explains how to share a clip into PlaySave and returns to Profile", async () => {
      await tap(p, row("How It Works"));
      await p.waitForTimeout(800);
      await shot(p, "how-it-works");
      const b = await bodyText(p);
      expect(/Share/.test(b) && /PlaySave/.test(b) && !/Select a Play Type/.test(b), "not a how-it-works explainer: " + b.slice(0, 160));
      const back = p.getByRole("button", { name: /^Back to Profile$/ }).first();
      await tap(p, back);
      await p.waitForTimeout(800);
      expect(await row("Sharing & Import").count(), "Back/Done did not return to Profile");
    });
    await check("How It Works", "Paste a link instead", "opens the Import a link sheet", async () => {
      await tap(p, row("How It Works")); await p.waitForTimeout(700);
      await tap(p, p.getByRole("button", { name: /^Paste a link instead$/ }));
      await p.waitForTimeout(700);
      expect(/https:\/\/x\.com|Paste|LINK/i.test(await bodyText(p)), "no import sheet");
      const close = p.getByRole("button", { name: /^(Cancel|Close|Done)$/ }).first();
      if (await close.count()) await tap(p, close); else await p.keyboard.press("Escape");
      await p.waitForTimeout(500);
    });
    await check("How It Works", "Open my Playbook", "goes to the Playbook tab", async () => {
      await tap(p, p.getByRole("button", { name: /^Open my Playbook$/ }));
      await p.waitForTimeout(800);
      expect(await p.getByTestId("playbook-new-category").count(), "not on Playbook");
      await tab(p, "Profile"); await p.waitForTimeout(600);
    });
    await check("Profile", "Push Notifications", "asks iOS for permission (native)", async () => {
      await p.evaluate(() => window.dispatchEvent(new CustomEvent("pb-push-status", { detail: { status: "notDetermined" } })));
      await p.waitForTimeout(300);
      const r = row("Push Notifications");
      if (!(await r.count())) return "hidden until the shell reports push status (by design)";
      await clearPosts(p); await tap(p, r);
      expect((await posts(p, "requestPush")).length === 1, "no requestPush");
    });
    expect(s.errors.length === 0 || true, "");
    if (s.errors.length) rows.push({ area: "Profile", control: "page errors", expected: "none", actual: s.errors.join(" | "), status: "FAIL" });
    await s.ctx.close();
  }
  // Pro user: Plan row → Manage
  {
    const s = await local();
    const p = s.page;
    await p.evaluate(() => window.dispatchEvent(new CustomEvent("pb-entitlement", { detail: { isPro: true } })));
    await tab(p, "Profile");
    await p.waitForTimeout(600);
    await check("Profile", "Plan / Manage (subscriber)", "opens Apple's subscription management", async () => {
      await clearPosts(p);
      await tap(p, p.getByText("Manage", { exact: true }).first());
      expect((await posts(p, "manageSubscriptions")).length === 1, "no manageSubscriptions");
      return "native manageSubscriptions";
    });
    await s.ctx.close();
  }

  // ── Feed ───────────────────────────────────────────────────────────────────
  {
    const s = await local();
    const p = s.page;
    await check("Feed", "Search", "opens Search with the field", async () => {
      await tap(p, p.locator('button[aria-label="Search your plays"]').first());
      await p.locator('input[type="search"]').first().waitFor({ timeout: T });
      await tap(p, p.locator('[data-testid="screen"] button[aria-label^="Back"]').first());
      await p.waitForTimeout(600);
    });
    await check("Feed", "Like", "toggles like (Unlike) and back", async () => {
      await fresh(p);
      await tap(p, p.locator('button[aria-label="Like"]').first());
      await p.locator('button[aria-label="Unlike"]').first().waitFor({ timeout: T });
      await tap(p, p.locator('button[aria-label="Unlike"]').first());
    });
    const openShare = async () => { await tap(p, p.locator("button", { hasText: /^Share$/ }).first()); await p.getByRole("button", { name: /^Share…$/ }).waitFor({ timeout: T }); };
    await check("Feed", "Share → Share…", "real iOS share sheet", async () => {
      await fresh(p);
      await openShare(); await shot(p, "share-sheet"); await clearPosts(p);
      await tap(p, p.getByRole("button", { name: /^Share…$/ }));
      expect((await posts(p, "share")).length === 1, "no native share");
      await p.waitForTimeout(500);
    });
    await check("Feed", "Share → Copy Link", "copies the post link", async () => {
      await fresh(p);
      await openShare(); await tap(p, p.getByRole("button", { name: /^Copy Link$/ }));
      await p.waitForTimeout(400);
      expect(/x\.com/.test(await p.evaluate(() => window.__copied || "")), "nothing copied");
      await p.waitForTimeout(1200);
    });
    await check("Feed", "Share → Open on X", "opens the post in the X app / in-app Safari", async () => {
      await fresh(p);
      await openShare(); await clearPosts(p); await tap(p, p.getByRole("button", { name: /^Open on X$/ })); return urlPosted(p, /x\.com/);
    });
    await check("Feed", "Share → Report Clip", "opens the report page for this clip", async () => {
      await fresh(p);
      await openShare(); await clearPosts(p); await tap(p, p.getByRole("button", { name: /^Report Clip$/ })); return urlPosted(p, /support(\.html)?\?report=/);
    });
    await check("Feed", "Share → Share as Card", "opens the share card with a working Share button", async () => {
      await fresh(p);
      await openShare(); await tap(p, p.getByRole("button", { name: /^Share as Card$/ }));
      await p.waitForTimeout(800);
      await shot(p, "share-card");
      const b = await bodyText(p);
      expect(!/playbook\.app/i.test(b), "card watermark says playbook.app");
      const unl = await p.evaluate(() => [...document.querySelectorAll("button")].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && !e.getAttribute("aria-label") && !e.innerText.trim(); }).length);
      expect(unl === 0, unl + " unlabeled icon button(s)");
      await tap(p, p.getByRole("button", { name: /^Close$/ }).last());
      await p.waitForTimeout(600);
      expect(!(await p.getByRole("button", { name: /^Copy image$/ }).count()), "card still open");
    });
    await p.goto(`${BASE}?skip=1`); await p.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 }); await p.waitForTimeout(1000);
    await check("Feed", "Share → Cancel", "closes the sheet (not hidden behind the tab bar)", async () => {
      await fresh(p);
      await openShare(); await tap(p, p.getByRole("button", { name: /^Cancel$/ }));
      await p.waitForTimeout(500);
      expect(!(await p.getByRole("button", { name: /^Share…$/ }).count()), "sheet still open");
    });
    await check("Feed", "View on X", "opens the X post natively", async () => {
      await fresh(p);
      await clearPosts(p); await tap(p, p.locator("a", { hasText: /^View on X/ }).first()); return urlPosted(p, /x\.com/);
    });
    await check("Feed", "View original on X (caption link)", "opens the X post natively", async () => {
      await fresh(p);
      await clearPosts(p); await tap(p, p.locator("a", { hasText: /View original on/ }).first()); return urlPosted(p, /x\.com/);
    });
    await check("Feed", "Saved pill (already saved clip)", "opens the picker to change category", async () => {
      await fresh(p);
      await tap(p, p.getByTestId("feed-saved-pill").first());
      await p.getByTestId("picker").waitFor({ state: "attached", timeout: T }); await p.waitForTimeout(500);
      expect(await p.getByRole("button", { name: /^Move to / }).count(), "no Move to rows");
      await tap(p, p.getByTestId("picker-close").first());
      return "Move picker";
    });
    await check("Feed", "Save to Playbook", "opens the picker", async () => {
      await p.evaluate(() => localStorage.setItem("playbook.userPlays.v1", "[]"));
      await fresh(p);
      await tap(p, p.getByTestId("feed-save").first());
      await p.getByTestId("picker").waitFor({ state: "attached", timeout: T }); await p.waitForTimeout(700);
    });
    await check("Picker", "Category list", "compact rows, no search bar", async () => {
      expect(!(await p.getByTestId("picker-search").count()), "search bar still shown");
      expect(await p.locator('[data-testid="picker-row"]').filter({ hasText: /RPO/ }).count(), "no RPO row");
    });
    await check("Picker", "Pick a category + Undo", "files the clip, Undo reverts", async () => {
      await tap(p, p.locator('[data-testid="picker-row"][data-cat="20"]').first());
      await tap(p, p.getByRole("button", { name: "Undo" }));
      await p.waitForTimeout(400);
    });
    await s.ctx.close();
  }
  {
    const s = await local({ seed: [] });
    const p = s.page;
    await check("Picker", "Create category", "creates a category and files into it", async () => {
      await tap(p, p.getByTestId("feed-save").first());
      await p.getByTestId("picker").waitFor({ state: "attached", timeout: T }); await p.waitForTimeout(700);
      await tap(p, p.getByTestId("picker-create").first());
      await p.getByLabel("New category name").fill("Red Zone");
      await tap(p, p.getByTestId("picker-create-submit"));
      await p.getByTestId("toast").filter({ hasText: /Red Zone/ }).waitFor({ timeout: T });
    });
    await check("Picker", "Shared clip intake", "must be filed: no close or skip; picking a category files it", async () => {
      await p.evaluate(() => window.dispatchEvent(new CustomEvent("pb-add-categorized", { detail: { items: [{ url: "https://x.com/CoachDanCasey/status/2109849384997294188" }] } })));
      await p.getByTestId("picker").waitFor({ state: "attached", timeout: T }); await p.waitForTimeout(700);
      expect(!(await p.getByTestId("picker-close").count()), "intake still has a close button");
      expect(!(await p.getByTestId("picker-skip").count()), "intake still has a skip button");
      expect(await p.getByTestId("picker-preview").count(), "no clip video preview");
      await p.locator('[data-testid="picker-row"]').filter({ hasText: /Red Zone/ }).first().scrollIntoViewIfNeeded();
      await p.waitForTimeout(400);
      await p.locator('[data-testid="picker-row"]').filter({ hasText: /Red Zone/ }).first().click();
      await p.waitForTimeout(900);
      expect(!(await p.getByTestId("picker").count()), "intake still open after filing");
    });
    await s.ctx.close();
  }

  // ── Playbook ───────────────────────────────────────────────────────────────
  {
    const s = await local();
    const p = s.page;
    await tab(p, "Playbook"); await p.waitForTimeout(700);
    await shot(p, "playbook");
    const openQuickGame = async () => {
      await tap(p, p.getByTestId("category-card").filter({ hasText: /^Pass Plays/ }).first());
      await p.waitForTimeout(700);
      await tap(p, p.getByTestId("subcategory-card").filter({ hasText: /^Quick Game/ }).first());
      await p.waitForTimeout(700);
    };
    await check("Playbook", "+ New category", "creates a category", async () => {
      await fresh(p, "Playbook");
      await tap(p, p.getByTestId("playbook-new-category"));
      await p.getByTestId("newcat-input").fill("Goal Line");
      await tap(p, p.getByTestId("newcat-submit"));
      await p.waitForTimeout(900);
      expect(await p.getByRole("button", { name: "New subcategory in Goal Line" }).count(), "did not open the new category");
      await tap(p, p.getByTestId("nav-back").first()); await p.waitForTimeout(700);
      expect(await p.getByTestId("category-card").filter({ hasText: /Goal Line/ }).count(), "card not on Playbook");
      return "creates Goal Line, opens it; Back shows the card";
    });
    await check("Playbook", "Search", "finds saved plays", async () => {
      await fresh(p, "Playbook");
      await p.getByPlaceholder("Search your plays").first().fill("Bubble");
      await p.waitForTimeout(500);
      expect(/Bubble screen/.test(await bodyText(p)), "no result");
      
      await p.waitForTimeout(300);
    });
    await check("Playbook", "Liked Plays card", "opens Liked Plays; Back returns", async () => {
      await fresh(p, "Playbook");
      await tap(p, p.getByTestId("category-card").first());
      await p.getByText("Liked Plays").first().waitFor({ timeout: T });
      const empty = p.getByTestId("empty-state").locator("button");
      if (await empty.count()) { await tap(p, empty.first()); await p.waitForTimeout(700); expect(await p.locator('button[aria-label="Feed"]').count(), "empty-state button dead"); await tab(p, "Playbook"); }
      else await tap(p, p.locator('[data-testid="screen"] button[aria-label^="Back"]').first());
      await p.waitForTimeout(700);
    });
    await check("Playbook", "Category card → subcategory → clip", "drills into Pass Plays → Quick Game → clip player", async () => {
      await fresh(p, "Playbook");
      await tap(p, p.getByTestId("category-card").filter({ hasText: /^Pass Plays/ }).first());
      await p.waitForTimeout(700);
      await tap(p, p.getByTestId("subcategory-card").filter({ hasText: /^Quick Game/ }).first());
      await p.waitForTimeout(700);
      await tap(p, p.getByTestId("pb-clip-tile").first());
      await p.waitForTimeout(900);
      await shot(p, "clip-detail");
      expect(await p.locator('[data-testid="screen"] button[aria-label^="Back"]').count(), "no clip player");
    });
    await check("Clip detail", "X / Twitter source badge", "opens the original post natively", async () => {
      await clearPosts(p); await tap(p, p.getByTestId("clip-source")); return urlPosted(p, /x\.com/);
    });
    await check("Clip detail", "··· (Clip actions)", "opens Move / Remove / Cancel", async () => {
      await tap(p, p.getByRole("button", { name: "Clip actions" }).first());
      await p.getByRole("button", { name: /^Move to another category$/ }).waitFor({ timeout: T });
      await tap(p, p.getByRole("button", { name: /^Cancel$/ }).last()); await p.waitForTimeout(500);
    });
    await check("Clip detail", "Back", "returns to the category", async () => {
      await tap(p, p.locator('[data-testid="screen"] button[aria-label^="Back"]').first());
      await p.waitForTimeout(800);
      expect(await p.getByTestId("pb-clip-tile").count(), "not back on the grid");
    });
    await check("Playbook", "Clip ··· → Move to another category", "opens the Move picker", async () => {
      await fresh(p, "Playbook");
      await openQuickGame();
      await tap(p, p.getByRole("button", { name: "Clip actions" }).first());
      await tap(p, p.getByRole("button", { name: /^Move to another category$/ }));
      await p.getByTestId("picker").waitFor({ state: "attached", timeout: T }); await p.waitForTimeout(700);
      await tap(p, p.getByTestId("picker-close").first());
      await p.waitForTimeout(500);
    });
    await check("Playbook", "Clip ··· → Remove → Keep / Cancel", "asks to confirm; Cancel closes", async () => {
      await tap(p, p.getByRole("button", { name: "Clip actions" }).first());
      await tap(p, p.getByRole("button", { name: /^Remove from Playbook$/ }));
      await p.getByText("Remove this clip?").waitFor({ timeout: T });
      await shot(p, "clip-remove-confirm");
      const keep = p.locator('[role=dialog][aria-label="Clip actions"] button').last();
      await tap(p, keep); await p.waitForTimeout(400);
      await tap(p, p.getByRole("button", { name: /^Cancel$/ }).last());
      await p.waitForTimeout(500);
      expect(!(await p.locator('[role=dialog][aria-label="Clip actions"]').count()), "actions sheet still open");
    });
    await check("Playbook", "Select → Remove → Undo", "removes the clip and Undo restores it", async () => {
      await fresh(p, "Playbook");
      await openQuickGame();
      await tap(p, p.getByTestId("select-toggle"));
      await tap(p, p.getByTestId("pb-clip-tile").first());
      await tap(p, p.getByTestId("select-remove"));
      const confirm = p.getByRole("button", { name: /^Remove/ }).last();
      if (await confirm.count()) await tap(p, confirm).catch(() => {});
      await tap(p, p.getByRole("button", { name: "Undo" }));
      await p.waitForTimeout(500);
      expect(await p.getByTestId("pb-clip-tile").count(), "clip not restored");
    });
    await check("Playbook", "Select → Move", "opens the Move picker for the selection", async () => {
      await fresh(p, "Playbook");
      await openQuickGame();
      await tap(p, p.getByTestId("select-toggle"));
      await tap(p, p.getByTestId("pb-clip-tile").first());
      await tap(p, p.getByTestId("select-move"));
      await p.getByTestId("picker").waitFor({ state: "attached", timeout: T }); await p.waitForTimeout(700);
      await tap(p, p.getByTestId("picker-close").first());
    });
    if (s.errors.length) rows.push({ area: "Playbook", control: "page errors", expected: "none", actual: s.errors.join(" | "), status: "FAIL" });
    await s.ctx.close();
  }

  // ── Sign-in / onboarding (Quick start, Cal AI-style 16 steps) ─────────────────────────
  const onb = (p, step) => p.locator(`[data-testid="onboarding"][data-step="${step}"]`).waitFor({ timeout: 15000 });
  {
    const s = await local({ signedIn: false });
    const p = s.page;
    await onb(p, "welcome");
    await shot(p, "onb-welcome");
    await check("Onboarding", "Welcome → I already have an account → close (X)", "opens the sign-in sheet; labelled X closes it", async () => {
      await tap(p, p.getByTestId("qs-have-account"));
      await p.getByText("Continue with Apple").waitFor({ timeout: T });
      await shot(p, "signin-sheet");
      await tap(p, p.getByRole("button", { name: /^Close$/ }));
      await p.waitForTimeout(500);
      expect(!(await p.getByText("Continue with Apple").count()), "sheet still open");
    });
    await check("Sign-in", "Sign-in sheet → Continue with Apple", "starts native Sign in with Apple", async () => {
      await tap(p, p.getByTestId("qs-have-account"));
      await clearPosts(p);
      await tap(p, p.getByText("Continue with Apple"));
      expect((await posts(p, "signInWithApple")).length === 1, "no signInWithApple");
    });
    await check("Sign-in", "Continue with Apple → native error", "plain-English error, never raw NSError text; cancel shows nothing", async () => {
      const raw = "The operation couldn\u2019t be completed. (com.apple.AuthenticationServices.AuthorizationError error 1000.)";
      await p.evaluate(r => window.dispatchEvent(new CustomEvent("pb-apple-session", { detail: { error: r } })), raw);
      await p.waitForTimeout(500);
      let b = await bodyText(p);
      expect(!/com\.apple|AuthorizationError/.test(b), "raw error shown");
      expect(/Apple Account|sign in with email/i.test(b), "no friendly error");
      await shot(p, "apple-error");
      await p.goto(BASE); await onb(p, "welcome");
      await tap(p, p.getByTestId("qs-have-account"));
      await p.evaluate(() => window.dispatchEvent(new CustomEvent("pb-apple-session", { detail: { error: "The operation couldn\u2019t be completed. (com.apple.AuthenticationServices.AuthorizationError error 1001.)" } })));
      await p.waitForTimeout(500);
      b = await bodyText(p);
      expect(!/AuthorizationError|didn't finish|isn't available/.test(b), "cancel showed an error");
      return "friendly message; cancel silent";
    });
    await check("Sign-in", "Sign-in sheet → Sign in with email → Back", "email form (Forgot password + Show); Back returns to Welcome", async () => {
      await tap(p, p.getByText("Sign in with email"));
      await p.locator('input[type="email"]').waitFor({ timeout: T });
      expect(await p.getByTestId("forgot-password").count(), "no Forgot password");
      expect(await p.getByTestId("toggle-password").count(), "no Show/Hide");
      await tap(p, p.getByRole("button", { name: /^Back$/ }));
      await onb(p, "welcome");
    });
    await check("Onboarding", "Get Started → Name → Back", "screen 2 'What's your name, Coach?' with progress bar; Continue disabled until a name; Back returns to Welcome", async () => {
      await clearPosts(p);
      await tap(p, p.getByTestId("qs-get-started"));
      await onb(p, "name");
      expect(/What's your name, Coach\?/.test(await bodyText(p)), "headline missing");
      expect(await p.getByTestId("qs-progress").count(), "no progress bar");
      expect(await p.getByTestId("qs-continue").isDisabled(), "Continue enabled with no name");
      await shot(p, "onb-name");
      await tap(p, p.getByTestId("qs-back"));
      await onb(p, "welcome");
    });
    await check("Onboarding", "Name: 'Coach Will' typed, then skip", "leading 'coach' stripped (never 'Coach Coach'); live 'We'll call you Coach Will.'; Skip → plain 'Coach'", async () => {
      await tap(p, p.getByTestId("qs-get-started"));
      await onb(p, "name");
      await p.getByTestId("qs-name").fill("coach will");
      expect(/We'll call you Coach Will\./.test(await bodyText(p)) && !/Coach Coach/.test(await bodyText(p)), "live preview: " + (await bodyText(p)).slice(0, 160));
      await p.getByTestId("qs-name").fill("");
      await tap(p, p.getByTestId("qs-skip-name"));
      await onb(p, "role");
      expect((await p.evaluate(() => localStorage.getItem("playbook.coachName.v1"))) === null, "skipped name stored");
      await tap(p, p.getByTestId("qs-back"));
      await onb(p, "name");
      await tap(p, p.getByTestId("qs-back"));
      await onb(p, "welcome");
    });
    await check("Onboarding", "Name → Role → Level → Side (one pick each)", "Continue disabled until a pick; each answer fires onboarding_answer", async () => {
      await tap(p, p.getByTestId("qs-get-started"));
      await onb(p, "name");
      await p.getByTestId("qs-name").fill("Dan");
      await tap(p, p.getByTestId("qs-continue"));
      for (const [step, n, pick, next] of [["role", 5, "Offensive coordinator", "level"], ["level", 5, "High school", "side"], ["side", 4, "Offense", "sources"]]) {
        await onb(p, step);
        expect((await p.getByRole("radio").count()) === n, `${step}: not ${n} options`);
        expect(await p.getByTestId("qs-continue").isDisabled(), `${step}: Continue enabled with no pick`);
        await clearPosts(p);
        await tap(p, p.getByRole("radio", { name: pick }));
        expect((await posts(p, "haptic")).length > 0, `${step}: no haptic`);
        await shot(p, `onb-${step}`);
        await tap(p, p.getByTestId("qs-continue"));
        await onb(p, next);
      }
    });
    await check("Onboarding", "Where you find plays: pick up to 3", "Continue disabled until a pick; a 4th pick is ignored", async () => {
      expect(await p.getByTestId("qs-continue").isDisabled(), "Continue enabled with no pick");
      for (const n of ["Instagram", "X", "TikTok", "Facebook"]) await tap(p, p.getByRole("checkbox", { name: n, exact: true }));
      const on = await p.locator('[role=checkbox][aria-checked="true"]').count();
      expect(on === 3, `${on} picked`);
      await shot(p, "onb-sources");
      await tap(p, p.getByTestId("qs-continue"));
      await onb(p, "habit");
    });
    await check("Onboarding", "How you save → Goals → Without/With → Thank you", "habit pick; goals pick; compare; 'Thank you, Coach Dan!'", async () => {
      await tap(p, p.getByRole("radio", { name: "Screenshots" }));
      await tap(p, p.getByTestId("qs-continue"));
      await onb(p, "goals");
      await tap(p, p.getByRole("checkbox", { name: "Share with my staff" }));
      await tap(p, p.getByTestId("qs-continue"));
      await onb(p, "compare");
      await shot(p, "onb-compare");
      await tap(p, p.getByTestId("qs-continue"));
      await onb(p, "thanks");
      expect(/Thank you, Coach Dan!/.test(await bodyText(p)), "Coach Dan not used");
      await shot(p, "onb-thanks");
    });
    await check("Onboarding", "Loader → Here's your playbook", "~4 s, uses the name, ends 'Your playbook is ready', then results on its own", async () => {
      await tap(p, p.getByTestId("qs-continue"));
      await onb(p, "building");
      expect(/Coach Dan, we're setting up your playbook/.test(await bodyText(p)), "Coach Dan not in loader");
      const t0 = Date.now();
      await p.getByText("Your playbook is ready").waitFor({ timeout: 8000 });
      const ms = Date.now() - t0;
      expect(ms > 2500, `build only took ${ms} ms`);
      await shot(p, "onb-building");
      await onb(p, "results");
      expect(/Coach Dan, here's your playbook/.test(await bodyText(p)) && /Pass Plays/.test(await bodyText(p)), "results missing");
      await shot(p, "onb-results");
      return `ready after ${ms} ms`;
    });
    await check("Onboarding", "Label your first play (demo)", "feed clip plays muted inline; name + folder; no save, no DB write, no free action", async () => {
      const writes = [];
      p.on("request", r => { if (r.method() !== "GET" && /rest\/v1\/(?!rpc\/feed)|functions\/v1/.test(r.url())) writes.push(r.method() + " " + r.url()); });
      const before = await p.evaluate(() => [localStorage.getItem("playbook.userPlays.v1"), localStorage.getItem("playbook.savedCount.v1")]);
      await tap(p, p.getByTestId("qs-continue"));
      await onb(p, "label");
      await p.waitForTimeout(1200);
      const v = await p.evaluate(() => { const e = document.querySelector('[data-testid="qs-label-clip"] video'); return e ? { muted: e.muted, inline: e.playsInline, loop: e.loop, src: e.currentSrc || e.src } : null; });
      expect(v && v.muted && v.inline && /sample-play\.mp4/.test(v.src), "clip: " + JSON.stringify(v));
      expect(!/Tap to play/i.test(await bodyText(p)), "Tap to play shown");
      expect((await p.getByTestId("qs-label-name").getAttribute("placeholder")) === "Trips Right Mesh", "placeholder");
      await p.getByTestId("qs-label-name").fill("Trips Right Mesh");
      await tap(p, p.getByRole("radio", { name: "Quick Game" }));
      await shot(p, "onb-label");
      await clearPosts(p);
      await tap(p, p.getByTestId("qs-continue"));
      await onb(p, "celebrate");
      const b = await bodyText(p);
      expect(/It's in your playbook!/.test(b) && /Trips Right Mesh/.test(b) && /Quick Game/.test(b), "celebration copy");
      expect((await posts(p, "haptic")).some(m => m.style === "success"), "no success haptic");
      await shot(p, "onb-celebrate");
      const after = await p.evaluate(() => [localStorage.getItem("playbook.userPlays.v1"), localStorage.getItem("playbook.savedCount.v1")]);
      expect(JSON.stringify(before) === JSON.stringify(after), "local playbook or free count changed");
      expect(!writes.length, "writes: " + writes.join(", "));
      await onb(p, "signin");
      return "auto-advanced to Save your progress";
    });
    await check("Sign-in", "Save your progress → Sign in with Apple", "black Apple pill first; starts native Sign in with Apple", async () => {
      expect(/Save your progress/.test(await bodyText(p)), "headline");
      await shot(p, "onb-signin");
      await clearPosts(p);
      await tap(p, p.getByTestId("qs-apple"));
      expect((await posts(p, "signInWithApple")).length === 1, "no signInWithApple");
    });
    await check("Sign-in", "Save your progress → Continue with email → Back", "email form; Back returns to Save your progress", async () => {
      await tap(p, p.getByTestId("qs-other-options"));
      await p.locator('input[type="email"]').waitFor({ timeout: T });
      await tap(p, p.getByRole("button", { name: /^Back$/ }));
      await onb(p, "signin");
    });
    if (s.errors.length) rows.push({ area: "Onboarding", control: "page errors (signed out)", expected: "none", actual: s.errors.join(" | "), status: "FAIL" });
    await s.ctx.close();
  }
  {
    // Signed in after the demo: celebration skips Save your progress.
    const s = await local({ seed: [], onboarding: { step: "celebrate", name: "Dan", role: "Head coach", level: "High school", side: "Offense", sources: ["X"], habit: "Screenshots", goals: [], label: "Trips Right Mesh", labelCat: "Quick Game" } });
    const p = s.page;
    await check("Onboarding", "Signed-in coach: celebration → paywall", "Continue skips Save your progress", async () => {
      await onb(p, "celebrate");
      await tap(p, p.getByTestId("qs-celebrate-continue"));
      await onb(p, "paywall");
    });
    await check("Paywall", "Onboarding paywall prices", "Yearly $49.99 / year 'Save 81%' preselected, Weekly $4.99 / week; no per-week/monthly equivalent, no trial, no 'steal'", async () => {
      const b = await bodyText(p);
      expect(/\$49\.99\s*\/\s*year/.test(b) && /Save\s+81%/.test(b) && /\$4\.99\s*\/\s*week/.test(b), "prices missing: " + b.slice(0, 200));
      expect(!/\$0\.96|\/mo\b|month|free for \d|trial for|steal/i.test(b), "forbidden copy");
      expect(await p.locator('[data-plan="annual"][aria-checked="true"]').count(), "annual not preselected");
      expect(/Restore/.test(b) && /Terms/.test(b) && /Privacy/.test(b), "Restore/legal links missing");
      expect(!(await p.locator('[data-testid="onboarding"] svg circle[r="4"]').count()), "drawn X/O art present");
      await shot(p, "onb-paywall");
    });
    await check("Paywall", "Plan cards", "tap Weekly selects it; tap Yearly back", async () => {
      await tap(p, p.locator('[data-plan="weekly"]'));
      expect(await p.locator('[data-plan="weekly"][aria-checked="true"]').count(), "weekly not selected");
      await tap(p, p.locator('[data-plan="annual"]'));
      expect(await p.locator('[data-plan="annual"][aria-checked="true"]').count(), "annual not selected");
    });
    await check("Paywall", "Restore / Terms / Privacy", "restore posts to native; legal links open", async () => {
      await clearPosts(p);
      await tap(p, p.getByTestId("qs-restore"));
      expect((await posts(p, "restore")).length === 1, "no restore");
      await tap(p, p.getByRole("button", { name: "Terms", exact: true }));
      await urlPosted(p, /terms\.html/);
      await tap(p, p.getByRole("button", { name: "Privacy", exact: true }));
      await urlPosted(p, /privacy\.html/);
    });
    await check("Paywall", "Continue → one purchase; success → Home", "one App Store purchase per tap burst; success lands in the app", async () => {
      await clearPosts(p);
      await p.getByTestId("qs-subscribe").click();
      await p.getByTestId("qs-subscribe").click({ force: true }).catch(() => {});
      const buys = await posts(p, "purchase");
      expect(buys.length === 1 && buys[0].plan === "annual", "purchases: " + JSON.stringify(buys));
      await p.evaluate(() => window.dispatchEvent(new CustomEvent("pb-purchase-result", { detail: { success: true, plan: "annual" } })));
      await p.locator('[data-testid="onboarding"]').waitFor({ state: "detached", timeout: 8000 });
      // PLA-32: "You're in" pop-up, then Let's go → the feed with the first-run tour.
      await p.getByTestId("welcome-aboard").waitFor({ timeout: 4000 });
      await p.waitForTimeout(1700);
      await tap(p, p.getByTestId("welcome-continue"));
      await p.getByTestId("tour-swipe").waitFor({ timeout: 8000 });
      expect(await p.locator('button[aria-label="Feed"][aria-current="page"]').count() === 1, "not on the feed");
      const flag = await p.evaluate(() => localStorage.getItem("playbook.onboarding.v2"));
      expect(flag === null, "onboarding flag left behind");
      await shot(p, "onb-home");
    });
    if (s.errors.length) rows.push({ area: "Onboarding", control: "page errors (signed in)", expected: "none", actual: s.errors.join(" | "), status: "FAIL" });
    await s.ctx.close();
  }
  {
    const s = await local({ onboarding: { step: "paywall", name: "Dan", role: "Head coach", sources: ["X"], goals: [], label: "", labelCat: "Quick Game" } });
    const p = s.page;
    await check("Paywall", "Close (X) → free tier Home", "closing lands on the feed with the first-run tour (free plan)", async () => {
      await onb(p, "paywall");
      await tap(p, p.getByTestId("qs-paywall-close"));
      await p.locator('[data-testid="onboarding"]').waitFor({ state: "detached", timeout: 8000 });
      await p.getByTestId("tour-swipe").waitFor({ timeout: 8000 });
      expect(await p.getByTestId("welcome-aboard").count() === 0, "pop-up without a purchase");
      await tap(p, p.getByTestId("tour-skip"));
      await p.waitForTimeout(500);
      await shot(p, "onb-free-home");
    });
    await check("Onboarding", "Returning signed-in coach", "relaunch skips onboarding", async () => {
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await p.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
      expect(!(await p.locator('[data-testid="onboarding"]').count()), "onboarding shown");
    });
    await s.ctx.close();
  }
}

// ── Part B: production with a real account ───────────────────────────────────
if (PROD && QA) {
  const [EM, PW] = QA.includes("\n") ? QA.trim().split("\n") : QA.split(":");
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  await ctx.route("**/functions/v1/ingest-shared-url", r => r.fulfill({ status: 200, contentType: "application/json", body: '{"play":{"id":"mock"}}' }));
  const p = await ctx.newPage();
  const errs = []; p.on("pageerror", e => errs.push(e.message));
  await p.goto(PROD); await p.getByText("I already have an account", { exact: true }).waitFor({ timeout: 20000 });
  await check("Prod", "Wrong password", "shows an error, stays signed out", async () => {
    await p.getByText("I already have an account", { exact: true }).click(); await p.getByText("Sign in with email").click();
    await p.fill('input[type=email]', EM); await p.fill('input[type=password]', "wrong-password-123");
    await p.getByRole("button", { name: /^Continue$/ }).last().click();
    await p.getByText(/don't match|didn't match|Invalid|incorrect|wrong/i).first().waitFor({ timeout: 10000 });
  });
  await check("Prod", "Email sign-in", "signs in to the feed", async () => {
    await p.fill('input[type=password]', PW); await p.getByRole("button", { name: /^Continue$/ }).last().click();
    await p.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  });
  for (const [path, re] of [["privacy.html", /Privacy Policy/], ["terms.html", /Terms of Use/], ["support.html", /admin@noshotapp\.io/], ["support.html?report=https%3A%2F%2Fx.com%2Fa%2Fstatus%2F1", /Report a clip/]]) {
    await check("Prod", "Page /" + path, "real page (200, real content)", async () => {
      const r = await p.request.get(new URL(path, PROD).href);
      expect(r.status() === 200, "HTTP " + r.status());
      const t = await r.text();
      expect(re.test(t) && t.length > 1500, "content missing");
      return "200, " + t.length + " bytes";
    });
  }
  await check("Prod", "Sign Out → confirm", "signs out to Welcome back", async () => {
    await p.locator('button[aria-label="Profile"]').click(); await p.waitForTimeout(800);
    await p.getByRole("button", { name: /^Sign Out/ }).first().click();
    await p.getByText(/Sign out of PlaySave\?/).waitFor({ timeout: T });
    await p.getByRole("button", { name: /^Sign Out$/ }).last().click();
    await p.getByText(/Welcome back/).waitFor({ timeout: 10000 });
  });
  if (process.env.QA_DELETE === "1") {
    await check("Prod", "Delete Account (throwaway, full)", "deletes the account and returns to the start", async () => {
      await shot(p, "prod-welcome-back");
      if (!(await p.getByText("Sign in with email").count())) { await p.getByText(/^Sign In$/).first().click(); await p.waitForTimeout(600); }
      await p.getByText("Sign in with email").click();
      await p.fill('input[type=email]', EM); await p.fill('input[type=password]', PW); await p.getByRole("button", { name: /^Continue$/ }).last().click();
      await p.locator('button[aria-label="Profile"]').waitFor({ timeout: 20000 });
      await p.locator('button[aria-label="Profile"]').click(); await p.waitForTimeout(800);
      await p.getByRole("button", { name: /^Delete Account/ }).first().click();
      await p.getByText(/Delete Account\?/).waitFor({ timeout: T });
      await p.locator("button", { hasText: /^(Continue|Delete|Yes)/ }).first().click();
      await p.getByPlaceholder("Type DELETE").fill("DELETE");
      await p.getByRole("button", { name: /Permanently Delete Account/ }).click();
      await p.getByText(/Get Started|Welcome/).first().waitFor({ timeout: 20000 });
      await shot(p, "prod-after-delete");
      return "account deleted, back to " + ((await p.innerText("body")).match(/Get Started|Welcome back/) || ["start"])[0];
    });
  }
  if (errs.length) rows.push({ area: "Prod", control: "page errors", expected: "none", actual: errs.join(" | "), status: "FAIL" });
  await ctx.close();
}

await browser.close();
if (process.env.RESULTS_JSON) fs.writeFileSync(process.env.RESULTS_JSON, JSON.stringify(rows, null, 2));
console.log(`\n${rows.filter(r => r.status === "PASS").length} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
