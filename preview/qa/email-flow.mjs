// PLA-33 email auth: sign-up → "Check your email", resend, wrong password,
// rate limit, unverified login, password-reset + confirm-email link landing.
// Network is mocked (no real emails). The live end-to-end run is in /workspace/playsave-status/PLA-33.md.
//   npx vite --host 127.0.0.1 --port 5233 &
//   PB_WEB_URL=http://127.0.0.1:5233/ node qa/email-flow.mjs   (SHOTS_DIR=/tmp/shots for screenshots)
import { webkit, devices } from "playwright";

const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5233/";
const SHOTS = process.env.SHOTS_DIR;
const browser = await webkit.launch();
let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); }
}
const expect = (c, m) => { if (!c) throw new Error(m); };
const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = () => `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "00000000-0000-0000-0000-0000000000cc", aud: "authenticated", role: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
const USER = { id: "00000000-0000-0000-0000-0000000000cc", aud: "authenticated", role: "authenticated", email: "coach@local.test", identities: [{ id: "x" }], user_metadata: {}, app_metadata: {} };
const session = () => ({ access_token: jwt(), refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: USER });
const err = (status, code, msg) => ({ status, body: { code: status, error_code: code, msg } });

/** mock: { password: fn(n)->{status,body}, signup, resend, recover, putUser, verify } */
async function page_(mock = {}, { url = BASE, shell = false, init = null } = {}) {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  const calls = []; const bodies = {};
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  let nPassword = 0;
  await ctx.route("**/auth/v1/**", async r => {
    const u = new URL(r.request().url()); const path = u.pathname.replace("/auth/v1/", ""); const method = r.request().method();
    calls.push(`${method} ${path}`);
    try { bodies[path] = r.request().postDataJSON(); } catch { /* no body */ }
    let res = { status: 200, body: {} };
    if (path === "token") res = (mock.password ?? (() => ({ status: 200, body: session() })))(++nPassword);
    else if (path === "signup") res = mock.signup?.() ?? { status: 200, body: { ...USER, identities: [{ id: "x" }] } };
    else if (path === "resend") res = mock.resend?.() ?? { status: 200, body: {} };
    else if (path === "recover") res = mock.recover?.() ?? { status: 200, body: {} };
    else if (path === "verify") res = mock.verify?.() ?? { status: 200, body: session() };
    else if (path === "user") res = method === "PUT" ? (mock.putUser?.() ?? { status: 200, body: USER }) : { status: 200, body: USER };
    else if (path === "logout") res = { status: 204, body: "" };
    await r.fulfill({ status: res.status, contentType: "application/json", body: res.status === 204 ? "" : JSON.stringify(res.body) });
  });
  if (shell) await ctx.addInitScript(() => {
    window.webkit = { messageHandlers: { playbook: { postMessage: m => { (window.__posts ||= []).push(m); } } } };
    window.__pbShell = { version: "1.0.2", build: "18", caps: ["haptic", "share", "shareSetup"] };
  });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1800);
  return { ctx, page, calls, bodies };
}
async function emailForm(page) {
  await page.getByTestId("qs-have-account").click();
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Sign in with email" }).click();
  await page.waitForTimeout(400);
}
async function submit(page, email = "coach@local.test", pass = "secret12") {
  await page.getByTestId("auth-email-input").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(pass);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForTimeout(900);
}
const body = page => page.locator("body").innerText();
const shot = (page, n) => SHOTS ? page.screenshot({ path: `${SHOTS}/${n}.png` }) : null;
const RAW = /Auth session missing|AuthApiError|rate limit exceeded|Invalid login credentials|email_not_confirmed|\{"|supabase/i;

await test("new email: sign-up shows 'Check your email' (not a red error), password stays hidden", async () => {
  const s = await page_({ password: () => err(400, "invalid_credentials", "Invalid login credentials"),
    signup: () => ({ status: 200, body: { ...USER, identities: [{ id: "x" }], session: null } }) });
  await emailForm(s.page); await submit(s.page, "new.coach@local.test");
  const t = await body(s.page);
  expect(await s.page.getByTestId("check-email").count() === 1, "no check-email screen: " + t.slice(0, 120));
  expect(/Check your email/.test(t) && /new\.coach@local\.test/.test(t), "missing email address in copy");
  expect(!/Account created/.test(t), "old red message still shown");
  expect(await s.page.getByTestId("resend-confirmation").isDisabled(), "resend should be on cooldown right after sending");
  await shot(s.page, "email-check");
  await s.ctx.close();
});

await test("sign-up sends the coach's display name (last name for 'Dan Smith') so the email says 'Hi Coach Smith'; full name kept in coach_name", async () => {
  const s = await page_({ password: () => err(400, "invalid_credentials", "Invalid login credentials") }, { init: () => localStorage.setItem("playbook.coachName.v1", "Dan Smith") });
  await emailForm(s.page); await submit(s.page, "new.coach@local.test");
  const d = s.bodies.signup?.data;
  expect(d?.coach_first_name === "Smith" && d?.coach_name === "Dan Smith", "signup metadata: " + JSON.stringify(s.bodies.signup));
  await s.ctx.close();
});

await test("check screen: 'I've confirmed' before tapping the link → plain message; after → signs in", async () => {
  let confirmed = false;
  const s = await page_({ password: n => n === 1 ? err(400, "invalid_credentials", "Invalid login credentials")
      : confirmed ? { status: 200, body: session() } : err(400, "email_not_confirmed", "Email not confirmed"),
    signup: () => ({ status: 200, body: { ...USER, identities: [{ id: "x" }] } }) });
  await emailForm(s.page); await submit(s.page, "new.coach@local.test");
  await s.page.getByRole("button", { name: "I've confirmed my email" }).click();
  await s.page.waitForTimeout(800);
  const t = await body(s.page);
  expect(/Not confirmed yet/.test(t) && !RAW.test(t), "expected friendly not-confirmed message: " + t.slice(0, 200));
  await shot(s.page, "email-check-not-yet");
  confirmed = true;
  await s.page.getByRole("button", { name: "I've confirmed my email" }).click();
  await s.page.waitForTimeout(1500);
  expect(await s.page.getByTestId("check-email").count() === 0, "still on check-email after confirming");
  await s.ctx.close();
});

await test("check screen: returning to the app (tab visible) signs in automatically", async () => {
  let confirmed = false;
  const s = await page_({ password: n => n === 1 ? err(400, "invalid_credentials", "Invalid login credentials")
      : confirmed ? { status: 200, body: session() } : err(400, "email_not_confirmed", "Email not confirmed"),
    signup: () => ({ status: 200, body: { ...USER, identities: [{ id: "x" }] } }) });
  await emailForm(s.page); await submit(s.page, "new.coach@local.test");
  confirmed = true;
  await s.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await s.page.waitForTimeout(1500);
  expect(await s.page.getByTestId("check-email").count() === 0, "did not auto sign in on return");
  await s.ctx.close();
});

await test("resend: disabled during cooldown, then sends and confirms 'Sent again'", async () => {
  const s = await page_({ password: () => err(400, "invalid_credentials", "Invalid login credentials") });
  await emailForm(s.page); await submit(s.page, "new.coach@local.test");
  await s.page.waitForTimeout(31000);
  const btn = s.page.getByTestId("resend-confirmation");
  expect(!(await btn.isDisabled()), "resend still disabled after 30s");
  await btn.click(); await s.page.waitForTimeout(700);
  expect(s.calls.includes("POST resend"), "resend not called");
  expect(/Sent again to new\.coach@local\.test/.test(await body(s.page)), "no 'Sent again' note");
  await s.ctx.close();
});

await test("email rate limit on sign-up says so (not 'password doesn't match')", async () => {
  const s = await page_({ password: () => err(400, "invalid_credentials", "Invalid login credentials"),
    signup: () => err(429, "over_email_send_rate_limit", "email rate limit exceeded") });
  await emailForm(s.page); await submit(s.page, "new.coach@local.test");
  const t = await body(s.page);
  expect(/lot of emails|wait/i.test(t) && !/don't match/.test(t) && !RAW.test(t), "bad message: " + t.slice(0, 250));
  await shot(s.page, "email-rate-limit");
  await s.ctx.close();
});

await test("wrong password on an existing account: friendly, mentions Forgot password", async () => {
  const s = await page_({ password: () => err(400, "invalid_credentials", "Invalid login credentials"),
    signup: () => ({ status: 200, body: { id: USER.id, identities: [] } }) });
  await emailForm(s.page); await submit(s.page);
  const t = await body(s.page);
  expect(/don't match/.test(t) && /Forgot password/.test(t) && !RAW.test(t.replace("Forgot password", "")), "bad message: " + t.slice(0, 250));
  await shot(s.page, "email-wrong-password");
  await s.ctx.close();
});

await test("unverified login (right password, email not confirmed) goes to Check your email with Resend ready", async () => {
  const s = await page_({ password: () => err(400, "email_not_confirmed", "Email not confirmed") });
  await emailForm(s.page); await submit(s.page);
  expect(await s.page.getByTestId("check-email").count() === 1, "no check-email screen");
  expect(!(await s.page.getByTestId("resend-confirmation").isDisabled()), "resend should be ready right away");
  expect(!s.calls.includes("POST signup"), "should not sign up again");
  await s.ctx.close();
});

await test("forgot password: green confirmation, no account hint, spam-folder tip; bad email asks for email", async () => {
  const s = await page_({});
  await emailForm(s.page);
  await s.page.getByTestId("forgot-password").click(); await s.page.waitForTimeout(400);
  expect(/Type your email address/.test(await body(s.page)), "no hint for empty email");
  await s.page.getByTestId("auth-email-input").fill("coach@local.test");
  await s.page.getByTestId("forgot-password").click(); await s.page.waitForTimeout(800);
  const t = await body(s.page);
  expect(s.calls.includes("POST recover") && /If coach@local\.test has a PlaySave account/.test(t) && /spam/.test(t), "bad confirmation: " + t.slice(0, 250));
  const color = await s.page.getByTestId("auth-info").evaluate(e => getComputedStyle(e).color);
  expect(color === "rgb(26, 115, 56)", "confirmation should be green, got " + color);
  await shot(s.page, "email-forgot-sent");
  await s.ctx.close();
});

await test("forgot password rate limited: friendly wording", async () => {
  const s = await page_({ recover: () => err(429, "over_email_send_rate_limit", "email rate limit exceeded") });
  await emailForm(s.page);
  await s.page.getByTestId("auth-email-input").fill("coach@local.test");
  await s.page.getByTestId("forgot-password").click(); await s.page.waitForTimeout(800);
  const t = await body(s.page);
  expect(/lot of emails/.test(t) && !RAW.test(t), "bad: " + t.slice(0, 250));
  await s.ctx.close();
});

await test("reset link: sets a session, shows 'Set a new password', saving ends on 'Password updated' and signs out of the browser", async () => {
  const s = await page_({}, { url: `${BASE}#access_token=${jwt()}&expires_in=3600&refresh_token=r&token_type=bearer&type=recovery` });
  await s.page.getByTestId("password-reset").waitFor({ timeout: 8000 });
  expect(!/access_token/.test(s.page.url()), "tokens left in the address bar");
  await shot(s.page, "reset-form");
  await s.page.getByLabel("New password").fill("abc"); await s.page.getByRole("button", { name: "Save password" }).click();
  await s.page.waitForTimeout(300);
  expect(/at least 6/.test(await body(s.page)), "no short-password message");
  await s.page.getByLabel("New password").fill("brand-new-pass"); await s.page.getByRole("button", { name: "Save password" }).click();
  await s.page.waitForTimeout(1200);
  const t = await body(s.page);
  expect(/Password updated/.test(t) && /go back to the PlaySave app/i.test(t), "no success screen: " + t.slice(0, 200));
  expect(s.calls.includes("PUT user"), "password not saved");
  const left = await s.page.evaluate(() => Object.keys(localStorage).filter(k => /auth-token|sessionBackup/.test(k)));
  expect(left.length === 0, "web session left behind: " + left);
  await shot(s.page, "reset-done");
  await s.ctx.close();
});

await test("reset link: saving fails with 'session missing' → friendly expired page, no raw text", async () => {
  const s = await page_({ putUser: () => err(401, "session_not_found", "Auth session missing!") },
    { url: `${BASE}#access_token=${jwt()}&expires_in=3600&refresh_token=r&token_type=bearer&type=recovery` });
  await s.page.getByTestId("password-reset").waitFor({ timeout: 8000 });
  await s.page.getByLabel("New password").fill("brand-new-pass"); await s.page.getByRole("button", { name: "Save password" }).click();
  await s.page.waitForTimeout(1200);
  const t = await body(s.page);
  expect(/link has expired/.test(t) && !RAW.test(t), "bad: " + t.slice(0, 250));
  await s.ctx.close();
});

await test("expired / already-used link (#error=otp_expired) → plain 'link has expired' page with next step", async () => {
  const s = await page_({}, { url: `${BASE}#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired` });
  await s.page.getByTestId("auth-landing").waitFor({ timeout: 8000 });
  const t = await body(s.page);
  expect(/That link has expired/.test(t) && /Forgot password/.test(t) && /admin@noshotapp\.io/.test(t) && !RAW.test(t.replace("Forgot password", "")), "bad: " + t.slice(0, 300));
  await shot(s.page, "link-expired");
  await s.ctx.close();
});

await test("confirm-email link (type=signup) → 'Email confirmed' with go-back-to-the-app copy", async () => {
  const s = await page_({}, { url: `${BASE}#access_token=${jwt()}&expires_in=3600&refresh_token=r&token_type=bearer&type=signup` });
  await s.page.getByTestId("auth-landing").waitFor({ timeout: 8000 });
  const t = await body(s.page);
  expect(/Email confirmed/.test(t) && /Go back to the PlaySave app/.test(t), "bad: " + t.slice(0, 250));
  expect(!s.calls.includes("GET user") && !s.calls.includes("PUT user"), "confirm link should not touch the session");
  const left = await s.page.evaluate(() => Object.keys(localStorage).filter(k => /auth-token|sessionBackup/.test(k)));
  expect(left.length === 0, "web session left behind: " + left);
  await shot(s.page, "email-confirmed");
  await s.ctx.close();
});

await test("prefetch-safe template (?token_hash=…&type=recovery) verifies on load and opens the new-password form", async () => {
  const s = await page_({}, { url: `${BASE}?token_hash=abc123&type=recovery` });
  await s.page.getByTestId("password-reset").waitFor({ timeout: 8000 });
  expect(s.calls.includes("POST verify"), "verifyOtp not called");
  expect(!/token_hash/.test(s.page.url()), "token_hash left in the address bar");
  await s.ctx.close();
});

await test("inside the app shell: confirm link shows a Continue button instead of 'go back to the app'", async () => {
  const s = await page_({}, { url: `${BASE}#access_token=${jwt()}&expires_in=3600&refresh_token=r&token_type=bearer&type=signup`, shell: true });
  await s.page.getByTestId("auth-landing").waitFor({ timeout: 8000 });
  const t = await body(s.page);
  expect(/Continue/.test(t) && !/Go back to the PlaySave app/.test(t), "bad: " + t.slice(0, 200));
  await s.ctx.close();
});

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
