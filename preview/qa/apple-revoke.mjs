// PLA-35: Sign in with Apple token revocation on Delete Account (Guideline 5.1.1(v)).
//   npx vite --host 127.0.0.1 --port 5195 &
//   PB_WEB_URL=http://127.0.0.1:5195/ node qa/apple-revoke.mjs
import { webkit, devices } from "playwright";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5195/";
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const browser = await webkit.launch();
let failures = 0;
const expect = (c, m) => { if (!c) throw new Error(m); };
async function test(name, fn) {
  try { await fn(); console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); }
}
const mkUser = (apple) => ({ id: "00000000-0000-0000-0000-0000000000cc", email: "qa@local.test", aud: "authenticated",
  app_metadata: apple ? { provider: "apple", providers: ["apple"] } : { provider: "email", providers: ["email"] },
  user_metadata: { coach_name: "Dan" } });
const sess = (user) => JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400,
  expires_at: Math.floor(Date.now() / 1000) + 86400, user });

async function open({ signedIn = true, apple = true, caps = ["haptic", "share", "shareSetup", "appleRevoke"], hasToken = false, revokeReply = "code" } = {}) {
  const user = mkUser(apple);
  const calls = [];
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  await ctx.route("**/functions/v1/**", async r => {
    const name = new URL(r.request().url()).pathname.split("/").pop();
    let body = null; try { body = r.request().postDataJSON(); } catch {}
    calls.push({ name, body });
    if (name === "apple-token" && body?.action === "status") return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ apple, hasToken }) });
    if (name === "delete-account") return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, appleRevoked: apple ? true : null }) });
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, stored: true }) });
  });
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await ctx.route("**/auth/v1/logout**", r => r.fulfill({ status: 204, body: "" }));
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...JSON.parse(sess(user)), user }) }));
  await ctx.route(/posthog/, r => r.fulfill({ status: 200, body: "{}" }));
  await ctx.addInitScript(({ key, signedIn, caps, s, revokeReply }) => {
    window.__posts = [];
    window.webkit = { messageHandlers: { playbook: { postMessage: m => {
      window.__posts.push(JSON.parse(JSON.stringify(m)));
      if (m.type === "appleRevokeAuth") setTimeout(() => window.dispatchEvent(new CustomEvent("pb-apple-revoke-auth", { detail:
        revokeReply === "code" ? { authorizationCode: "c_qa_code" } : revokeReply === "cancel" ? { error: "canceled", cancelled: true } : { error: "failed", cancelled: false } })), 150);
    } } } };
    window.__pbShell = { version: "1.0.2", build: "20", caps };
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.hasSignedIn.v1", "1");
    localStorage.setItem("playbook.tourDone.v1", "1");
    if (signedIn) localStorage.setItem(key, s);
  }, { key: AUTH_KEY, signedIn, caps, s: sess(user), revokeReply });
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", e => errors.push(String(e.message)));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  return { ctx, page, errors, calls, posts: () => page.evaluate(() => window.__posts) };
}
const welcome = (p) => p.locator('[data-testid="onboarding"][data-step="welcome"]');
async function deleteViaProfile(p) {
  await p.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await p.locator('button[aria-label="Profile"]').click(); await p.waitForTimeout(600);
  await p.getByRole("button", { name: /^Delete Account/ }).first().click();
  await p.getByText(/Delete Account\?/).waitFor({ timeout: 6000 });
  await p.locator("button", { hasText: /^(Continue|Delete|Yes)/ }).first().click();
  await p.getByPlaceholder("Type DELETE").fill("DELETE");
  await p.getByRole("button", { name: /Permanently Delete Account/ }).click();
}
const delCall = (s) => s.calls.find(c => c.name === "delete-account");

await test("Apple coach, no stored token, build 20 → asks Apple for a code, sends it to delete-account, lands on welcome", async () => {
  const s = await open({});
  await deleteViaProfile(s.page);
  await welcome(s.page).waitFor({ timeout: 15000 });
  expect((await s.posts()).some(p => p.type === "appleRevokeAuth"), "no appleRevokeAuth sent to shell");
  expect(delCall(s)?.body?.authorizationCode === "c_qa_code", "delete-account body: " + JSON.stringify(delCall(s)?.body));
  expect(s.errors.length === 0, "page errors: " + s.errors.join(" | "));
  await s.ctx.close();
});
await test("Apple coach with stored token → no Apple prompt, delete-account body {}", async () => {
  const s = await open({ hasToken: true });
  await deleteViaProfile(s.page);
  await welcome(s.page).waitFor({ timeout: 15000 });
  expect(!(await s.posts()).some(p => p.type === "appleRevokeAuth"), "prompted Apple unnecessarily");
  expect(delCall(s) && !delCall(s).body?.authorizationCode, "unexpected body " + JSON.stringify(delCall(s)?.body));
  await s.ctx.close();
});
await test("Apple coach cancels the Apple sheet → account NOT deleted, message shown", async () => {
  const s = await open({ revokeReply: "cancel" });
  await deleteViaProfile(s.page);
  await s.page.getByText(/Confirm with Apple to delete your account/).waitFor({ timeout: 8000 });
  expect(!delCall(s), "delete-account was called after cancel");
  await s.ctx.close();
});
await test("Apple sheet fails (not cancel) → still deletes (server uses stored token if any)", async () => {
  const s = await open({ revokeReply: "fail" });
  await deleteViaProfile(s.page);
  await welcome(s.page).waitFor({ timeout: 15000 });
  expect(delCall(s), "delete-account not called");
  await s.ctx.close();
});
await test("older shell (no appleRevoke cap) → no prompt, delete works as before", async () => {
  const s = await open({ caps: ["haptic", "share", "shareSetup"] });
  await deleteViaProfile(s.page);
  await welcome(s.page).waitFor({ timeout: 15000 });
  expect(!(await s.posts()).some(p => p.type === "appleRevokeAuth"), "old shell got appleRevokeAuth");
  expect(!s.calls.some(c => c.name === "apple-token"), "status call on old shell");
  await s.ctx.close();
});
await test("email coach → no Apple calls, delete works", async () => {
  const s = await open({ apple: false });
  await deleteViaProfile(s.page);
  await welcome(s.page).waitFor({ timeout: 15000 });
  expect(!s.calls.some(c => c.name === "apple-token"), "apple-token called for email coach");
  expect(!(await s.posts()).some(p => p.type === "appleRevokeAuth"), "Apple prompt for email coach");
  await s.ctx.close();
});
await test("Apple sign-in with authorizationCode (build 20) → code sent to apple-token", async () => {
  const s = await open({ signedIn: false });
  await welcome(s.page).waitFor({ timeout: 20000 });
  await s.page.waitForTimeout(800);
  await s.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-apple-session", { detail: { success: true, idToken: "id.qa.tok", nonce: "n", authorizationCode: "c_signin_code" } })));
  for (let i = 0; i < 40 && !s.calls.some(c => c.name === "apple-token"); i++) await s.page.waitForTimeout(250);
  const c = s.calls.find(c => c.name === "apple-token");
  expect(c?.body?.authorizationCode === "c_signin_code", "apple-token not called with code: " + JSON.stringify(s.calls));
  await s.ctx.close();
});
await browser.close();
console.log(failures ? failures + " FAILED" : "ALL PASS");
process.exit(failures ? 1 : 0);
