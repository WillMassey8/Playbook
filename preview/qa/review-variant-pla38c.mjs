// PLA-38c: review prompt A/B variants — split, stickiness, copy, 3-save trigger, variant on events.
import { chromium } from "playwright";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5199/";
const SHOTS = process.env.SHOTS_DIR ?? "/workspace/pla38b-qa/shots";
const b = await chromium.launch({ executablePath: "/opt/google/chrome/chrome" });
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) fails++; };

// 1. Even split over many synthetic device ids (same hash as the app).
function fnv1a(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; }
const V = ["loving_2_saves", "enjoying_coach", "loving_3_saves"];
const counts = { loving_2_saves: 0, enjoying_coach: 0, loving_3_saves: 0 };
for (let i = 0; i < 30000; i++) counts[V[fnv1a("playsave-review-prompt-ab:" + crypto.randomUUID()) % 3]]++;
console.log("      split over 30k ids:", JSON.stringify(counts));
ok(Object.values(counts).every(c => Math.abs(c / 30000 - 1 / 3) < 0.015), "split is even (each within 1.5 pts of 33.3%)");

const now = Date.now();
async function ctxWith() {
  const ctx = await b.newContext({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
  await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, play: {} }) }));
  await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  const user = { id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated", created_at: new Date(now - 3600e3).toISOString() };
  await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(user) }));
  await ctx.addInitScript(({ user, now }) => {
    if (sessionStorage.getItem("seeded")) return; sessionStorage.setItem("seeded", "1");
    localStorage.setItem("playbook.onboarded.v1", "1"); localStorage.setItem("playbook.tourDone.v1", "1");
    localStorage.setItem("playbook.schoolOnboardingDone.v1", "1"); localStorage.setItem("playbook.coachName.v1", "Dan");
    // session 2 on this load (stored 1 → cold open increments), 1 save already, tour long ago
    localStorage.setItem("pb.reviewGate.v1", JSON.stringify({ sessions: 1, lastSeenAt: now, hiddenAt: null, firstOpenAt: now - 3600e3, saves: 1, tourDoneAt: 0, tourSession: 0 }));
    const exp = Math.floor(Date.now() / 1000) + 86400;
    localStorage.setItem("sb-riwjijzjqfdsfocnzria-auth-token", JSON.stringify({ access_token: "qa.local.token", refresh_token: "qa", token_type: "bearer", expires_in: 86400, expires_at: exp, user }));
  }, { user, now });
  return ctx;
}
async function save(page) {
  await page.locator('[data-testid="feed-save"]').filter({ visible: true }).first().click();
  await page.locator('[data-testid="picker-row"]').first().waitFor({ timeout: 5000 });
  await page.locator('[data-testid="picker-row"]').first().click();
  await page.waitForTimeout(450);
  if (await page.getByTestId("picker-back").count()) await page.locator('[data-testid="picker-row"]').filter({ visible: true }).first().click();
}
async function open(page, q = "") {
  await page.goto(BASE + "?skip=1" + q, { waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 25000 });
  await page.waitForTimeout(800);
  await page.evaluate(() => { window.__ev = []; window.addEventListener("pb-track", e => window.__ev.push(e.detail)); });
}
const events = (page) => page.evaluate(() => window.__ev.filter(e => /^review_/.test(e.event)));

// 2. Stickiness without override: reload keeps the same variant.
{
  const ctx = await ctxWith(); const p = await ctx.newPage();
  await open(p);
  const v1 = await p.evaluate(() => localStorage.getItem("pb.reviewVariant.v1"));
  await p.reload(); await p.waitForTimeout(2500);
  const v2 = await p.evaluate(() => localStorage.getItem("pb.reviewVariant.v1"));
  await p.reload(); await p.waitForTimeout(2500);
  const v3 = await p.evaluate(() => localStorage.getItem("pb.reviewVariant.v1"));
  ok(V.includes(v1) && v1 === v2 && v2 === v3, `variant sticks per device across reloads (${v1}, ${v2}, ${v3})`);
  await ctx.close();
}

// 3. Each variant: copy + trigger + variant on every funnel event.
for (const v of V) {
  const ctx = await ctxWith(); const p = await ctx.newPage();
  await open(p, "&review_variant=" + v);
  await save(p); // 2nd save total
  if (v === "loving_3_saves") {
    await p.waitForTimeout(8000);
    ok(await p.getByTestId("review-prompt").count() === 0, "loving_3_saves: no prompt at 2 saves");
    await p.evaluate(() => { let el = document.querySelector('[data-testid=feed-card-active]'); while (el) { const s = getComputedStyle(el); if ((s.overflowY === 'scroll' || s.overflowY === 'auto') && el.scrollHeight > el.clientHeight + 4) { el.scrollBy({ top: el.clientHeight, behavior: 'smooth' }); return; } el = el.parentElement; } });
    await p.waitForTimeout(900);
    await save(p); // 3rd save
  }
  await p.getByTestId("review-prompt").waitFor({ timeout: 10000 });
  await p.waitForTimeout(700);
  const title = await p.getByTestId("review-title").innerText();
  const yes = await p.getByTestId("review-yes").innerText();
  const dv = await p.getByTestId("review-prompt").getAttribute("data-variant");
  const reason = await p.getByTestId("review-prompt").getAttribute("data-gate-reason");
  await p.screenshot({ path: `${SHOTS}/variant-${v}.png` });
  const expTitle = v === "enjoying_coach" ? "Enjoying PlaySave, Coach?" : "Loving PlaySave?";
  const expYes = v === "enjoying_coach" ? "YES, LOVE IT!" : "YES, I LOVE IT!";
  ok(dv === v && title === expTitle && yes.trim() === expYes, `${v}: shows "${title}" / "${yes.trim()}" (${reason})`);
  if (v === "loving_3_saves") ok(/session2_plus_3_saves;session=2;saves=3/.test(reason || ""), "loving_3_saves: gate reason " + reason);
  // funnel: No → feedback → submit
  await p.getByTestId("review-no").click(); await p.waitForTimeout(500);
  await p.locator('[data-testid="review-reason"]').first().click();
  await p.getByTestId("review-submit").click(); await p.waitForTimeout(600);
  const ev = await events(p);
  const names = ev.map(e => e.event + ":" + (e.props && e.props.variant));
  console.log("      events:", names.join(", "));
  ok(ev.some(e => e.event === "review_prompt_shown") && ev.some(e => e.event === "review_prompt_no") && ev.some(e => e.event === "review_feedback_submitted") && ev.every(e => e.props && e.props.variant === v), `${v}: every review event carries variant=${v}`);
  await ctx.close();

  // Yes path → native/store request event carries variant
  const ctx2 = await ctxWith(); const p2 = await ctx2.newPage();
  await open(p2, "&review_variant=" + v);
  await save(p2);
  if (v === "loving_3_saves") {
    await p2.waitForTimeout(7000);
    await p2.evaluate(() => { let el = document.querySelector('[data-testid=feed-card-active]'); while (el) { const s = getComputedStyle(el); if ((s.overflowY === 'scroll' || s.overflowY === 'auto') && el.scrollHeight > el.clientHeight + 4) { el.scrollBy({ top: el.clientHeight, behavior: 'smooth' }); return; } el = el.parentElement; } });
    await p2.waitForTimeout(900);
    await save(p2);
  }
  await p2.getByTestId("review-prompt").waitFor({ timeout: 10000 }); await p2.waitForTimeout(600);
  await p2.getByTestId("review-yes").click(); await p2.waitForTimeout(1500);
  const ev2 = await events(p2);
  console.log("      yes events:", ev2.map(e => e.event + ":" + (e.props && e.props.variant)).join(", "));
  ok(ev2.some(e => e.event === "review_prompt_yes" && e.props.variant === v), `${v}: review_prompt_yes carries variant`);
  // store link may navigate away; check the event if still on page
  await ctx2.close();

  // dismiss carries variant
  const ctx3 = await ctxWith(); const p3 = await ctx3.newPage();
  await open(p3, "&review_variant=" + v);
  await save(p3);
  if (v === "loving_3_saves") {
    await p3.waitForTimeout(7000);
    await p3.evaluate(() => { let el = document.querySelector('[data-testid=feed-card-active]'); while (el) { const s = getComputedStyle(el); if ((s.overflowY === 'scroll' || s.overflowY === 'auto') && el.scrollHeight > el.clientHeight + 4) { el.scrollBy({ top: el.clientHeight, behavior: 'smooth' }); return; } el = el.parentElement; } });
    await p3.waitForTimeout(900);
    await save(p3);
  }
  await p3.getByTestId("review-prompt").waitFor({ timeout: 10000 }); await p3.waitForTimeout(600);
  await p3.getByTestId("review-scrim").click({ position: { x: 200, y: 100 } }); await p3.waitForTimeout(800);
  const ev3 = await events(p3);
  ok(ev3.some(e => e.event === "review_prompt_dismissed" && e.props.variant === v), `${v}: review_prompt_dismissed carries variant`);
  await ctx3.close();
}
await b.close();
console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
