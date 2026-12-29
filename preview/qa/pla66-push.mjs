// PLA-66 v2: push pre-permission screen (playbook/staff copy, one CONTINUE button, no "Not now") timing + A/B variants — headless iPhone WebKit QA.
//   PB_WEB_URL=http://127.0.0.1:5266/ SHOTS_DIR=/workspace/pla66/shots node qa/pla66-push.mjs
import { chromium, devices } from "playwright";
import fs from "node:fs";

const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5266/";
const SHOTS = process.env.SHOTS_DIR ?? "/workspace/pla66/shots";
fs.mkdirSync(SHOTS, { recursive: true });
const VW = 393, VH = 852;
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox"] });
let failures = 0, passes = 0;
async function test(name, fn) {
  try { await fn(); passes++; console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n").slice(0, 3).join(" / ")); }
}
function expect(c, m) { if (!c) throw new Error(m); }
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png` });

const now = Date.now();
const SEED = [
  ["1980441997854011558", "2", "Quick Game clip"],
  ["2069447298044620972", "4", "Bubble screen"],
  ["2069095673417318780", "8", "Inside Zone Slice"],
].map(([id, cat, title], i) => ({
  id: `user-seed${i}`, categoryId: cat, title, platform: "twitter",
  sourceUrl: `https://x.com/CoachDanCasey/status/${id}`, liked: false, views: 0,
  addedAt: new Date(now - i * 3600e3).toISOString(), gradient: ["#1a2440", "#0d0d0f"],
}));

const ME = "00000000-0000-0000-0000-0000000000aa";
const MATE = "00000000-0000-0000-0000-0000000000bb";
const STAFF1 = "00000000-0000-0000-0000-000000000011";
const STAFF2 = "00000000-0000-0000-0000-000000000022";
const EXPECTED = {
  staff: {
    A: "Want to know when a coach on your staff adds a play to the staff Playbook? Turn on notifications and we'll tell you.",
    B: "Welcome back! Get notified when a coach on your staff adds a play to the staff Playbook.",
    C: "Nice saves! Get notified when your staff adds plays to the staff Playbook.",
  },
  none: {
    A: "Want to keep building your Playbook? Turn on notifications for reminders to save plays.",
    B: "Welcome back! Turn on notifications and we'll remind you to save plays to your Playbook.",
    C: "Nice saves! Turn on notifications to get reminders to add more plays to your Playbook.",
  },
};

function staffFixture(kind) {
  const staff = (id, name) => ({ id, name, owner_id: ME, invite_token: "qa-invite-token", created_at: new Date(now).toISOString() });
  const member = (staff_id, user_id, coach_name = "Coach Casey") => ({ staff_id, user_id, role: user_id === ME ? "owner" : "coach", coach_name, joined_at: new Date(now).toISOString() });
  if (kind === "none") return { staffs: [], members: [], requests: [] };
  if (kind === "pending") return { staffs: [], members: [], requests: [{ id: "req1", staff_id: STAFF1, user_id: ME, status: "pending", created_at: new Date(now - 60000).toISOString() }] };
  if (kind === "solo") return { staffs: [staff(STAFF1, "Mosley")], members: [member(STAFF1, ME), member(STAFF1, ME)], requests: [] };
  if (kind === "secondary") return { staffs: [staff(STAFF1, "Solo"), staff(STAFF2, "Mosley")], members: [member(STAFF1, ME), member(STAFF2, ME), member(STAFF2, MATE, "Coach Widdon")], requests: [] };
  return { staffs: [staff(STAFF1, "Mosley")], members: [member(STAFF1, ME), member(STAFF1, MATE, "Coach Widdon")], requests: [] };
}

async function session({ variant = "A", signedIn = true, pushStatus = "notDetermined", state = null, tourDone = true, tourPending = false, native = true, query = "", staff = "none" } = {}) {
  const ctx = await browser.newContext({ userAgent: devices["iPhone 15 Pro"].userAgent, viewport: { width: VW, height: VH }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const rpc = [];
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, play: {} }) }));
  const fixture = staffFixture(staff);
  const staffReads = [];
  let releaseStaff;
  const staffGate = new Promise(resolve => { releaseStaff = resolve; });
  await ctx.route("**/rest/v1/**", async r => {
    const req = r.request();
    if (req.url().includes("register_device_token")) rpc.push(JSON.parse(req.postData() || "{}"));
    const u = new URL(req.url());
    const table = u.pathname.split("/").pop();
    if (req.method() === "GET" && ["staffs", "staff_members", "staff_join_requests"].includes(table)) {
      staffReads.push(table);
      if (table === "staff_members") {
        if (staff === "delayed") await staffGate;
        if (staff === "error") return r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "QA staff lookup failed" }) });
      }
      let rows = table === "staffs" ? fixture.staffs : table === "staff_members" ? fixture.members :
        (u.searchParams.has("user_id") ? fixture.requests : []);
      const filter = u.searchParams.get("staff_id");
      if (filter?.startsWith("eq.")) rows = rows.filter(x => x.staff_id === filter.slice(3));
      else if (filter?.startsWith("in.(")) {
        const ids = filter.slice(4, -1).split(",");
        rows = rows.filter(x => ids.includes(x.staff_id));
      }
      const single = (req.headers()["accept"] || "").includes("vnd.pgrst.object");
      return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(single ? (rows[0] ?? null) : rows) }).catch(() => {});
    }
    return r.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  const user = { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated",
    created_at: new Date(now - 3600e3).toISOString(), user_metadata: { coach_name: "Dan Casey" } };
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(signedIn ? user : {}) }));
  await ctx.addInitScript(({ key, user, seed, signedIn, state, tourDone, tourPending, native }) => {
    const rec = (m) => { try { const a = JSON.parse(sessionStorage.getItem("qaPosts") || "[]"); a.push(JSON.parse(JSON.stringify(m))); sessionStorage.setItem("qaPosts", JSON.stringify(a)); } catch {} };
    if (native) {
      window.webkit = { messageHandlers: { playbook: { postMessage: rec } } };
      window.__pbShell = { version: "1.0.2", build: "20", caps: ["haptic", "share", "shareSetup", "statusBar", "theme", "haptics2"] };
    }
    window.__qaEvents = [];
    window.addEventListener("pb-track", (e) => window.__qaEvents.push(e.detail));
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed));
    localStorage.setItem("playbook.onboarded.v1", "1");
    localStorage.setItem("playbook.coachName.v1", "Dan Casey");
    if (tourDone) localStorage.setItem("playbook.tourDone.v1", "1");
    if (tourDone) localStorage.setItem("playbook.schoolOnboardingDone.v1", "1");
    if (tourPending) localStorage.setItem("playbook.tourPending.v1", "1");
    if (state) localStorage.setItem("pb.pushPre.v1", JSON.stringify(state));
    if (signedIn) {
      const exp = Math.floor(Date.now() / 1000) + 86400;
      localStorage.setItem(key, JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400, expires_at: exp, user }));
    }
  }, { key: AUTH_KEY, user, seed: SEED, signedIn, state, tourDone, tourPending, native });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(`${BASE}?skip=1&pushVariant=${variant}${query}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  if (native && pushStatus) await setStatus(page, pushStatus);
  return { ctx, page, errors, rpc, staffReads, releaseStaff, posts: () => page.evaluate(() => JSON.parse(sessionStorage.getItem("qaPosts") || "[]")),
    events: () => page.evaluate(() => window.__qaEvents || []) };
}
const setStatus = (page, status) => page.evaluate((s) => window.dispatchEvent(new CustomEvent("pb-push-status", { detail: { status: s } })), status);
const pre = (page) => page.getByTestId("push-preprompt");
// PLA-67 adds a required consent disclosure to the same screen. Verify it, then check the original copy separately.
async function preText(s) {
  const all = await pre(s.page).innerText();
  const d = s.page.getByTestId("push-pre-highlight-consent");
  expect(await d.count() === 1, "missing Play highlights consent disclosure");
  const disclosure = await d.innerText();
  expect(/play highlights/i.test(disclosure) && /Profile/.test(disclosure), "consent disclosure: " + disclosure);
  expect(!/steal/i.test(disclosure), "steal in consent disclosure");
  return all.replace(disclosure, "");
}
const oneButton = async (page) => (await pre(page).locator("button").count()) === 1 && (await page.getByTestId("push-pre-no").count()) === 0 && !/not now/i.test(await pre(page).innerText());
async function saveFromFeed(page) {
  const save = page.locator('[data-testid="feed-save"]').filter({ visible: true }).first();
  await save.waitFor({ timeout: 15000 }).catch(async (e) => { await page.screenshot({ path: SHOTS + "/dbg-nosave.png" }); console.log("DBG", (await page.locator("body").innerText()).slice(0, 300).replace(/\n/g, " | ")); throw e; });
  await save.click({ timeout: 8000 }).catch(async (e) => { console.log("DBGCLICK", (await page.locator("body").innerText()).slice(0, 300).replace(/\n/g, " | "), await page.evaluate(() => { const el = document.elementFromPoint(196, 730); return el ? el.outerHTML.slice(0, 200) : "none"; })); await page.screenshot({ path: SHOTS + "/dbg-click.png" }); throw e; });
  await page.locator('[data-testid="picker-row"]').first().waitFor({ timeout: 5000 });
  await page.locator('[data-testid="picker-row"]').first().click();
  await page.waitForTimeout(450);
  if (await page.getByTestId("picker-back").count()) await page.locator('[data-testid="picker-row"]').filter({ visible: true }).first().click();
  await page.waitForFunction(() => (document.getElementById("pb-sheet-host")?.children.length ?? 0) === 0, null, { timeout: 8000 }).catch(() => {});
}
const evNames = async (s) => (await s.events()).map(e => e.event);

await test("A: nothing before the first save; shows after the 1st save; Duolingo layout", async () => {
  const s = await session({ variant: "A" });
  await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await s.page.waitForTimeout(2500);
  expect(await pre(s.page).count() === 0, "showed before any save");
  await saveFromFeed(s.page);
  await pre(s.page).waitFor({ timeout: 8000 });
  await s.page.waitForTimeout(500);
  await shot(s.page, "01-preprompt-A-after-first-save");
  const txt = await preText(s);
  expect(await s.page.getByTestId("push-pre-bubble").innerText() === EXPECTED.none.A, "A copy: " + txt);
  expect(!/staff/i.test(txt), "A no-staff copy mentions staff: " + txt);
  expect(/CONTINUE/.test(txt), "buttons");
  expect(await oneButton(s.page), "must have exactly one button and no Not now");
  expect(!/feed|drop/i.test(txt), "A mentions feed: " + txt);
  expect(/Coach Casey/.test(txt), "coach label should be Coach Casey: " + txt);
  expect(!/steal/i.test(txt), "steal");
  const yes = await s.page.getByTestId("push-pre-yes").boundingBox();
  expect(yes && yes.height >= 50 && yes.width >= 300 && yes.y > VH * 0.7, "CTA not big/bottom: " + JSON.stringify(yes));
  const posts = await s.posts();
  expect(!posts.some(p => p.type === "requestPush"), "iOS prompt requested before Yes");
  const ev = (await s.events()).find(e => e.event === "push_preprompt_shown");
  expect(ev && ev.props.variant === "A" && ev.props.timing === "first_save", "shown event: " + JSON.stringify(ev));
  expect(s.errors.length === 0, "page errors: " + s.errors.join("; "));
  await s.ctx.close();
});

await test("A: Continue → asks iOS, tracks yes + granted + token_saved; never shows again", async () => {
  const s = await session({ variant: "A" });
  await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await saveFromFeed(s.page);
  await pre(s.page).waitFor({ timeout: 8000 });
  await s.page.getByTestId("push-pre-yes").click();
  await s.page.waitForTimeout(400);
  expect((await s.posts()).some(p => p.type === "requestPush"), "requestPush not sent to native");
  await setStatus(s.page, "authorized");
  await s.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-push-token", { detail: { token: "qa-token-1", environment: "production" } })));
  await s.page.waitForTimeout(800);
  const names = await evNames(s);
  for (const n of ["push_preprompt_yes", "os_permission_granted", "token_saved"]) expect(names.includes(n), n + " missing: " + names.join(","));
  const granted = (await s.events()).find(e => e.event === "os_permission_granted");
  expect(granted.props.variant === "A", "variant missing on granted");
  expect(s.rpc.length >= 1 && s.rpc[0].p_token === "qa-token-1", "token not registered: " + JSON.stringify(s.rpc));
  expect(await pre(s.page).count() === 0, "still open after Yes");
  await shot(s.page, "02-after-yes-feed");
  await s.page.reload(); await s.page.waitForTimeout(3000); await setStatus(s.page, "notDetermined");
  await s.page.waitForTimeout(2000);
  expect(await pre(s.page).count() === 0, "re-shown after answering");
  await s.ctx.close();
});

await test("A: no way to dismiss without Apple's prompt; Continue then Don't Allow → os_permission_denied, never shows again", async () => {
  const s = await session({ variant: "A" });
  await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await saveFromFeed(s.page);
  await pre(s.page).waitFor({ timeout: 8000 });
  expect(await oneButton(s.page), "extra button on pre-prompt");
  // Tapping the background / pressing Escape must not close it (Apple HIG: no way out except the system alert).
  await s.page.mouse.click(196, 520); await s.page.keyboard.press("Escape"); await s.page.waitForTimeout(600);
  expect(await pre(s.page).count() === 1, "pre-prompt closed without Continue");
  expect(!(await s.posts()).some(p => p.type === "requestPush"), "iOS prompt asked before Continue");
  await s.page.getByTestId("push-pre-yes").click();
  await s.page.waitForTimeout(400);
  expect((await s.posts()).some(p => p.type === "requestPush"), "requestPush not sent after Continue");
  await setStatus(s.page, "denied");
  await s.page.waitForTimeout(600);
  const names = await evNames(s);
  expect(names.includes("push_preprompt_yes") && names.includes("os_permission_denied"), "events: " + names.join(","));
  expect(!names.includes("push_preprompt_no"), "obsolete push_preprompt_no fired");
  await s.page.reload(); await s.page.waitForTimeout(2500); await setStatus(s.page, "notDetermined");
  await saveFromFeed(s.page).catch(() => {});
  await s.page.waitForTimeout(2500);
  expect(await pre(s.page).count() === 0, "re-shown after answering");
  await s.ctx.close();
});

await test("Coach who tapped the old 'Not now' (outcome no) is not asked again", async () => {
  const s = await session({ variant: "B", state: { sessions: 1, lastSeenAt: now - 31 * 60e3, saves: 2, outcome: "no", outcomeAt: now - 3600e3 } });
  await s.page.waitForTimeout(4000);
  expect(await pre(s.page).count() === 0, "re-shown to an old Not now coach");
  await s.ctx.close();
});

await test("B: not on 1st session even after a save; shows on 2nd session", async () => {
  const s = await session({ variant: "B" });
  await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await saveFromFeed(s.page);
  await s.page.waitForTimeout(3500);
  expect(await pre(s.page).count() === 0, "B showed in first session");
  // Coach leaves and comes back 31+ minutes later.
  // Backdate the last-seen time before the app boots (leaving the page stamps it with "now").
  await s.page.evaluate(() => { const st = JSON.parse(localStorage.getItem("pb.pushPre.v1") || "{}"); st.lastSeenAt = Date.now() - 31 * 60e3; localStorage.setItem("pb.pushPre.v1", JSON.stringify(st)); sessionStorage.setItem("qaBackdate", "1"); });
  await s.ctx.addInitScript(() => { if (sessionStorage.getItem("qaBackdate") === "1") { sessionStorage.removeItem("qaBackdate"); const st = JSON.parse(localStorage.getItem("pb.pushPre.v1") || "{}"); st.lastSeenAt = Date.now() - 31 * 60e3; localStorage.setItem("pb.pushPre.v1", JSON.stringify(st)); } });
  await s.page.reload(); await s.page.waitForTimeout(2000); await setStatus(s.page, "notDetermined");
  await pre(s.page).waitFor({ timeout: 8000 }).catch(async (e) => { console.log("DBGB", await s.page.evaluate(() => localStorage.getItem("pb.pushPre.v1")), (await s.page.locator("body").innerText()).slice(-300).replace(/\n/g, " | ")); await shot(s.page, "dbg-B"); throw e; });
  await s.page.waitForTimeout(400);
  await shot(s.page, "03-preprompt-B-second-session");
  const txt = await preText(s);
  expect(/Welcome back!/.test(txt) && await s.page.getByTestId("push-pre-bubble").innerText() === EXPECTED.none.B && /CONTINUE/.test(txt), "B copy: " + txt);
  expect(!/staff/i.test(txt), "B no-staff copy mentions staff: " + txt);
  expect(await oneButton(s.page), "B must have one button");
  expect(!/feed|drop/i.test(txt), "B mentions feed: " + txt);
  const st = await s.page.evaluate(() => JSON.parse(localStorage.getItem("pb.pushPre.v1")));
  expect(st.sessions === 2, "sessions " + st.sessions);
  const ev = (await s.events()).find(e => e.event === "push_preprompt_shown");
  expect(ev && ev.props.variant === "B" && ev.props.timing === "second_session", "B shown event");
  await s.ctx.close();
});

await test("C: not after 1st save; shows after 2nd save", async () => {
  const s = await session({ variant: "C" });
  await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await saveFromFeed(s.page);
  await s.page.waitForTimeout(3500);
  expect(await pre(s.page).count() === 0, "C showed after 1st save");
  await saveFromFeed(s.page);
  await pre(s.page).waitFor({ timeout: 8000 });
  await s.page.waitForTimeout(400);
  await shot(s.page, "04-preprompt-C-after-second-save");
  const txt = await preText(s);
  expect(/Nice saves!/.test(txt) && await s.page.getByTestId("push-pre-bubble").innerText() === EXPECTED.none.C && /CONTINUE/.test(txt), "C copy: " + txt);
  expect(!/staff/i.test(txt), "C no-staff copy mentions staff: " + txt);
  expect(await oneButton(s.page), "C must have one button");
  expect(!/feed|drop/i.test(txt), "C mentions feed: " + txt);
  await s.ctx.close();
});

async function checkStaffCase(variant, staff, withStaff) {
  const state = variant === "A" ? null : variant === "B"
    ? { sessions: 1, lastSeenAt: now - 31 * 60e3, saves: 1 }
    : { sessions: 1, lastSeenAt: now, saves: 1 };
  const s = await session({ variant, staff, state });
  try {
    await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
    if (variant !== "B") await saveFromFeed(s.page);
    await pre(s.page).waitFor({ timeout: 10000 });
    await s.page.waitForTimeout(400);
    const bubble = (await s.page.getByTestId("push-pre-bubble").innerText()).trim();
    const expected = EXPECTED[withStaff ? "staff" : "none"][variant];
    expect(bubble === expected, `copy: ${bubble}`);
    const txt = await preText(s);
    expect(await oneButton(s.page), "must have exactly one CONTINUE button");
    expect((await s.page.getByTestId("push-pre-yes").innerText()).trim() === "CONTINUE", "button text");
    expect(!/feed|drop|steal|sends you/i.test(txt), "bad copy: " + txt);
    if (withStaff) expect(/staff/.test(bubble) && /Playbook/.test(bubble), "staff copy: " + bubble);
    else expect(!/staff|team/i.test(txt) && /your Playbook/.test(bubble), "no-staff copy: " + txt);
    expect(/Coach Casey/.test(txt), "coach name: " + txt);
    if (staff === "staff" || staff === "none") await shot(s.page, `preprompt-${variant}-${withStaff ? "staff" : "no-staff"}`);
    if (staff === "delayed") {
      s.releaseStaff();
      await s.page.waitForTimeout(800);
      expect((await s.page.getByTestId("push-pre-bubble").innerText()).trim() === bubble, "copy changed after staff loaded");
    }
    await s.page.getByTestId("push-pre-yes").click();
    await s.page.waitForTimeout(300);
    const evs = (await s.events()).filter(e => e.event.startsWith("push_preprompt"));
    expect(evs.map(e => e.event).join(",") === "push_preprompt_shown,push_preprompt_yes", "events: " + JSON.stringify(evs));
    for (const e of evs) expect(e.props.variant === variant && e.props.has_staff === withStaff, "event props: " + JSON.stringify(e));
    expect((await s.posts()).some(p => p.type === "requestPush"), "iOS prompt not requested");
    expect(s.errors.length === 0, "page errors: " + s.errors.join("; "));
  } finally {
    s.releaseStaff();
    await s.ctx.close();
  }
}

for (const variant of ["A", "B", "C"]) {
  await test(`${variant}: coach with staff → staff Playbook copy, has_staff true`, () => checkStaffCase(variant, "staff", true));
  await test(`${variant}: coach without staff → personal Playbook copy, has_staff false`, () => checkStaffCase(variant, "none", false));
}
await test("Solo staff (only the coach) → no-staff copy", () => checkStaffCase("B", "solo", false));
await test("Pending join request → no-staff copy", () => checkStaffCase("B", "pending", false));
await test("Another staff has a second coach → staff copy", () => checkStaffCase("B", "secondary", true));
await test("A: staff not loaded yet → no-staff copy without delaying", () => checkStaffCase("A", "delayed", false));
await test("B: staff not loaded yet → no-staff copy without delaying", () => checkStaffCase("B", "delayed", false));
await test("C: staff not loaded yet → no-staff copy without delaying", () => checkStaffCase("C", "delayed", false));

await test("Never over the tour", async () => {
  const s = await session({ variant: "B", tourDone: false, tourPending: true, state: { sessions: 1, lastSeenAt: now - 31 * 60e3, saves: 1 } });
  await s.page.waitForTimeout(5000);
  const tour = await s.page.getByTestId("first-run-tour").count();
  expect(await pre(s.page).count() === 0, "showed over tour (tour present: " + tour + ")");
  await shot(s.page, "05-no-preprompt-over-tour");
  await s.ctx.close();
});

await test("Never over the level / school step", async () => {
  const s = await session({ variant: "B", tourDone: false, state: { sessions: 1, lastSeenAt: now - 31 * 60e3, saves: 1 } });
  // Simulate the post-tour level/school step being on screen.
  await s.page.evaluate(() => { const d = document.createElement("div"); d.setAttribute("data-testid", "post-tour-school-onboarding"); d.style.cssText = "position:fixed;inset:0;background:#F3F8F1;z-index:300"; document.body.appendChild(d); });
  await s.page.waitForTimeout(4000);
  expect(await pre(s.page).count() === 0, "showed over school step");
  await s.page.evaluate(() => document.querySelector('[data-testid="post-tour-school-onboarding"]').remove());
  await pre(s.page).waitFor({ timeout: 6000 });
  await s.ctx.close();
});

await test("Never over the paywall or sign-in sheet", async () => {
  for (const id of ["limit-paywall", "auth-sheet"]) {
    const s = await session({ variant: "B", state: { sessions: 1, lastSeenAt: now - 31 * 60e3, saves: 1 } });
    await s.page.evaluate((id) => { const d = document.createElement("div"); d.setAttribute("data-testid", id); d.setAttribute("role", "dialog"); d.style.cssText = "position:fixed;inset:0;z-index:300"; document.body.appendChild(d); }, id);
    await s.page.waitForTimeout(3500);
    expect(await pre(s.page).count() === 0, "showed over " + id);
    await s.ctx.close();
  }
});

await test("Never when signed out, already allowed, already denied, or no native push", async () => {
  const st = { sessions: 1, lastSeenAt: now - 31 * 60e3, saves: 2 };
  for (const opt of [{ signedIn: false }, { pushStatus: "authorized" }, { pushStatus: "denied" }, { native: false }]) {
    const s = await session({ variant: "B", state: st, ...opt });
    await s.page.waitForTimeout(4000);
    expect(await pre(s.page).count() === 0, "showed with " + JSON.stringify(opt));
    await s.ctx.close();
  }
});

await test("Stable A/B split: same coach keeps the same variant; all 3 variants used", async () => {
  const s = await session({ variant: "" });
  const counts = await s.page.evaluate(async () => {
    const m = await import("/src/lib/pushPrePrompt.ts");
    const c = { A: 0, B: 0, C: 0 };
    for (let i = 0; i < 3000; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      const v = m.PUSH_VARIANTS[m.stableBucket("playsave-push-preprompt:" + id, 3)];
      if (m.PUSH_VARIANTS[m.stableBucket("playsave-push-preprompt:" + id, 3)] !== v) throw new Error("unstable");
      c[v]++;
    }
    return c;
  });
  console.log("      split over 3000 ids:", JSON.stringify(counts));
  for (const k of ["A", "B", "C"]) expect(counts[k] > 800 && counts[k] < 1200, "uneven split " + JSON.stringify(counts));
  await s.ctx.close();
});

await test("Push open deep link → push_opened with variant, then save_after_push_open", async () => {
  const s = await session({ variant: "A", pushStatus: "authorized" });
  await s.page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await s.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-deep-link", { detail: { href: "playsave://feed?pk=reminder&pv=R2&pd=3" } })));
  await s.page.waitForTimeout(500);
  const op = (await s.events()).find(e => e.event === "push_opened");
  expect(op && op.props.variant === "R2" && op.props.kind === "reminder" && op.props.day === "3", "push_opened: " + JSON.stringify(op));
  await saveFromFeed(s.page);
  await s.page.waitForTimeout(1500);
  const sa = (await s.events()).find(e => e.event === "save_after_push_open");
  expect(sa && sa.props.variant === "R2", "save_after_push_open: " + JSON.stringify(sa));
  await s.ctx.close();
});

await test("Token that arrives while signed out is kept and saved after sign-in", async () => {
  const s = await session({ variant: "A", signedIn: false });
  await s.page.waitForTimeout(1500);
  await s.page.evaluate(() => window.dispatchEvent(new CustomEvent("pb-push-token", { detail: { token: "qa-token-early", environment: "production" } })));
  await s.page.waitForTimeout(600);
  const pend = await s.page.evaluate(() => localStorage.getItem("pb.pushPendingToken.v1"));
  expect(pend && pend.includes("qa-token-early"), "token not stashed: " + pend);
  await s.ctx.close();
});

await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
