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


await openFeed();
await page.waitForTimeout(3000);
// find a clip that has sound
for (let i = 0; i < 10; i++) { const l = await page.locator('[data-testid="feed-card-active"] [data-testid="feed-sound-label"]').textContent().catch(()=>null); if (l === "Sound") break; await goTo(i + 1); await page.waitForTimeout(2500); }
const out = { before: await videoState() };
const vp = page.viewportSize();
await page.mouse.move(vp.width * 0.72, vp.height * 0.4); await page.mouse.down();
await page.waitForTimeout(1200); out.during2x = await videoState();
await page.mouse.up(); await page.waitForTimeout(600); out.after2x = await videoState();
await page.mouse.move(vp.width * 0.4, vp.height * 0.62); await page.mouse.down();
await page.waitForTimeout(1200); out.duringHalf = await videoState();
await page.mouse.up(); await page.waitForTimeout(600); out.afterHalf = await videoState();
console.log(JSON.stringify(out));
await browser.close();
