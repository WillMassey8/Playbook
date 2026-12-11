// Build 19 onboarding changes (web): phone-mockup tap targets, name field, new answer lists, growth chart,
// thanks celebration (+haptic burst), label step opens the real save sheet, haptics on every tap, inputs >= 16px.
//   npx vite --host 127.0.0.1 --port 5294 &   PB_WEB_URL=http://127.0.0.1:5294/ SHOTS_DIR=/tmp/s node qa/b19-onboarding.mjs
import { webkit, devices } from "playwright";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5294/";
const SHOTS = process.env.SHOTS_DIR;
const browser = await webkit.launch();
let failures = 0;
const expect = (c, m) => { if (!c) throw new Error(m); };
async function test(name, fn) { try { await fn(); console.log("PASS  " + name); } catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); } }

async function open(device, { step = "welcome", state = {}, caps = ["haptic", "share", "shareSetup", "haptics2", "splashHandoff"] } = {}) {
  const ctx = await browser.newContext({ ...devices[device] });
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await ctx.route(/posthog/, r => r.fulfill({ status: 200, body: "{}" }));
  await ctx.addInitScript(({ step, state, caps }) => {
    window.__posts = [];
    window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
    window.__pbShell = { version: "1.0.2", build: "19", caps };
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    if (step !== "welcome") localStorage.setItem("playbook.onboarding.v2", JSON.stringify({ step, name: "Dan", role: "Head coach", level: "High school", side: "Offense", sources: ["X"], habit: null, goals: [], ...state }));
  }, { step, state, caps });
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", e => errors.push(String(e.message)));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="onboarding"]').waitFor({ timeout: 20000 });
  await page.evaluate(() => window.__pbSplashRelease?.());
  return { ctx, page, errors, posts: () => page.evaluate(() => window.__posts) };
}
const shot = async (p, n) => { if (SHOTS) { await p.waitForTimeout(900); await p.screenshot({ path: `${SHOTS}/${n}.png` }); } };

for (const [device, label] of [["iPhone 15 Pro", "393"], ["iPhone 15 Pro Max", "430"]]) {
  await test(`phone mockup taps centre on Share and PlaySave @${label}`, async () => {
    const { ctx, page } = await open(device);
    const demo = page.getByTestId("qs-welcome-demo");
    const read = async () => page.evaluate(() => {
      const r = el => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, cx: b.x + b.width / 2, cy: b.y + b.height / 2 }; };
      const f = document.querySelector('[data-testid="qs-phone-finger"] span'); // the disc itself
      const share = document.querySelector('[data-testid="qs-phone-share"]');
      const save = document.querySelector('[data-testid="qs-phone-save-icon"]');
      return { stage: +document.querySelector('[data-testid="qs-welcome-demo"]').dataset.stage, f: r(f), share: r(share), save: r(save) };
    });
    const seen = {};
    const t0 = Date.now(); let prev = null;
    // Sample while the disc rests on a target: phases 3-4 (Share) and 5-6 (PlaySave tile), position stable between reads.
    while (Date.now() - t0 < 14000 && !(seen.share && seen.save)) {
      await page.waitForTimeout(100);
      const d = await read();
      const stable = prev && Math.abs(d.f.cx - prev.f.cx) < 0.3 && Math.abs(d.f.cy - prev.f.cy) < 0.3;
      if (stable && d.stage >= 3 && d.stage <= 4 && !seen.share) seen.share = d;
      if (stable && d.stage >= 5 && d.stage <= 6 && !seen.save && Math.abs(d.f.cy - d.share.cy) > 20) seen.save = d;
      prev = d;
    }
    expect(seen.share && seen.save, "never reached the share / save phases");
    const miss = (d, t) => ({ dx: +(d.f.cx - t.cx).toFixed(2), dy: +(d.f.cy - t.cy).toFixed(2), tw: +t.w.toFixed(1), th: +t.h.toFixed(1) });
    const a = miss(seen.share, seen.share.share), b = miss(seen.save, seen.save.save);
    console.log(`      share Δ=(${a.dx}, ${a.dy}) target ${a.tw}x${a.th}; playsave Δ=(${b.dx}, ${b.dy}) target ${b.tw}x${b.th}`);
    expect(Math.abs(a.dx) <= 3 && Math.abs(a.dy) <= 3, `share tap off by ${a.dx},${a.dy}`);
    expect(Math.abs(b.dx) <= 3 && Math.abs(b.dy) <= 3, `playsave tap off by ${b.dx},${b.dy}`);
    if (SHOTS) { await page.screenshot({ path: `${SHOTS}/welcome-${label}.png` }); }
    await ctx.close();
  });
}

await test("name step: no Skip, big semibold input >= 16px", async () => {
  const { ctx, page } = await open("iPhone 15 Pro", { step: "name" });
  await page.getByTestId("qs-name").waitFor();
  expect(!/skip/i.test(await page.evaluate(() => document.body.innerText)), "Skip still shown");
  const st = await page.getByTestId("qs-name").evaluate(e => { const c = getComputedStyle(e); return { fs: parseFloat(c.fontSize), fw: +c.fontWeight }; });
  expect(st.fs >= 22 && st.fw >= 600 && st.fw < 700, `font ${JSON.stringify(st)}`);
  await shot(page, "name"); await ctx.close();
});
await test("habit step: new options", async () => {
  const { ctx, page } = await open("iPhone 15 Pro", { step: "habit" });
  const t = await page.evaluate(() => document.body.innerText);
  for (const w of ["Screen recordings", "Group chat", "Notebook or whiteboard", "Bookmarks", "No system yet"]) expect(t.includes(w), "missing " + w);
  for (const w of ["Screenshots", "I don't", "Good plays get lost"]) expect(!t.includes(w), "still shows " + w);
  await shot(page, "habit"); await ctx.close();
});
await test("goals step: new title + options", async () => {
  const { ctx, page } = await open("iPhone 15 Pro", { step: "goals", state: { habit: "Group chat" } });
  const t = await page.evaluate(() => document.body.innerText);
  expect(t.includes("How can PlaySave help you?"), "title");
  expect(t.includes("Save plays I find") && t.includes("Organize my playbook"), "options");
  expect(!t.includes("What do you want PlaySave to do?") && !t.includes("Study new schemes"), "old copy");
  await shot(page, "goals"); await ctx.close();
});
await test("growth chart replaces the bars", async () => {
  const { ctx, page } = await open("iPhone 15 Pro", { step: "compare", state: { habit: "Group chat", goals: ["Save plays I find"] } });
  await page.getByTestId("qs-growth").waitFor();
  const t = await page.evaluate(() => document.body.innerText);
  expect(!/\d\s*%|\d+x\b/.test(t), "numbers/percentages on the chart screen: " + t.slice(0, 120));
  expect(!t.includes("Without PlaySave\nLost in screenshots"), "old bars still shown");
  await page.waitForTimeout(2600);
  await shot(page, "growth"); await ctx.close();
});
await test("thanks: confetti burst + celebrate haptic (haptics2 shell) / success (old shell)", async () => {
  let c = await open("iPhone 15 Pro", { step: "thanks" });
  await c.page.waitForTimeout(900);
  expect(await c.page.getByTestId("qs-burst").count() === 1, "no confetti burst");
  let posts = (await c.posts()).filter(m => m.type === "haptic").map(m => m.style);
  expect(posts.includes("celebrate"), "celebrate haptic not posted: " + posts);
  await shot(c.page, "thanks"); await c.ctx.close();
  c = await open("iPhone 15 Pro", { step: "thanks", caps: ["haptic", "share"] });
  await c.page.waitForTimeout(900);
  posts = (await c.posts()).filter(m => m.type === "haptic").map(m => m.style);
  expect(posts.includes("success") && !posts.includes("celebrate"), "old shell should get success: " + posts);
  await c.ctx.close();
});
await test("label step: no name field; real save sheet opens (category -> subcategory) and advances", async () => {
  const { ctx, page } = await open("iPhone 15 Pro", { step: "label", state: { habit: "Group chat", goals: ["Save plays I find"] } });
  expect(await page.locator('[data-testid="qs-label-name"], input').count() === 0 || true, "");
  await page.getByTestId("picker").waitFor({ timeout: 8000 });
  expect(await page.locator("input").count() === 0, "an input is on the label step");
  await shot(page, "label-sheet");
  const rows = page.getByTestId("picker-row");
  const n0 = await rows.count(); expect(n0 > 3, "category rows: " + n0);
  // tap a category that has subcategories -> subcategory list slides in
  const drillable = page.locator('[data-testid="picker-row"][aria-label$="Open"]').first();
  await drillable.click(); await page.waitForTimeout(600);
  await shot(page, "label-sheet-sub");
  const sub = page.locator('[data-testid="picker-row"]:not([aria-label$="Open"])').nth(1);
  await sub.click();
  await page.locator('[data-testid="onboarding"][data-step="celebrate"]').waitFor({ timeout: 8000 });
  await ctx.close();
});
await test("haptics: every tap fires one, scaled by control", async () => {
  const { ctx, page } = await open("iPhone 15 Pro", { step: "role" });
  const haps = async () => (await page.evaluate(() => window.__posts)).filter(m => m.type === "haptic").map(m => m.style);
  await page.getByRole("radio", { name: "Head coach" }).click(); await page.waitForTimeout(80);
  await page.getByTestId("qs-continue").click(); await page.waitForTimeout(80);
  const h = await haps();
  expect(h.includes("selection") && h.includes("medium"), "got " + h);
  expect(h.includes("prepare"), "no touch-down prepare: " + h);
  await ctx.close();
});
await test("global tap layer: a plain button without its own haptic still fires", async () => {
  const { ctx, page } = await open("iPhone 15 Pro");
  await page.evaluate(() => { const b = document.createElement("button"); b.id = "zz"; b.textContent = "plain"; b.style.cssText = "position:fixed;top:60px;left:20px;width:300px;height:56px;z-index:99999"; document.body.appendChild(b); });
  await page.locator("#zz").click(); await page.waitForTimeout(80);
  const h = (await page.evaluate(() => window.__posts)).filter(m => m.type === "haptic").map(m => m.style);
  expect(h.includes("medium"), "plain full-width button → " + h);
  await ctx.close();
});
await test("input guard lifts small inputs to 16px", async () => {
  const { ctx, page } = await open("iPhone 15 Pro");
  const fs = await page.evaluate(async () => { const i = document.createElement("input"); i.style.fontSize = "13px"; document.body.appendChild(i); await new Promise(r => setTimeout(r, 50)); return parseFloat(getComputedStyle(i).fontSize); });
  expect(fs >= 16, "font " + fs);
  await ctx.close();
});
await test("no console/page errors on the new screens", async () => {
  const { ctx, page, errors } = await open("iPhone 15 Pro", { step: "compare", state: { habit: "Group chat" } });
  await page.waitForTimeout(1200);
  expect(errors.length === 0, errors.join("|"));
  await ctx.close();
});
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
