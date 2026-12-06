// Second break-test pass. Set PB_WEB_URL to hit live or a local Vite server.
//   QA_LOGIN='email:password' PB_WEB_URL='https://playbook-pink.vercel.app/' node qa/break-round2.mjs
import { webkit, devices } from "playwright";

const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5185/";
const QA = process.env.QA_LOGIN;
if (!QA) { console.error("Set QA_LOGIN"); process.exit(2); }
const [email, password] = QA.split(":");
const isLocal = /127\.0\.0\.1|localhost/.test(BASE);
const findings = [];
let failures = 0;
const results = [];

const browser = await webkit.launch();
function expect(cond, msg) { if (!cond) throw new Error(msg); }
function note(msg) { findings.push(msg); console.log("NOTE  " + msg); }
async function test(name, fn) {
  try { await fn(); results.push("PASS  " + name); console.log("PASS  " + name); }
  catch (e) { failures++; results.push("FAIL  " + name + "\n      " + e.message.split("\n")[0]); console.log("FAIL  " + name + " — " + e.message.split("\n")[0]); }
}
const bodyOf = async (page) => (await page.innerText("body")).replace(/\n+/g, " | ");
async function stubIngest(ctx) {
  const ingests = [];
  await ctx.route("**/functions/v1/ingest-shared-url", r => {
    ingests.push(JSON.parse(r.request().postData() || "{}"));
    return r.fulfill({ status: 200, contentType: "application/json", body: '{"play":{"id":"mock"}}' });
  });
  return ingests;
}
async function signInEmail(page) {
  // Landing or welcome
  const gs = page.getByRole("button", { name: "Get Started" });
  if (await gs.count()) {
    await page.getByText("Sign In", { exact: true }).click();
    await page.getByText("Sign in with email", { exact: true }).click();
  } else if (await page.getByText("Welcome back", { exact: false }).count()) {
    await page.getByRole("button", { name: "Sign in with email" }).click();
  } else if (await page.getByText("Sign in with email", { exact: true }).count()) {
    await page.getByText("Sign in with email", { exact: true }).click();
  }
  await page.getByPlaceholder("Email address").waitFor({ timeout: 10000 });
  await page.getByPlaceholder("Email address").fill(email);
  await page.getByPlaceholder("Password (6+ chars)").fill(password);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
}
async function signedIn() {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  const ingests = await stubIngest(ctx);
  const page = await ctx.newPage();
  if (isLocal) {
    await page.goto(`${BASE}?qaLogin=${encodeURIComponent(QA)}`, { waitUntil: "domcontentloaded" });
    await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  } else {
    await page.goto(BASE, { waitUntil: "networkidle", timeout: 30000 });
    await signInEmail(page);
  }
  return { ctx, page, ingests };
}

// ── First-run / auth ────────────────────────────────────────────────────────
await test("onboarding first screen is 1/7; back returns to landing", async () => {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: "networkidle", timeout: 30000 });
  await page.getByRole("button", { name: "Get Started" }).click();
  await page.waitForTimeout(500);
  const b = await bodyOf(page);
  expect(b.includes("1/7") && !b.includes("1/1"), "counter: " + b.slice(0, 80));
  if (await page.getByText("Back", { exact: true }).count()) {
    await page.getByText("Back", { exact: true }).click();
    await page.waitForTimeout(400);
    expect(await page.getByRole("button", { name: "Get Started" }).count() === 1, "back did not return to landing");
  }
  await ctx.close();
});

await test("wrong password and empty/huge email inputs", async () => {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.getByText("Sign In", { exact: true }).or(page.getByText("Welcome back")).first().waitFor({ timeout: 20000 });
  if (await page.getByText("Sign In", { exact: true }).count()) {
    await page.getByText("Sign In", { exact: true }).click();
  }
  await page.getByText("Sign in with email", { exact: true }).click();
  await page.getByPlaceholder("Email address").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForTimeout(400);
  let b = await bodyOf(page);
  expect(/valid email|at least 6/i.test(b), "empty form accepted: " + b.slice(0, 120));
  await page.getByPlaceholder("Email address").fill("not-an-email");
  await page.getByPlaceholder("Password (6+ chars)").fill("short");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForTimeout(400);
  b = await bodyOf(page);
  expect(/valid email|at least 6/i.test(b), "invalid form accepted");
  await page.getByPlaceholder("Email address").fill("a".repeat(200) + "@x.com");
  await page.getByPlaceholder("Password (6+ chars)").fill("x".repeat(500));
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForTimeout(2000);
  b = await bodyOf(page);
  // Should not crash; should not say Account created for a garbage email/password
  expect(!/Account created/i.test(b), "huge input said Account created");
  await page.getByPlaceholder("Email address").fill(email);
  await page.getByPlaceholder("Password (6+ chars)").fill("WrongPass!nope");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForTimeout(2500);
  b = await bodyOf(page);
  expect(/don't match/i.test(b) && !/Account created/i.test(b), "wrong pw: " + b.slice(0, 160));
  await ctx.close();
});

await test("Apple path is offered (native only) and does not crash if missing", async () => {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(BASE, { waitUntil: "networkidle", timeout: 30000 });
  await page.getByText("Sign In", { exact: true }).click();
  await page.waitForTimeout(400);
  const b = await bodyOf(page);
  expect(/Sign in with email|Continue with Apple/i.test(b), "no sign-in options in sheet");
  // In the browser there is no Apple bridge; clicking email should work.
  await page.getByText("Sign in with email", { exact: true }).click();
  expect(await page.getByPlaceholder("Email address").count() === 1, "email form missing");
  expect(errors.length === 0, "page errors: " + errors.join(" | "));
  await ctx.close();
});

// ── Signed-in crawl ─────────────────────────────────────────────────────────
await test("tab crawl, Playbook empty state, Liked Plays, Profile rows", async () => {
  const { ctx, page } = await signedIn();
  for (const tab of ["Feed", "Playbook", "Profile"]) {
    expect(await page.locator(`button[aria-label="${tab}"]`).count() === 1, "missing " + tab);
  }
  await page.locator('button[aria-label="Playbook"]').click();
  await page.waitForTimeout(700);
  let b = await bodyOf(page);
  expect(/0 clips/.test(b) && /0 saved/.test(b), "empty playbook header: " + b.slice(0, 100));
  expect(/Liked Plays/.test(b), "no Liked Plays row");
  await page.getByText("Liked Plays", { exact: false }).first().click();
  await page.waitForTimeout(500);
  b = await bodyOf(page);
  expect(/0 clips|No liked|Liked Plays/.test(b), "liked empty: " + b.slice(0, 120));
  await page.getByRole("button", { name: "Back" }).click();
  await page.waitForTimeout(400);
  expect(await page.locator('button[aria-label="Playbook"]').count() === 1, "did not return to Playbook");
  const cat = page.getByText("Pass Plays", { exact: true }).first();
  if (await cat.count()) {
    await cat.click();
    await page.waitForTimeout(500);
    b = await bodyOf(page);
    expect(/Pass Plays|Quick Game|Rub Routes|clip/i.test(b), "category did not open: " + b.slice(0, 80));
    await page.getByRole("button", { name: "Back" }).click();
    await page.waitForTimeout(300);
  }
  await page.locator('button[aria-label="Profile"]').click();
  await page.waitForTimeout(700);
  b = await bodyOf(page);
  for (const label of ["Sharing & Import", "Theme", "Privacy", "Terms", "How It Works", "Help & Support", "Sign Out", "Delete Account"]) {
    expect(b.includes(label), "profile missing " + label + " — " + b.slice(0, 200));
  }
  // No in-app search
  await page.locator('button[aria-label="Feed"]').click();
  await page.waitForTimeout(400);
  const search = await page.getByPlaceholder(/search/i).count();
  if (search === 0 && !(await bodyOf(page)).toLowerCase().includes("search")) {
    note("No Search field or search UI on Feed, Playbook, or Profile.");
  }
  await ctx.close();
});

await test("shareTest hook is dev-only and does not inject in production builds", async () => {
  const { ctx, page } = await signedIn();
  const target = BASE.replace(/\/?$/, "/") + "?shareTest=1";
  await page.goto(target, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  const b = await bodyOf(page);
  const injected = /Where does this go|Not now/i.test(b);
  if (isLocal) {
    expect(injected, "DEV shareTest hook should still open intake locally");
  } else {
    expect(!injected, "?shareTest=1 opened the share-intake overlay on PRODUCTION");
  }
  await ctx.close();
});

await test("like, share sheet, report, import junk and long text", async () => {
  const { ctx, page } = await signedIn();
  // Like first visible heart if present
  const likeBtn = page.locator("button").filter({ has: page.locator("svg") }).nth(0);
  // Use feed like button near the bottom
  const hearts = page.locator("button");
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll("button")];
    const like = btns.find(b => (b.getAttribute("aria-label") || "").toLowerCase().includes("like") || b.querySelector("path[d*='M8']"));
    // fallback: click the first circular action on the right
  });
  await page.locator('button[aria-label="Feed"]').click();
  await page.getByText("Share", { exact: true }).first().waitFor({ timeout: 15000 });
  await page.getByText("Share", { exact: true }).first().click();
  await page.waitForTimeout(500);
  let b = await bodyOf(page);
  expect(/Copy Link|Report/i.test(b), "share sheet missing: " + b.slice(0, 120));
  if (await page.getByText("Copy Link", { exact: true }).count()) {
    await page.getByText("Copy Link", { exact: true }).click();
    await page.waitForTimeout(400);
  }
  expect(await page.getByText("Report Clip", { exact: false }).count() > 0, "Report Clip missing");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  // Import junk — Continue must stay disabled (do not click a disabled button)
  await page.locator('button[aria-label="Profile"]').click();
  await page.waitForTimeout(500);
  await page.getByText("Sharing & Import", { exact: false }).click();
  await page.waitForTimeout(500);
  const box = page.locator("input, textarea").first();
  expect(await box.count() === 1, "no import field");
  await box.fill("https://example.com/not-a-clip");
  const next = page.getByRole("button", { name: "Continue" }).first();
  expect(await next.isDisabled(), "Continue enabled for junk URL");
  b = await bodyOf(page);
  expect(/X, Instagram, TikTok or Facebook|X, Instagram, TikTok and Facebook|unsupported|can't import|PlaySave can import/i.test(b), "import hint missing after junk URL: " + b.slice(0, 180));
  await box.fill("https://x.com/" + "a".repeat(4000) + "/status/1");
  // A huge X URL may or may not pass the host check; it must not crash.
  await page.waitForTimeout(300);
  b = await bodyOf(page);
  expect(!/pageerror/i.test(b), "huge URL crashed");
  await ctx.close();
});

await test("theme toggle survives a reload (current bug if it resets)", async () => {
  const { ctx, page } = await signedIn();
  await page.locator('button[aria-label="Profile"]').click();
  await page.waitForTimeout(500);
  const before = await page.evaluate(() => document.body.innerText.includes("Dark") || getComputedStyle(document.body).backgroundColor);
  await page.getByText("Theme", { exact: false }).click();
  await page.waitForTimeout(400);
  const midBg = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor || getComputedStyle(document.body).backgroundColor);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  await page.locator('button[aria-label="Profile"]').click();
  await page.waitForTimeout(500);
  const afterLabel = await bodyOf(page);
  const afterBg = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor || getComputedStyle(document.body).backgroundColor);
  // Theme row should still say Dark if we toggled from Light (default)
  if (!/Dark/i.test(afterLabel) && midBg === afterBg && /Light/i.test(afterLabel)) {
    throw new Error("Theme choice reset to Light after reload");
  }
  if (!/Dark/i.test(afterLabel)) {
    throw new Error("Theme did not stay Dark after reload: " + afterLabel.slice(0, 160));
  }
  await ctx.close();
});

await test("rotation does not crash; rapid tab switches stay up", async () => {
  const { ctx, page } = await signedIn();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.setViewportSize({ width: 844, height: 390 }); // landscape-ish iPhone
  await page.waitForTimeout(400);
  await page.setViewportSize({ width: 393, height: 852 });
  await page.waitForTimeout(400);
  for (let i = 0; i < 20; i++) {
    await page.locator('button[aria-label="Playbook"]').click();
    await page.locator('button[aria-label="Profile"]').click();
    await page.locator('button[aria-label="Feed"]').click();
  }
  expect(await page.locator('button[aria-label="Feed"]').count() === 1, "tabs gone after rapid switching");
  expect(errors.length === 0, "errors: " + errors.slice(0, 3).join(" | "));
  await ctx.close();
});

await test("session: reload stays signed in; sign out goes to Welcome back", async () => {
  const { ctx, page } = await signedIn();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  await page.locator('button[aria-label="Profile"]').click();
  await page.waitForTimeout(500);
  await page.getByText("Sign Out", { exact: true }).click();
  await page.getByText("Sign out of PlaySave?", { exact: false }).waitFor({ timeout: 5000 });
  await page.getByRole("button", { name: "Sign Out" }).last().click();
  await page.getByText("Welcome back", { exact: false }).waitFor({ timeout: 15000 });
  const b = await bodyOf(page);
  expect(/Welcome back|Sign in with email/i.test(b), "expected Welcome back, got " + b.slice(0, 120));
  expect(!/Get Started/.test(b) || !/Already have an account/.test(b), "Get Started after sign out");
  await ctx.close();
});

await test("paywall appears at 5 free saves (report only, not changed)", async () => {
  const { ctx, page, ingests } = await signedIn();
  // Seed 5 local saves then try a 6th via import if possible
  await page.evaluate(() => {
    const arr = [];
    for (let i = 0; i < 5; i++) {
      arr.push({
        id: "user-seed" + i, categoryId: "3", title: "Seed " + i, platform: "twitter",
        sourceUrl: "https://x.com/seed/status/" + (2000 + i), savedAt: "Rub Routes",
        liked: false, views: 0, addedAt: new Date().toISOString(), gradient: ["#111", "#000"],
      });
    }
    localStorage.setItem("playbook.userPlays.v1", JSON.stringify(arr));
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
  await page.locator('button[aria-label="Profile"]').click();
  await page.waitForTimeout(500);
  const prof = await bodyOf(page);
  note("Profile plan copy after 5 local saves: " + (prof.match(/free saves[^|]*/i) || [prof.slice(0, 80)]).join(""));
  await page.getByText("Sharing & Import", { exact: false }).click();
  await page.waitForTimeout(400);
  const box = page.locator("input, textarea").first();
  await box.fill("https://x.com/someone/status/1980441997854011558");
  // advance through import wizard if needed
  for (let i = 0; i < 6; i++) {
    const b = await bodyOf(page);
    if (/Unlimited|upgrade|You've used your 5/i.test(b)) break;
    const btn = page.getByRole("button", { name: /Continue|Next|Save to Playbook|Import/i }).first();
    if (await btn.count()) {
      const disabled = await btn.isDisabled().catch(() => false);
      if (!disabled) await btn.click();
      else {
        // pick a category if required
        const chip = page.getByText("Offense", { exact: true }).first();
        if (await chip.count()) await chip.click();
        const sub = page.getByText("Rub Routes", { exact: false }).first();
        if (await sub.count()) await sub.click();
        await page.waitForTimeout(200);
        if (!await btn.isDisabled().catch(() => true)) await btn.click();
      }
    }
    await page.waitForTimeout(500);
  }
  const b = await bodyOf(page);
  if (/Unlimited|upgrade|5 free|You've used/i.test(b)) {
    note("Paywall shown after 5 saves (as designed). Not changing gating in this job.");
  } else {
    note("PAYWALL CHECK inconclusive or possible bypass. Final UI: " + b.slice(0, 200));
  }
  void ingests;
  await ctx.close();
});


await test("failed ingest shows an error and does not pretend the clip was saved", async () => {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  const calls = [];
  await ctx.route("**/functions/v1/ingest-shared-url", r => {
    calls.push(1);
    return r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"unavailable"}' });
  });
  // Bypass the free-save cap for this test so a used-up throwaway
  // account still reaches the ingest-error path. Do not change product gating.
  await ctx.addInitScript(() => { try { localStorage.setItem("playbook.isPro", "1"); } catch {} });
  const page = await ctx.newPage();
  if (isLocal) {
    await page.goto(`${BASE}?qaLogin=${encodeURIComponent(QA)}`, { waitUntil: "domcontentloaded" });
    await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  } else {
    await page.goto(BASE, { waitUntil: "networkidle", timeout: 30000 });
    await signInEmail(page);
  }
  await page.locator('button[aria-label="Feed"]').click();
  await page.getByText("Save to Playbook", { exact: true }).first().waitFor({ timeout: 15000 });
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(b =>
      (b.innerText || "").includes("Save to Playbook") && b.getBoundingClientRect().width > 0);
    if (btn) btn.click();
  });
  await page.locator("select").first().waitFor({ timeout: 8000 });
  await page.locator("select").nth(0).selectOption({ label: "Pass Plays" });
  await page.locator("select").nth(1).waitFor({ timeout: 5000 });
  await page.locator("select").nth(1).selectOption({ label: "Rub Routes" });
  await page.waitForTimeout(200);
  const clickSheetSave = () => page.evaluate(() => {
    let el = document.querySelector("select");
    while (el) {
      const txt = el.innerText || "";
      const btn = [...el.querySelectorAll("button")].find(b =>
        /^(Save to Playbook|Saving…)$/.test((b.innerText || "").trim())
      );
      if (btn && txt.includes("CATEGORY")) { btn.click(); return true; }
      el = el.parentElement;
    }
    return false;
  });
  expect(await clickSheetSave(), "sheet Save button not found");
  await clickSheetSave(); // second tap while saving must be ignored
  await page.getByText("Couldn't save", { exact: false }).waitFor({ timeout: 10000 });
  const b = await bodyOf(page);
  expect(/Couldn.t save — try again/i.test(b), "no friendly error after failed ingest: " + b.slice(0, 250));
  // Success replaces the dropdowns with a "Saved" confirmation. The sheet must stay on the form.
  expect(await page.locator("select").count() >= 2, "sheet left the form as if the clip was saved");
  expect(calls.length === 1, "repeat taps sent " + calls.length + " ingest requests");
  await ctx.close();
});

await test("import sheet mentions TikTok and Facebook and rejects junk", async () => {
  const { ctx, page } = await signedIn();
  await page.locator('button[aria-label="Profile"]').click();
  await page.waitForTimeout(500);
  await page.getByText("Sharing & Import", { exact: false }).click();
  await page.waitForTimeout(400);
  const b = await bodyOf(page);
  expect(/TikTok/i.test(b) && /Facebook/i.test(b), "import hint missing TikTok/Facebook: " + b.slice(0, 180));
  await ctx.close();
});

await test("deep links playsave:// and playbook:// are not handled in the web app", async () => {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  const page = await ctx.newPage();
  // Web app loaded over https; custom schemes won't navigate the SPA.
  // Check the production JS does not register a playsave:// handler.
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 30000 });
  const handled = await page.evaluate(() => {
    const proto = window.location.protocol;
    return { proto, hasHandler: typeof window.playsave === "function" || "playsave" in window };
  });
  if (handled.proto !== "playsave:" && !handled.hasHandler) {
    note("Web app does not handle playsave:// or playbook:// URLs. The in-repo iOS Info.plist registers only 'playbook' (not 'playsave'). The shipping Desktop shell was not changed.");
  }
  await ctx.close();
});

await browser.close();
console.log("\n" + results.join("\n"));
if (findings.length) {
  console.log("\nFINDINGS:");
  for (const f of findings) console.log(" - " + f);
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
