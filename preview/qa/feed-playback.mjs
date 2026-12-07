// Feed playback checks: autoplay after a fresh sign-in, autoplay after
// scrolling, the failed-clip state (never an endless spinner), iOS
// "autoplay blocked" (Low Power Mode) → Tap to play, and hold-for-2x on the
// feed and in the clip viewer. Real Supabase sign-in through the UI, real
// shared feed, X clips through the dev relay. The native bridge is stubbed.
//
//   npx vite --host 127.0.0.1 --port 5196 &
//   QA_LOGIN='email:password' PB_WEB_URL=http://127.0.0.1:5196/ node qa/feed-playback.mjs
//   SHOTS_DIR=/tmp/shots VIDEO_DIR=/tmp/vid   → screenshots / screen recordings
import { webkit, devices } from "playwright";

const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5196/";
const QA = process.env.QA_LOGIN;
if (!QA) { console.error("Set QA_LOGIN=email:password for a throwaway test user"); process.exit(2); }
const [EMAIL, PASSWORD] = [QA.slice(0, QA.indexOf(":")), QA.slice(QA.indexOf(":") + 1)];
const SHOTS = process.env.SHOTS_DIR;
const VIDEO = process.env.VIDEO_DIR;
const browser = await webkit.launch();
let failures = 0;
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
async function test(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  try { await fn(); console.log("PASS  " + name); }
  catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); }
}
function expect(cond, msg) { if (!cond) throw new Error(msg); }
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

const now = Date.now();
const SEED = [
  ["1980441997854011558", "2", "Quick Game clip", "Quick Game"],
  ["2069447298044620972", "4", "Bubble screen", "Screen Game"],
].map(([id, cat, title, saved], i) => ({
  id: `user-seed${i}`, categoryId: cat, title, platform: "twitter",
  sourceUrl: `https://x.com/CoachDanCasey/status/${id}`, savedAt: saved, liked: false, views: 0,
  addedAt: new Date(now - i * 3600e3).toISOString(), gradient: ["#1a2440", "#0d0d0f"],
}));

/** Fresh context → landing → Sign In → email form → Continue. */
async function freshLogin({ seed = false, blockAutoplay = false, breakVideo = false, record = false } = {}) {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"],
    ...(record && VIDEO ? { recordVideo: { dir: VIDEO, size: { width: 393, height: 852 } } } : {}) });
  await ctx.addInitScript(({ seed, seedPlays, blockAutoplay }) => {
    window.__posts = [];
    window.webkit = { messageHandlers: { playbook: { postMessage: m => window.__posts.push(JSON.parse(JSON.stringify(m))) } } };
    window.__pbShell = { version: "1.0.1", build: "11", caps: ["haptic", "share", "statusBar", "theme", "openURL"] };
    if (seed && !sessionStorage.getItem("seeded")) {
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seedPlays));
    }
    localStorage.setItem("playbook.onboarded.v1", "1");
    if (blockAutoplay) {
      // iOS Low Power Mode: video.play() outside a user gesture → NotAllowedError.
      let inGesture = false;
      for (const t of ["click", "touchend", "pointerup"]) {
        window.addEventListener(t, () => { inGesture = true; setTimeout(() => { inGesture = false; }, 0); }, true);
      }
      const realPlay = HTMLMediaElement.prototype.play;
      window.__blockedPlays = 0;
      HTMLMediaElement.prototype.play = function () {
        if (!inGesture && this.dataset.pbLpmOk !== "1") {
          window.__blockedPlays++;
          return Promise.reject(new DOMException("The request is not allowed by the user agent", "NotAllowedError"));
        }
        this.dataset.pbLpmOk = "1";   // WebKit lifts the restriction for this element
        return realPlay.call(this);
      };
    }
  }, { seed, seedPlays: SEED, blockAutoplay });
  if (breakVideo) {
    await ctx.route(/\/tw-video|video\.twimg\.com|\.mp4(\?|$)/, r => r.abort("failed"));
  }
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.getByText("Sign In", { exact: true }).click({ timeout: 25000 });
  await page.getByText("Sign in with email").first().click();
  await page.fill('input[type="email"]', EMAIL);
  await page.fill('input[type="password"]', PASSWORD);
  await page.getByText("Continue", { exact: true }).click();
  const t0 = Date.now();
  await page.locator('button[aria-label="Playbook"]').waitFor({ timeout: 30000 });
  return { ctx, page, t0, errors };
}

/** ms until the on-screen clip is really playing (time advancing), or -1. */
async function timeToPlaying(page, timeout = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const ok = await page.evaluate(() => {
      const v = document.querySelector('[data-testid="clip-video-active"]');
      return !!v && !v.paused && v.currentTime > 0.15 && v.readyState >= 2 && getComputedStyle(v).opacity === "1";
    });
    if (ok) return Date.now() - t0;
    await page.waitForTimeout(100);
  }
  return -1;
}
const activeState = page => page.evaluate(() => {
  const v = document.querySelector('[data-testid="clip-video-active"]');
  const spin = [...document.querySelectorAll("div")].filter(d => d.style.animation?.includes("spin") && d.offsetParent).length;
  return { has: !!v, paused: v?.paused, t: v?.currentTime ?? 0, rate: v?.playbackRate,
    pill: !!document.querySelector('[data-testid="speed-pill"]'),
    failed: !!document.querySelector('[data-testid="clip-failed"]'),
    tapToPlay: !!document.querySelector('[data-testid="clip-tap-to-play"]'), spin };
});
async function scrollFeed(page, idx) {
  await page.evaluate(i => {
    const el = [...document.querySelectorAll("div")].find(d => d.style.scrollSnapType?.startsWith("y"));
    el.scrollTo({ top: i * el.clientHeight });
  }, idx);
}
async function hold(page, fx, fy, ms) {
  const vp = page.viewportSize();
  await page.mouse.move(vp.width * fx, vp.height * fy);
  await page.mouse.down();
  await page.waitForTimeout(ms);
}

// ── 1. Fresh sign-in → first clip autoplays ────────────────────────────────
await test("fresh sign-in: first feed clip autoplays within ~2.5 s of the feed appearing", async () => {
  const { ctx, page, errors } = await freshLogin();
  const ms = await timeToPlaying(page, 15000);
  await shot(page, "fp-01-first-clip");
  console.log(`      first clip playing after ${ms} ms`);
  expect(ms >= 0, "first clip never started playing: " + JSON.stringify(await activeState(page)));
  expect(ms < 2500, `first clip took ${ms} ms`);
  expect(!errors.length, "page errors: " + errors.join("; "));
  await ctx.close();
});

// ── 2. Scroll → each next clip autoplays ───────────────────────────────────
await test("scrolling: the next three X clips autoplay (or fail visibly, never spin)", async () => {
  const { ctx, page } = await freshLogin();
  await timeToPlaying(page, 15000);
  const results = [];
  for (let i = 1; i <= 3; i++) {
    await scrollFeed(page, i);
    await page.waitForTimeout(400);
    const hasVideo = await page.evaluate(() => !!document.querySelector('[data-testid="clip-video-active"]'));
    if (!hasVideo) { results.push(`#${i}:embed`); continue; }
    const ms = await timeToPlaying(page, 14000);
    const st = await activeState(page);
    results.push(`#${i}:${ms}ms${st.failed ? ":failed-ui" : ""}`);
    expect(ms >= 0 || st.failed || st.tapToPlay, `clip ${i} neither played nor showed an error: ${JSON.stringify(st)}`);
  }
  await shot(page, "fp-02-after-scroll");
  console.log("      " + results.join("  "));
  await ctx.close();
});

// ── 3. Broken network → Try again / Next, not an endless spinner ───────────
await test("failed clip: shows 'This clip didn't load' with Try again / Next clip (no endless spinner)", async () => {
  const { ctx, page } = await freshLogin({ seed: true, breakVideo: true });
  const t0 = Date.now();
  await page.locator('[data-testid="clip-failed"]').waitFor({ timeout: 16000 });
  const ms = Date.now() - t0;
  console.log(`      failed state after ${ms} ms`);
  const st = await activeState(page);
  expect(st.spin === 0, "spinner still showing under the error");
  expect(await page.locator('[data-testid="clip-retry"]').isVisible(), "no Try again");
  expect(await page.locator('[data-testid="clip-next"]').isVisible(), "no Next clip");
  await shot(page, "fp-03-failed");
  // Network back → Try again plays it.
  await ctx.unrouteAll({ behavior: "ignoreErrors" });
  await page.locator('[data-testid="clip-retry"]').click();
  const ms2 = await timeToPlaying(page, 12000);
  expect(ms2 >= 0, "Try again did not recover the clip");
  await ctx.close();
});

await test("failed clip: Next clip moves to the next play", async () => {
  const { ctx, page } = await freshLogin({ seed: true, breakVideo: true });
  await page.locator('[data-testid="clip-failed"]').waitFor({ timeout: 16000 });
  await page.waitForTimeout(2500);   // let the signed-in feed finish loading
  await page.locator('[data-testid="clip-failed"]').waitFor({ timeout: 16000 });
  const before = await page.evaluate(() => [...document.querySelectorAll("div")].find(d => d.style.scrollSnapType?.startsWith("y")).scrollTop);
  await page.locator('[data-testid="clip-next"]').click();
  await page.waitForTimeout(1200);
  const after = await page.evaluate(() => [...document.querySelectorAll("div")].find(d => d.style.scrollSnapType?.startsWith("y")).scrollTop);
  expect(after > before + 100, `did not scroll (${before} → ${after})`);
  await ctx.close();
});

// ── 4. iOS refused autoplay (Low Power Mode) → Tap to play ─────────────────
await test("autoplay blocked (Low Power Mode): 'Tap to play' instead of a spinner, tap starts it", async () => {
  const { ctx, page } = await freshLogin({ seed: true, blockAutoplay: true });
  await page.locator('[data-testid="clip-tap-to-play"]').waitFor({ timeout: 8000 });
  const st = await activeState(page);
  expect(st.spin === 0, "spinner showing with Tap to play");
  await shot(page, "fp-04-tap-to-play");
  await page.locator('[data-testid="clip-tap-to-play"]').click();
  const ms = await timeToPlaying(page, 8000);
  expect(ms >= 0, "tap did not start the clip");
  const st2 = await activeState(page);
  expect(!st2.paused, "tap to play left the clip paused (pause toggle fired)");
  // Any later tap/swipe also unlocks the neighbours: next clip plays.
  // A swipe ends with touchend (a user gesture): the next clip starts, or at
  // worst shows Tap to play — never a spinner.
  await scrollFeed(page, 1);
  await page.evaluate(() => document.body.dispatchEvent(new Event("touchend", { bubbles: true })));
  await page.waitForTimeout(1500);
  const st3 = await activeState(page);
  expect(st3.has && (!st3.paused || st3.tapToPlay) && st3.spin === 0, "next clip stuck: " + JSON.stringify(st3));
  // Instagram / Facebook / TikTok cards: the platform's own player is shown
  // and tappable (nothing can autoplay), never a hidden frame + spinner.
  let embed = null;
  for (let i = 2; i < 14 && !embed; i++) {
    await scrollFeed(page, i); await page.waitForTimeout(700);
    embed = await page.evaluate(() => {
      const f = document.querySelector("iframe");
      if (!f) return null;
      const spin = [...document.querySelectorAll("div")].filter(d => d.style.animation?.includes("spin") && d.offsetParent).length;
      return { src: f.src.slice(0, 40), opacity: getComputedStyle(f).opacity, pe: getComputedStyle(f).pointerEvents, spin };
    });
  }
  if (embed) {
    await page.waitForTimeout(1200);
    console.log("      embed in Low Power Mode: " + JSON.stringify(embed));
    expect(embed.opacity === "1" && embed.pe === "auto" && embed.spin === 0, "embed hidden or spinning: " + JSON.stringify(embed));
    await shot(page, "fp-04b-embed-low-power");
  }
  await ctx.close();
});

// ── 5. Hold for 2x on the feed ─────────────────────────────────────────────
await test("feed: hold the right side → 2x + pill + haptic; release → 1x, still playing", async () => {
  const { ctx, page } = await freshLogin({ seed: true, record: true });
  expect(await timeToPlaying(page, 12000) >= 0, "clip not playing");
  await page.waitForTimeout(600);
  await hold(page, 0.86, 0.22, 750);
  const st = await activeState(page);
  await shot(page, "fp-05-hold-2x");
  expect(st.rate === 2, `rate while holding = ${st.rate}`);
  expect(st.pill, "no 2x pill");
  const chrome = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="feed-save"], [data-testid="feed-saved-pill"]').parentElement).opacity);
  expect(chrome === "0", "buttons/caption not hidden while 2x");
  const posts = await page.evaluate(() => window.__posts);
  expect(posts.some(p => p.type === "haptic" && p.style === "light"), "no haptic on 2x");
  const t1 = (await activeState(page)).t;
  await page.waitForTimeout(1000);
  const t2 = (await activeState(page)).t;
  // Linux WebKit (GStreamer) ignores rate on looping video; iOS (AVFoundation)
  // honours it — checked in the simulator. Logged, not asserted.
  console.log(`      advanced ${(t2 - t1).toFixed(2)} s in 1 s of holding (rate ${st.rate})`);
  await page.mouse.up();
  await page.waitForTimeout(450);
  const after = await activeState(page);
  expect(after.rate === 1, `rate after release = ${after.rate}`);
  expect(!after.pill, "pill still showing");
  expect(!after.paused, "release toggled pause");
  await page.waitForTimeout(1200);   // let the recording show 1x again
  await ctx.close();
});

await test("feed: centre/left hold, a quick tap, a drag and the Like button never trigger 2x", async () => {
  const { ctx, page } = await freshLogin({ seed: true });
  expect(await timeToPlaying(page, 12000) >= 0, "clip not playing");
  await hold(page, 0.4, 0.35, 700);
  expect((await activeState(page)).rate === 1, "centre hold sped up");
  await page.mouse.up();
  await page.waitForTimeout(400);
  // centre hold release is a tap → pause toggles (existing tap-to-pause)
  expect((await activeState(page)).paused === true, "centre tap did not pause");
  await page.mouse.click(200, 300); await page.waitForTimeout(450);
  expect((await activeState(page)).paused === false, "second tap did not resume");
  // drag on the right side cancels the hold
  const vp = page.viewportSize();
  await page.mouse.move(vp.width * 0.86, vp.height * 0.3); await page.mouse.down();
  await page.mouse.move(vp.width * 0.86, vp.height * 0.3 - 40, { steps: 4 });
  await page.waitForTimeout(600);
  expect((await activeState(page)).rate === 1, "drag still sped up");
  await page.mouse.up();
  // the Like button
  const like = page.locator('button[aria-label="Like"], button[aria-label="Unlike"]').first();
  const box = await like.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 12); await page.mouse.down();
  await page.waitForTimeout(700);
  expect((await activeState(page)).rate !== 2, "Like button hold sped up");
  await page.mouse.up();
  await ctx.close();
});

await test("feed: IG/FB embed cards ignore the hold (no pill, no error)", async () => {
  const { ctx, page, errors } = await freshLogin();
  let found = false;
  for (let i = 0; i < 12 && !found; i++) {
    await scrollFeed(page, i); await page.waitForTimeout(500);
    found = await page.evaluate(() => !!document.querySelector('iframe[src*="instagram.com"], iframe[src*="facebook.com"]'));
  }
  if (!found) { console.log("      (no IG/FB card reached — skipped)"); await ctx.close(); return; }
  await hold(page, 0.86, 0.22, 700);
  expect(!(await activeState(page)).pill, "pill on an embed");
  await page.mouse.up();
  expect(!errors.length, "page errors: " + errors.join("; "));
  await ctx.close();
});

// ── 6. Hold for 2x in the clip viewer ──────────────────────────────────────
await test("clip viewer: hold the right side → 2x + pill; release → 1x", async () => {
  const { ctx, page } = await freshLogin({ seed: true, record: true });
  await page.evaluate(() => { location.hash = "#/clip/user-seed0"; });
  await page.waitForTimeout(2500);
  expect(await timeToPlaying(page, 12000) >= 0, "viewer clip not playing");
  await hold(page, 0.86, 0.3, 900);
  const st = await activeState(page);
  await shot(page, "fp-06-viewer-2x");
  expect(st.rate === 2 && st.pill, `viewer hold: ${JSON.stringify(st)}`);
  await page.mouse.up(); await page.waitForTimeout(450);
  const after = await activeState(page);
  expect(after.rate === 1 && !after.pill && !after.paused, `viewer release: ${JSON.stringify(after)}`);
  await ctx.close();
});

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
