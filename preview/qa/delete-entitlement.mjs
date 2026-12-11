// PLA-30: Delete Account + entitlement. Local Vite server, all Supabase traffic stubbed,
// native bridge stubbed and recorded.
//   npx vite --host 127.0.0.1 --port 5193 &
//   PB_WEB_URL=http://127.0.0.1:5193/ node qa/delete-entitlement.mjs
// A. Re-created account on a phone whose Apple ID already has an active subscription
//    (StoreKit says Pro): onboarding + paywall must still show, the paywall button becomes
//    "Restore my subscription", and nothing is sent to verify-subscription until the coach
//    restores (or onboarding finishes).
// B. Delete Account clears every local trace and tells the shell; works on 1.0 shells too.
import { webkit, devices } from "playwright";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5193/";
const SHOTS = process.env.SHOTS_DIR;
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const UID = "00000000-0000-0000-0000-0000000000cc";
const browser = await webkit.launch();
let failures = 0;
const expect = (c, m) => { if (!c) throw new Error(m); };
async function test(name, fn) {
  try { await fn(); console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); if (process.env.DEBUG) console.log(String(e.stack).split("\n").slice(1,4).join("\n")); }
}
const SHELL_NEW = { version: "1.0.2", build: "18", caps: ["haptic", "share", "statusBar", "theme", "openURL", "offline", "confirm", "freeLimit", "analyticsEnv", "textSize", "autoplayKick", "shareSetup"] };
const SHELLS = [["1.0 (no __pbShell)", null], ["1.0.2 build 18", SHELL_NEW]];

async function ctxFor(shell, { subscribed, signedIn }) {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  const calls = { verify: 0, del: 0, rpcSync: 0 };
  const user = { id: UID, email: "qa@local.test", aud: "authenticated", user_metadata: {} };
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  // (Playwright: later routes win, so the generic stubs come first)
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await ctx.route("**/functions/v1/verify-subscription", r => { calls.verify++; r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ used: 0, saves: 0, shares: 0, limit: 5, is_pro: true }) }); });
  await ctx.route("**/functions/v1/delete-account", r => { calls.del++; r.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' }); });
  await ctx.route("**/rest/v1/rpc/sync_entitlement", r => { calls.rpcSync++; r.fulfill({ status: 200, contentType: "application/json", body: '{"used":0,"saves":0,"shares":0,"limit":5,"is_pro":true}' }); });
  // After delete-account the user no longer exists: Auth rejects them like the real server (logout 403, refresh 400).
  await ctx.route("**/auth/v1/**", r => calls.del > 0 ? r.fulfill({ status: 403, contentType: "application/json", body: '{"code":403,"error_code":"user_not_found","msg":"User from sub claim in JWT does not exist"}' }) : r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
    access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400,
    expires_at: Math.floor(Date.now() / 1000) + 86400, user, ...user }) }));
  await ctx.route(/posthog|i\.posthog|us\.i\./, r => r.fulfill({ status: 200, body: "{}" }));
  await ctx.addInitScript(({ shell, subscribed, signedIn, key, user }) => {
    window.__posts = [];
    window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
    if (shell) window.__pbShell = shell;
    if (subscribed) {
      // what the iOS shell injects when StoreKit has an active entitlement on the Apple ID
      window.__pbPro = true;
      window.__pbStoreKitJWS = ["aaa.bbb.ccc"];
      try { localStorage.setItem("playbook.isPro", "1"); } catch {}
    }
    if (signedIn && !sessionStorage.getItem("seeded")) {
      sessionStorage.setItem("seeded", "1");
      const exp = Math.floor(Date.now() / 1000) + 86400;
      localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400, expires_at: exp, user }));
      localStorage.setItem("playbook.hasSignedIn.v1", "1");
      localStorage.setItem("playbook.coachName.v1", "Dan");
      localStorage.setItem("playbook.likes.v1", '["x"]');
      localStorage.setItem("playbook.customCategories.v1", '[{"id":"c1","name":"Mine"}]');
      localStorage.setItem("playbook.streak.v1", "{}");
    }
  }, { shell, subscribed, signedIn, key: AUTH_KEY, user });
  return { ctx, calls };
}

for (const [label, shell] of SHELLS) {
  await test(`${label}: re-created account on a subscribed Apple ID still gets onboarding + paywall (Restore, no silent claim)`, async () => {
    const { ctx, calls } = await ctxFor(shell, { subscribed: true, signedIn: false });
    const pg = await ctx.newPage();
    const errors = []; pg.on("pageerror", e => errors.push(String(e.message)));
    await pg.goto(BASE, { waitUntil: "domcontentloaded" });
    const at = step => pg.locator(`[data-testid="onboarding"][data-step="${step}"]`).waitFor({ timeout: 15000 });
    await at("welcome");
    await pg.getByTestId("qs-get-started").click();
    await at("name"); await pg.getByTestId("qs-name").fill("dan"); await pg.getByTestId("qs-continue").click();
    for (const [step, pick] of [["role", "Head coach"], ["level", "High school"], ["side", "Offense"]]) {
      await at(step); await pg.getByRole("radio", { name: pick }).click(); await pg.getByTestId("qs-continue").click();
    }
    await at("sources"); await pg.getByRole("checkbox", { name: "X", exact: true }).click(); await pg.getByTestId("qs-continue").click();
    await at("habit"); await pg.getByRole("radio").first().click(); await pg.getByTestId("qs-continue").click();
    await at("goals"); await pg.getByRole("checkbox").first().click(); await pg.getByTestId("qs-continue").click();
    await at("compare"); await pg.getByTestId("qs-continue").click();
    await at("thanks"); await pg.getByTestId("qs-continue").click();
    await at("results"); await pg.getByTestId("qs-continue").click();
    await at("label");   // build 19: the real save sheet (category -> subcategory) opens by itself
    await pg.getByTestId("picker").waitFor({ timeout: 8000 });
    await pg.locator('[data-testid="picker-row"][aria-label$="Open"]').first().click(); await pg.waitForTimeout(600);
    await pg.locator('[data-testid="picker-row"]:not([aria-label$="Open"])').nth(1).click();
    await at("celebrate");   // auto-advances to signin
    await at("signin");
    await pg.getByTestId("qs-agree").check();
    await pg.getByTestId("qs-apple").click();
    // The shell answers the Apple prompt.
    await pg.evaluate(() => window.dispatchEvent(new CustomEvent("pb-apple-session", { detail: { idToken: "a.b.c", nonce: "n" } })));
    await at("paywall");   // NOT the feed
    await pg.waitForTimeout(1200);
    expect(calls.verify === 0 && calls.rpcSync === 0, `server entitlement claimed during onboarding (verify=${calls.verify}, rpc=${calls.rpcSync})`);
    const btn = await pg.getByTestId("qs-subscribe").innerText();
    expect(/Restore my subscription/i.test(btn), "paywall button: " + btn);
    await pg.getByTestId("qs-already-subscribed").waitFor({ timeout: 3000 });
    const body = await pg.getByTestId("qs-paywall").innerText();
    expect(body.includes("$49.99") && body.includes("$4.99") && /Save 81%/i.test(body), "pricing missing");
    if (SHOTS && shell) await pg.screenshot({ path: `${SHOTS}/pla30-paywall-subscribed.png` });
    await pg.getByTestId("qs-subscribe").click();
    let posts = await pg.evaluate(() => window.__posts);
    expect(posts.some(p => p.type === "restore"), "button did not post restore");
    expect(!posts.some(p => p.type === "purchase"), "started a second purchase");
    await pg.evaluate(() => window.dispatchEvent(new CustomEvent("pb-purchase-result", { detail: { success: true, plan: "restore" } })));
    await pg.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
    await pg.waitForTimeout(1500);
    expect(calls.verify >= 1, "after Restore the subscription was not claimed by the account (verify-subscription not called)");
    expect(errors.length === 0, "page errors: " + errors.join(" | "));
    await ctx.close();
  });

  await test(`${label}: Delete Account clears local data, tells the shell, lands on the welcome page`, async () => {
    const { ctx, calls } = await ctxFor(shell, { subscribed: true, signedIn: true });
    const pg = await ctx.newPage();
    const errors = []; pg.on("pageerror", e => errors.push(String(e.message)));
    await pg.goto(BASE, { waitUntil: "domcontentloaded" });
    await pg.locator('button[aria-label="Profile"]').waitFor({ timeout: 25000 });
    await pg.locator('button[aria-label="Profile"]').click();
    await pg.waitForTimeout(600);
    await pg.getByText("Delete Account", { exact: true }).first().click();
    await pg.getByText(/Delete Account\?/).waitFor({ timeout: 4000 });
    await pg.locator("button", { hasText: /^(Continue|Delete|Yes)/ }).first().click().catch(() => {});
    await pg.getByPlaceholder("Type DELETE").fill("DELETE");
    await pg.getByRole("button", { name: /Permanently Delete Account/ }).click();
    // Landing page is owned by the routing work (PLA-31/b19); set STRICT_WELCOME=1 once it ships.
    await pg.locator('button[aria-label="Playbook"]').waitFor({ state: "detached", timeout: 15000 });
    await pg.getByText(/Get Started|Welcome back/).first().waitFor({ timeout: 15000 });
    const landed = (await pg.getByTestId("qs-get-started").count()) ? "welcome" : "welcome-back (legacy sign-in screen)";
    console.log("      landed on: " + landed);
    if (process.env.STRICT_WELCOME) expect(landed === "welcome", "landed on " + landed);
    expect(!(await pg.locator('button[aria-label="Playbook"]').count()), "still inside the app after delete");
    expect(calls.del === 1, "delete-account called " + calls.del);
    const ls = await pg.evaluate(() => Object.fromEntries(["sb-riwjijzjqfdsfocnzria-auth-token", "playbook.sessionBackup.v1", "playbook.hasSignedIn.v1",
      "playbook.coachName.v1", "playbook.likes.v1", "playbook.customCategories.v1", "playbook.streak.v1", "playbook.userPlays.v1", "playbook.onboarding.v2"]
      .map(k => [k, localStorage.getItem(k)])));
    const left = Object.entries(ls).filter(([, v]) => v != null && !/^(\[\]|\{\}|null|)$/.test(v.trim())).map(([k, v]) => `${k}=${String(v).slice(0, 40)}`);   // an empty list written back by React is fine
    expect(left.length === 0, "left behind: " + left.join(", "));
    const posts = await pg.evaluate(() => window.__posts);
    expect(posts.some(p => p.type === "persistSession" && p.session === null && p.hasSignedIn === false), "keychain session not cleared (persistSession null/false)");
    expect(posts.some(p => p.type === "syncAuthToken" && p.token === null), "App Group token not cleared");
    expect(posts.some(p => p.type === "accountCleared" && p.reason === "deleteAccount"), "accountCleared not sent");
    if (shell?.caps?.includes("shareSetup")) expect(posts.some(p => p.type === "coachName" && p.name === ""), "native coach name not cleared");
    else expect(!posts.some(p => p.type === "coachName"), "coachName sent to an old shell");
    expect(errors.length === 0, "page errors: " + errors.join(" | "));
    await ctx.close();
  });
}
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
