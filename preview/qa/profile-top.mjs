// Safe-area top + native-behaviour audit of the three main tabs (Feed / Playbook / Profile) (PLA-31).
// Playwright can't emulate env(safe-area-inset-top), so a 59 px notch is injected through the app's own
// --pb-safe-top variable (every screen reads var(--pb-safe-top, env(safe-area-inset-top))).
//   (cd preview && npx vite --host 127.0.0.1 --port 5231 &)
//   PB_WEB_URL=http://127.0.0.1:5231/ SHOTS_DIR=/tmp/s node qa/profile-top.mjs
import { webkit, devices } from "playwright";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5231/";
const SHOTS = process.env.SHOTS_DIR, TAG = process.env.TAG ?? "after";
const SAFE_TOP = 59;
let failures = 0;
const test = async (name, fn) => { try { await fn(); console.log("PASS  " + name); } catch (e) { failures++; console.log("FAIL  " + name + " — " + String(e.message).split("\n")[0]); } };
const expect = (c, m) => { if (!c) throw new Error(m); };
const browser = await webkit.launch();
for (const [VW, VH] of [[393, 852], [430, 932]]) {
  const ctx = await browser.newContext({ ...devices["iPhone 15 Pro"], viewport: { width: VW, height: VH } });
  await ctx.addInitScript(() => {
    window.webkit = { messageHandlers: { playbook: { postMessage() {} } } };
    window.__pbShell = { version: "1.0.2", build: "18", caps: ["haptic", "share", "statusBar", "theme", "openURL"] };
    localStorage.setItem("playbook.onboarded.v1", "1");
  });
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  await page.goto(BASE + "?skip=1", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[aria-label="Profile"]', { timeout: 30000 });
  await page.addStyleTag({ content: `:root{--pb-safe-top:${SAFE_TOP}px;--pb-safe-bottom:34px}` });
  // top-most visible text on the current screen (px from the top of the viewport)
  const topText = () => page.evaluate(() => {
    let best = null;
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!n.textContent.trim()) continue;
      const el = n.parentElement; if (!el || el.closest("style,script,[aria-hidden='true']")) continue;
      const cs = getComputedStyle(el); if (cs.visibility === "hidden" || cs.display === "none" || +cs.opacity === 0) continue;
      const range = document.createRange(); range.selectNodeContents(n);
      const b = range.getBoundingClientRect(); if (!b.width || !b.height || b.bottom <= 0) continue;
      if (!best || b.top < best.top) best = { top: Math.round(b.top), text: n.textContent.trim().slice(0, 30) };
    }
    return best;
  });
  for (const tab of ["Profile", "Playbook", "Feed"]) {
    await page.locator(`button[aria-label="${tab}"]`).click({ force: true });
    await page.waitForTimeout(tab === "Feed" ? 1500 : 900);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${TAG}-${tab.toLowerCase()}-${VW}.png` });
    await test(`${VW}x${VH} ${tab}: all text starts below the ${SAFE_TOP}px status bar / notch`, async () => {
      const t = await topText(); expect(t && t.top >= SAFE_TOP, `top-most text "${t?.text}" at ${t?.top}px`);
    });
    if (tab === "Profile") {
  await test(`${VW}x${VH} Profile: large title "Profile" is the first thing below the status bar`, async () => {
      await page.waitForTimeout(500);
      const h = await page.evaluate(() => { const e = document.querySelector('[data-testid="profile-large-title"]'); if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top, size: parseFloat(getComputedStyle(e).fontSize), weight: +getComputedStyle(e).fontWeight }; });
      expect(h, "no [data-testid=profile-large-title]"); expect(h.top >= SAFE_TOP && h.size >= 32 && h.weight >= 600, JSON.stringify(h));
      const av = await page.evaluate(() => document.querySelector('[data-testid="profile-avatar"]')?.getBoundingClientRect().top);
      expect(av >= SAFE_TOP, "avatar circle starts at " + av + "px (under the notch)");
    });
    await test(`${VW}x${VH} Profile: page never scrolls or bounces as a document, no text selection, no zoom`, async () => {
      const r = await page.evaluate(() => {
        window.scrollTo(0, 200); document.documentElement.scrollTop = 200; document.body.scrollTop = 200;
        const de = document.documentElement, cs = getComputedStyle(de), bs = getComputedStyle(document.body);
        const scroller = [...document.querySelectorAll("#root div")].find(d => /(auto|scroll)/.test(getComputedStyle(d).overflowY) && d.scrollHeight > d.clientHeight + 40 && d.closest('[data-testid="profile-screen"]'));
        return { scrollY: window.scrollY, docH: de.scrollHeight, innerH: window.innerHeight, bodyPos: bs.position, htmlOB: cs.overscrollBehaviorY, bodyOB: bs.overscrollBehaviorY,
          sel: bs.userSelect || bs.webkitUserSelect, vp: document.querySelector('meta[name=viewport]').content, touch: bs.touchAction,
          inner: scroller ? { ob: getComputedStyle(scroller).overscrollBehaviorY } : null };
      });
      expect(r.scrollY === 0 && r.docH <= r.innerH + 1, `document scrolled: ${JSON.stringify(r)}`);
      expect(r.htmlOB === "none" && r.bodyOB === "none", "overscroll-behavior not none: " + JSON.stringify(r));
      expect(r.sel === "none", "user-select " + r.sel);
      expect(/user-scalable=no/.test(r.vp) && /maximum-scale=1/.test(r.vp), "viewport allows zoom: " + r.vp);
      expect(r.inner && r.inner.ob === "contain", "profile scroller not overscroll-contained: " + JSON.stringify(r.inner));
    });
    await test(`${VW}x${VH} Profile: title collapses into a compact bar when scrolled`, async () => {
      const st = await page.evaluate(() => { const s = document.querySelector('[data-testid="profile-scroll"]'); s.scrollTop = 160; return [s.scrollTop, s.scrollHeight, s.clientHeight]; });
      expect(st[0] > 100, "profile did not scroll: " + JSON.stringify(st));
      await page.waitForTimeout(700);
      const c = await page.evaluate(() => { const e = document.querySelector('[data-testid="profile-compact-title"]'); return e && +getComputedStyle(e).opacity; });
      expect(c === 1, "compact title opacity " + c);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${TAG}-profile-scrolled-${VW}.png` });
      await page.evaluate(() => { document.querySelector('[data-testid="profile-scroll"]').scrollTop = 0; });
    });
    }
  }
  console.log(errors.length ? "pageErrors: " + errors.join(" | ") : "pageErrors: 0");
  await ctx.close();
}
await browser.close();
process.exit(failures ? 1 : 0);
