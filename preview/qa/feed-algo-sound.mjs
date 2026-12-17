// PLA-37 QA: feed algorithm (seen-first, fresh order per session/refresh, account spacing)
// and feed sound (active clip unmuted, neighbours muted, preference remembered, no "Tap to play").
import { webkit, devices } from "playwright";
import fs from "fs";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5197/";
const OUT = process.env.OUT ?? "/workspace/pla37/shots";
fs.mkdirSync(OUT, { recursive: true });
const AUTH_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
const probe = JSON.parse(fs.readFileSync("/workspace/pla37/probe_out.json", "utf8"));
const audioById = new Map(probe.filter(p => Array.isArray(p[3])).map(p => [p[1], p[3].includes("audio")]));
const poolAll = JSON.parse(fs.readFileSync("/workspace/pla37/pool.json", "utf8"));
const probeIds = new Set(audioById.keys());
const xRows = poolAll.filter(r => /x\.com|twitter\.com/.test(r.source_url));
const pick = [...xRows.filter(r => probeIds.has((r.source_url.match(/status\/(\d+)/) || [])[1])), ...xRows.filter(r => !probeIds.has((r.source_url.match(/status\/(\d+)/) || [])[1])).slice(0, 70)];
const rows = pick.map(r => ({ ...r, source_platform: "twitter", title: "X post", thumbnail_url: null, embed_url: null }));
const seenCalls = [];
const results = {};
const browser = await webkit.launch();
const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"] });
await ctx.route("**/rest/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
await ctx.route("**/rest/v1/rpc/feed_pool**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(rows) }));
await ctx.route("**/rest/v1/rpc/feed_seen**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
await ctx.route("**/rest/v1/rpc/mark_feed_seen**", r => { try { seenCalls.push(JSON.parse(r.request().postData() || "{}")); } catch {} return r.fulfill({ status: 200, contentType: "application/json", body: "1" }); });
await ctx.route("**/functions/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
await ctx.route("**/auth/v1/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "00000000-0000-0000-0000-0000000000aa", email: "qa@local.test", aud: "authenticated" }) }));
await ctx.addInitScript(({ key }) => {
  const exp = Math.floor(Date.now()/1000)+86400;
  localStorage.setItem(key, JSON.stringify({ access_token:"qa.local.token", refresh_token:"qa", token_type:"bearer", expires_in:86400, expires_at:exp, user:{ id:"00000000-0000-0000-0000-0000000000aa", email:"qa@local.test", aud:"authenticated" } }));
}, { key: AUTH_KEY });
const page = await ctx.newPage();
const acct = u => (u.match(/(?:x|twitter)\.com\/(\w+)\/status/i) || [])[1]?.toLowerCase() ?? null;
async function openFeed() {
  await page.goto(BASE + "?skip=1", { waitUntil: "domcontentloaded" });
  await page.locator('button[aria-label="Feed"]').waitFor({ timeout: 30000 });
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="feed-card-active"]').length === 1 && document.querySelector('[data-testid="feed-card-active"] a[href*="status"]'), null, { timeout: 30000 });
  await page.waitForTimeout(1500);
}
const domOrder = () => page.evaluate(() => {
  const sc = [...document.querySelectorAll("div")].find(d => getComputedStyle(d).scrollSnapType.includes("y"));
  return [...sc.children].map(c => c.querySelector('a[href]')?.getAttribute("href") ?? "");
});
const activeUrl = () => page.evaluate(() => document.querySelector('[data-testid="feed-card-active"] a[href]')?.getAttribute("href") ?? "");
const goTo = i => page.evaluate(i => { const sc = [...document.querySelectorAll("div")].find(d => getComputedStyle(d).scrollSnapType.includes("y")); sc.scrollTop = i * sc.clientHeight; }, i);
const videoState = () => page.evaluate(() => {
  const vids = [...document.querySelectorAll("video")].filter(v => v.closest('[data-testid]') || true);
  const act = document.querySelector('[data-testid="clip-video-active"]');
  return {
    active: act ? { muted: act.muted, paused: act.paused, rate: act.playbackRate, tracks: act.audioTracks ? act.audioTracks.length : null } : null,
    othersUnmuted: vids.filter(v => v !== act && !v.muted).length,
    label: document.querySelector('[data-testid="feed-card-active"] [data-testid="feed-sound-label"]')?.textContent ?? null,
    tapToPlay: /tap to play/i.test(document.body.innerText),
  };
});

// ── Session 1 ──
await openFeed();
const s1 = await domOrder();
results.s1_first5 = s1.slice(0, 5).map(acct);
let b2b = 0; for (let i = 1; i < s1.length; i++) if (acct(s1[i]) && acct(s1[i]) === acct(s1[i-1])) b2b++;
results.s1_rendered = s1.length; results.s1_sameAccountBackToBack = b2b;
await page.screenshot({ path: OUT + "/1-feed-sound-button.png" });
results.sound_initial = await videoState();
// a real touch anywhere (TikTok: sound on after the first touch if the browser held it)
await page.touchscreen.tap(120, 300); await page.waitForTimeout(400);
await page.touchscreen.tap(120, 300); await page.waitForTimeout(700); // second tap un-pauses
results.sound_afterTouch = await videoState();
// walk 8 clips, 1.9 s each
const perClip = [];
for (let i = 1; i <= 8; i++) {
  await goTo(i); await page.waitForTimeout(2600);
  const st = await videoState(); const u = await activeUrl();
  const id = (u.match(/status\/(\d+)/) || [])[1];
  perClip.push({ i, acct: acct(u), id, probeHasAudio: audioById.has(id) ? audioById.get(id) : "n/a", label: st.label, muted: st.active?.muted, paused: st.active?.paused, tracks: st.active?.tracks, othersUnmuted: st.othersUnmuted, tapToPlay: st.tapToPlay });
}
results.perClip = perClip;
await page.screenshot({ path: OUT + "/2-feed-after-8.png" });
// mute toggle remembered across swipes
const lbl = await page.locator('[data-testid="feed-card-active"] [data-testid="feed-sound-label"]').textContent();
if (lbl !== "No sound") {
  await page.locator('[data-testid="feed-card-active"] [data-testid="feed-sound"]').click(); await page.waitForTimeout(400);
  results.afterMuteTap = await videoState();
  await page.screenshot({ path: OUT + "/3-muted.png" });
  await goTo(9); await page.waitForTimeout(2200);
  results.nextClipWhileMuted = await videoState();
  results.soundPrefStored = await page.evaluate(() => localStorage.getItem("pb.feedSound.v1"));
  await page.locator('[data-testid="feed-card-active"] [data-testid="feed-sound"]').click(); await page.waitForTimeout(500);
  results.afterUnmuteTap = await videoState();
}
const seenLocal = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem("pb.feedSeen.v1") || "{}")));
results.seenLocalCount = seenLocal.length;
const watched = new Set(seenLocal);
// ── Tab tap on Feed (refresh) ──
await page.locator('button[aria-label="Feed"]').click(); await page.waitForTimeout(2500);
const r1 = await domOrder();
results.tabRefresh_activeIsFirst = (await activeUrl()) === r1[0];
const key = u => { const m = u.match(/status\/(\d+)/); return m ? "x:" + m[1] : u; };
results.tabRefresh_first10_seenCount = r1.slice(0, 10).filter(u => watched.has(key(u))).length;
results.tabRefresh_first10_overlapWithS1 = r1.slice(0, 10).filter(u => s1.slice(0, 10).includes(u)).length;
// ── Pull to refresh gesture ──
const before = await domOrder();
await page.evaluate(async () => {
  const sc = [...document.querySelectorAll("div")].find(d => getComputedStyle(d).scrollSnapType.includes("y"));
  const mk = (type, y) => { const t = { identifier: 1, target: sc, clientX: 200, clientY: y }; const e = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(e, "touches", { value: type === "touchend" ? [] : [t] }); Object.defineProperty(e, "changedTouches", { value: [t] }); sc.dispatchEvent(e); };
  window.__mk = mk;
  mk("touchstart", 150); for (let y = 160; y <= 260; y += 20) { mk("touchmove", y); await new Promise(r => setTimeout(r, 16)); }
});
await page.waitForTimeout(250);
await page.screenshot({ path: OUT + "/4-pull-armed.png" });
await page.evaluate(() => window.__mk("touchend", 260));
await page.waitForTimeout(200);
await page.screenshot({ path: OUT + "/5-refreshing.png" });
await page.waitForTimeout(2500);
const after = await domOrder();
results.pullRefresh_orderChanged = before.slice(0, 10).join() !== after.slice(0, 10).join();
// ── Reopen (cold start) ──
await page.waitForTimeout(8500); // let the seen batch flush
await openFeed();
const s2 = await domOrder();
results.reopen_first10_seenCount = s2.slice(0, 10).filter(u => watched.has(key(u))).length;
results.reopen_first10_overlapWithS1 = s2.slice(0, 10).filter(u => s1.slice(0, 10).includes(u)).length;
results.reopen_first3 = s2.slice(0, 3).map(acct);
let b2b2 = 0; for (let i = 1; i < s2.length; i++) if (acct(s2[i]) && acct(s2[i]) === acct(s2[i-1])) b2b2++;
results.reopen_sameAccountBackToBack = b2b2;
results.markFeedSeenCalls = seenCalls.length;
results.markFeedSeenItems = seenCalls.reduce((n, c) => n + (c.items?.length ?? 0), 0);
console.log(JSON.stringify(results, null, 1));
await browser.close();
