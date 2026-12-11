// Production web is served to every shipped iOS shell. New bridge calls must be
// capability-gated so 1.0 / 1.0.1 shells (no "shareSetup") never get them, and
// the onboarding + Profile work end to end on each.
//   PB_WEB_URL=http://127.0.0.1:5193/ node qa/old-shell-compat.mjs
import { webkit, devices } from "playwright";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5193/";
const SHOTS = process.env.SHOTS_DIR;
const browser = await webkit.launch();
let failures = 0;
const expect = (c, m) => { if (!c) throw new Error(m); };
async function test(name, fn) {
  try { await fn(); console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); }
}
// Message types each shipped shell's switch handles (from the Mac backups);
// anything else falls into `default: break`.
const OLD = ["purchase", "restore", "categorizedIngested", "requestPendingShares", "signInWithApple", "manageSubscriptions", "pushStatus", "requestPush", "openSettings", "openURL", "persistSession", "syncAuthToken"];
const B15 = [...OLD, "haptic", "share", "statusBar", "theme", "freeLimit"];
const SHELLS = [
  { label: "1.0 (no __pbShell)", shell: null, known: OLD },
  { label: "1.0.1 build 15", shell: { version: "1.0.1", build: "15", caps: ["haptic", "share", "statusBar", "theme", "openURL", "offline", "confirm", "freeLimit", "analyticsEnv", "textSize", "autoplayKick"] }, known: B15 },
  { label: "1.0.2 build 18", shell: { version: "1.0.2", build: "18", caps: ["haptic", "share", "statusBar", "theme", "openURL", "offline", "confirm", "freeLimit", "analyticsEnv", "textSize", "autoplayKick", "shareSetup"] }, known: [...B15, "shareSetup", "coachName"] },
  { label: "1.0.2 build 19 (splash hand-off)", shell: { version: "1.0.2", build: "19", caps: ["haptic", "share", "statusBar", "theme", "openURL", "offline", "confirm", "freeLimit", "analyticsEnv", "textSize", "autoplayKick", "shareSetup", "splashHandoff"] }, known: [...B15, "shareSetup", "coachName", "webReady"] },
];
for (const S of SHELLS) {
  await test(`${S.label}: onboarding → paywall → Profile, only known bridge messages`, async () => {
    const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
    const user = { id: "00000000-0000-0000-0000-0000000000bb", email: "compat@local.test", aud: "authenticated", user_metadata: {} };
    await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
    await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400,
      expires_at: Math.floor(Date.now() / 1000) + 86400, user, ...user }) }));
    await ctx.route(/posthog|i\.posthog|us\.i\./, r => r.fulfill({ status: 200, body: "{}" }));
    await ctx.addInitScript(({ shell }) => {
      window.__posts = [];
      window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
      if (shell) window.__pbShell = shell;
    }, { shell: S.shell });
    const pg = await ctx.newPage();
    const errors = [];
    pg.on("pageerror", e => errors.push(String(e.message)));
    await pg.goto(BASE, { waitUntil: "domcontentloaded" });
    let shotN = 0;
    const at = async (step) => { await pg.locator(`[data-testid="onboarding"][data-step="${step}"]`).waitFor({ timeout: 15000 }); if (SHOTS && S.shell?.build === "18") { await pg.waitForTimeout(900); await pg.screenshot({ path: `${SHOTS}/onb-${String(++shotN).padStart(2, "0")}-${step}.png` }); } };
    await at("welcome");
    await pg.evaluate(() => window.__pbSplashRelease?.());
    await pg.getByTestId("qs-get-started").click();
    await at("name");
    await pg.getByTestId("qs-name").fill("dan");
    await pg.getByTestId("qs-continue").click();
    for (const [step, pick] of [["role", "Head coach"], ["level", "High school"], ["side", "Offense"]]) {
      await at(step); await pg.getByRole("radio", { name: pick }).click(); await pg.getByTestId("qs-continue").click();
    }
    await at("sources"); await pg.getByRole("checkbox", { name: "X", exact: true }).click(); await pg.getByTestId("qs-continue").click();
    await at("habit"); await pg.getByRole("radio", { name: "Screen recordings" }).click(); await pg.getByTestId("qs-continue").click();
    await at("goals"); await pg.getByRole("checkbox", { name: "Organize my playbook" }).click(); await pg.getByTestId("qs-continue").click();
    await at("compare"); await pg.getByTestId("qs-continue").click();
    await at("thanks"); await pg.getByTestId("qs-continue").click();
    await at("results"); await pg.getByTestId("qs-continue").click();
    await at("label"); await pg.getByTestId("picker").waitFor({ timeout: 8000 }); await pg.locator('[data-testid="picker-row"][aria-label$="Open"]').first().click(); await pg.waitForTimeout(500); await pg.locator('[data-testid="picker-row"]:not([aria-label$="Open"])').nth(1).click();
    await at("signin");
    await pg.getByTestId("qs-other-options").click();
    await pg.fill('input[type=email]', "compat@local.test");
    await pg.fill('input[type=password]', "hunter22");
    await pg.getByText("Continue", { exact: true }).click();
    await at("paywall");
    const pw = await pg.getByTestId("qs-paywall").innerText();
    expect(pw.includes("$49.99") && pw.includes("$4.99") && /Save 81%/i.test(pw), "paywall pricing: " + pw.slice(0, 200));
    expect(!/\$0\.96|\/mo|per month|monthly/i.test(pw), "annual per-week/monthly equivalent shown");
    expect(!/free trial|trial/i.test(pw), "paywall mentions a trial");
    await pg.getByTestId("qs-subscribe").click();
    await pg.waitForTimeout(300);
    await pg.getByTestId("qs-paywall-close").click();
    await pg.locator('button[aria-label="Playbook"]').waitFor({ timeout: 20000 });
    // PLA-32: a coach who just onboarded lands on the feed with the first-run tour; Skip it to reach Profile.
    await pg.waitForTimeout(3500);
    if (await pg.getByTestId("tour-skip").count()) { await pg.getByTestId("tour-skip").click(); await pg.waitForTimeout(400); }
    await pg.locator('button[aria-label="Profile"]').click();
    await pg.waitForTimeout(900);
    const name = await pg.getByTestId("profile-coach-name").innerText();
    expect(name === "Coach Dan", "profile name: " + name);
    const getStarted = await pg.getByText("Get started", { exact: true }).count();
    const posts = await pg.evaluate(() => window.__posts);
    const types = [...new Set(posts.map(p => p.type))];
    if (SHOTS) await pg.screenshot({ path: `${SHOTS}/compat-${S.shell?.build ?? "10"}-profile.png` });
    const unknown = types.filter(t => !S.known.includes(t));
    console.log(`      posted: ${types.join(", ")}`);
    expect(posts.some(p => p.type === "purchase"), "subscribe did not post purchase");
    expect(types.includes("webReady") === !!S.shell?.caps?.includes("splashHandoff"), "webReady posted: " + types.includes("webReady"));
    if (S.shell?.caps?.includes("shareSetup")) {
      expect(getStarted === 1, "Get started missing on 1.0.2");
      expect(posts.some(p => p.type === "coachName" && p.name === "Dan"), "coachName not sent to 1.0.2 shell");
      expect(posts.some(p => p.type === "shareSetup" && p.firstName === "Dan"), "shareSetup state without firstName Dan");
    } else {
      expect(getStarted === 0, "Get started shown on an old shell");
      expect(!types.includes("shareSetup") && !types.includes("coachName"), "new messages sent to an old shell");
    }
    expect(unknown.every(t => ["haptic", "share", "statusBar", "theme", "freeLimit", "accountCleared"].includes(t)), "unhandled message types (non-ignorable): " + unknown.join(","));
    if (unknown.length) console.log(`      ignored by this shell (default: break): ${unknown.join(", ")}`);
    expect(errors.length === 0, "page errors: " + errors.join(" | "));
    await ctx.close();
  });
}
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
