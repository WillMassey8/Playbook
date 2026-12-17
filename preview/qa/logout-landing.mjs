// Signed-out users ALWAYS land on the round 4 onboarding welcome (never "Welcome back, Coach"),
// and the web side of the native splash hand-off (build 19+, cap "splashHandoff").
//   npx vite --host 127.0.0.1 --port 5193 &
//   PB_WEB_URL=http://127.0.0.1:5193/ node qa/logout-landing.mjs   (SHOTS_DIR=/tmp/shots optional)
import { webkit, devices } from "playwright";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5193/";
const SHOTS = process.env.SHOTS_DIR;
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const browser = await webkit.launch();
let failures = 0;
const expect = (c, m) => { if (!c) throw new Error(m); };
async function test(name, fn) {
  try { await fn(); console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); }
}
const user = { id: "00000000-0000-0000-0000-0000000000cc", email: "qa@local.test", aud: "authenticated", user_metadata: { coach_name: "Dan" } };
const sess = () => JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400,
  expires_at: Math.floor(Date.now() / 1000) + 86400, user });

async function open({ signedIn, hasSignedIn = true, caps = ["haptic", "share", "shareSetup"], shell = true, version = "1.0.2" } = {}) {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await ctx.route("**/auth/v1/logout**", r => r.fulfill({ status: 204, body: "" }));
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...JSON.parse(sess()), user }) }));
  await ctx.route(/posthog/, r => r.fulfill({ status: 200, body: "{}" }));
  await ctx.addInitScript(({ key, signedIn, hasSignedIn, caps, shell, version, s }) => {
    window.__posts = [];
    if (shell) {
      window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
      window.__pbShell = { version, build: "19", caps };
    }
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    if (hasSignedIn) localStorage.setItem("playbook.hasSignedIn.v1", "1");
    if (signedIn) localStorage.setItem(key, s);
  }, { key: AUTH_KEY, signedIn, hasSignedIn, caps, shell, version, s: sess() });
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", e => errors.push(String(e.message)));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  return { ctx, page, errors, posts: () => page.evaluate(() => window.__posts) };
}
const welcome = (p) => p.locator('[data-testid="onboarding"][data-step="welcome"]');
const body = (p) => p.evaluate(() => document.body.innerText);
const signOutViaProfile = async (p, del = false) => {
  await p.locator('button[aria-label="Profile"]').click(); await p.waitForTimeout(600);
  if (!del) {
    await p.getByText("Sign Out", { exact: true }).click();
    await p.getByText(/Sign out of PlaySave\?/).waitFor({ timeout: 6000 });
    await p.getByRole("button", { name: "Sign Out" }).last().click();
  } else {
    await p.getByRole("button", { name: /^Delete Account/ }).first().click();
    await p.getByText(/Delete Account\?/).waitFor({ timeout: 6000 });
    await p.locator("button", { hasText: /^(Continue|Delete|Yes)/ }).first().click();
    await p.getByPlaceholder("Type DELETE").fill("DELETE");
    await p.getByRole("button", { name: /Permanently Delete Account/ }).click();
  }
};

await test("log out → onboarding welcome (not Welcome back); relaunch → welcome too", async () => {
  const s = await open({ signedIn: true });
  await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await signOutViaProfile(s.page);
  await welcome(s.page).waitFor({ timeout: 15000 });
  await s.page.getByTestId("qs-get-started").waitFor();
  const b = await body(s.page);
  expect(!/Welcome back/i.test(b), "Welcome back shown");
  expect(/Already have an account/.test(b), "no sign-in link");
  if (SHOTS) await s.page.screenshot({ path: `${SHOTS}/logout-welcome.png` });
  expect((await s.posts()).some(p => p.type === "coachName" && p.name === ""), "native coach name not cleared");
  await s.page.evaluate(() => localStorage.getItem("playbook.hasSignedIn.v1") || "none").then(v => expect(v === "1", "hasSignedIn flag unexpectedly cleared (not required)"));
  await s.page.reload({ waitUntil: "domcontentloaded" });
  await welcome(s.page).waitFor({ timeout: 15000 });
  expect(!/Welcome back/i.test(await body(s.page)), "Welcome back after relaunch");
  expect(s.errors.length === 0, "page errors: " + s.errors.join(" | "));
  await s.ctx.close();
});

await test("delete account → onboarding welcome; relaunch → welcome", async () => {
  const s = await open({ signedIn: true });
  await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await signOutViaProfile(s.page, true);
  await welcome(s.page).waitFor({ timeout: 15000 });
  expect(!/Welcome back/i.test(await body(s.page)), "Welcome back shown");
  if (SHOTS) await s.page.screenshot({ path: `${SHOTS}/delete-welcome.png` });
  await s.page.reload({ waitUntil: "domcontentloaded" });
  await welcome(s.page).waitFor({ timeout: 15000 });
  expect(s.errors.length === 0, "page errors: " + s.errors.join(" | "));
  await s.ctx.close();
});

await test("cleared / expired session on a device that signed in before → welcome (native keychain wiped)", async () => {
  const s = await open({ signedIn: false, hasSignedIn: true });
  await welcome(s.page).waitFor({ timeout: 15000 });
  expect(!/Welcome back|Sign in with email\b/i.test(await body(s.page)) || !/Welcome back/i.test(await body(s.page)), "Welcome back");
  await s.ctx.close();
});

await test("signed-in launch goes straight to the app (no welcome flash)", async () => {
  const s = await open({ signedIn: true });
  await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  expect(await welcome(s.page).count() === 0, "welcome visible for signed-in user");
  await s.ctx.close();
});

await test("welcome → Already have an account? Sign In → email sign-in works → app", async () => {
  const s = await open({ signedIn: false, hasSignedIn: true });
  await s.page.getByTestId("qs-have-account").click();
  await s.page.getByText("Continue with email").or(s.page.getByText("Sign in with email")).first().click();
  await s.page.getByTestId("auth-email-input").waitFor({ timeout: 10000 });
  await s.page.getByTestId("auth-email-input").fill("qa@local.test");
  await s.page.getByTestId('auth-password-input').fill("hunter22");
  await s.page.getByRole("button", { name: "Continue" }).click();
  await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  expect(await welcome(s.page).count() === 0, "still on welcome");
  await s.ctx.close();
});

await test("splash hand-off shell (build 19): welcome held hidden, webReady posted once, release fades it in", async () => {
  const s = await open({ signedIn: false, caps: ["haptic", "share", "shareSetup", "splashHandoff"] });
  await welcome(s.page).waitFor({ timeout: 15000 });
  await s.page.waitForFunction(() => window.__posts.some(p => p.type === "webReady"), null, { timeout: 8000 });
  const held = await s.page.evaluate(() => {
    const el = document.querySelector('[data-testid="onboarding"][data-step="welcome"] > :not(style)');
    return { attr: document.documentElement.getAttribute("data-pb-splash"), op: getComputedStyle(el).opacity };
  });
  expect(held.attr === "hold" && held.op === "0", "welcome not held before hand-off: " + JSON.stringify(held));
  if (SHOTS) await s.page.screenshot({ path: `${SHOTS}/handoff-held.png` });
  await s.page.evaluate(() => window.__pbSplashRelease());
  await s.page.waitForTimeout(400);
  const shown = await s.page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="onboarding"][data-step="welcome"] > :not(style)')).opacity);
  expect(shown === "1", "welcome not visible after release: " + shown);
  const posts = (await s.posts()).filter(p => p.type === "webReady");
  expect(posts.length === 1, "webReady posted " + posts.length + "x");
  await s.ctx.close();
});

await test("old shells (no splashHandoff cap) and the browser: nothing held, nothing posted", async () => {
  for (const o of [{ caps: ["haptic", "share"] }, { shell: false }]) {
    const s = await open({ signedIn: false, ...o });
    await welcome(s.page).waitFor({ timeout: 15000 });
    await s.page.waitForFunction(() => { const e = document.querySelector('[data-testid="onboarding"][data-step="welcome"] > :not(style)'); return e && getComputedStyle(e).opacity === "1"; }, null, { timeout: 8000 }).catch(() => {});
    const st = await s.page.evaluate(() => ({ attr: document.documentElement.getAttribute("data-pb-splash"),
      op: getComputedStyle(document.querySelector('[data-testid="onboarding"][data-step="welcome"] > :not(style)')).opacity,
      posted: (window.__posts || []).map(p => p.type) }));
    expect(st.attr === null && st.op === "1", "held on old shell: " + JSON.stringify(st));
    expect(!st.posted.includes("webReady"), "webReady posted to old shell");
    await s.ctx.close();
  }
});

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
