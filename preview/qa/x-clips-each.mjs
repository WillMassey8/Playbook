// One browser context per X clip (no feed scrolling), WebKit, iPhone viewport.
import { webkit, devices } from "playwright";
const CLIPS = [
  ["2114484170588340351", "Mesh concept (Lions) · Coach Dan Casey"],
  ["2114482475028148285", "Fake Punt with Up Back Middle Screen · Coach Dan Casey"],
  ["2114881125755613197", "Back Shoulder on Slot Fade · Coach Dan Casey"],
  ["2114895827848089898", "Counter with Backfield Action (New Mexico) · Coach Dan Casey"],
  ["2115185227094266172", "Wide Zone with Inside Flip Reverse (Colorado State) · Coach Dan Casey"],
  ["2115259622546153981", "Sprint Snag from Polecat (Kansas) · Coach Dan Casey"],
  ["2115479115969286211", "Reverse Pass with delayed Wheel (East Tennessee State) · Coach Dan Casey"],
  ["2117367195751596388", "Jet Bash QB counter"],
  ["2117439811770372583", "Dagger concept"],
];
const vps = process.argv[2] === "430" ? [{width:430,height:932}] : process.argv[2] === "393" ? [{width:393,height:852}] : [{width:393,height:852},{width:430,height:932}];
const only = process.env.CLIP;
let pass = 0, total = 0;
const b = await webkit.launch();
for (const vp of vps) for (const [id, title] of CLIPS) {
  if (only && only !== id) continue;
  total++;
  const seed = [{ id: "user-x0", categoryId: "4", title, platform: "twitter", sourceUrl: `https://x.com/CoachDanCasey/status/${id}`, savedAt: null, liked: false, views: 0, addedAt: new Date().toISOString(), gradient: ["#1a2440", "#0d0d0f"] }];
  let line = "";
  try {
    const ctx = await b.newContext({ ...devices["iPhone 15 Pro"], viewport: vp, screen: vp });
    await ctx.addInitScript(({ seed }) => { window.webkit = { messageHandlers: { playbook: { postMessage() {} } } }; window.__pbShell = { version: "1.0.2", build: "19", caps: ["haptic"] }; localStorage.setItem("playbook.userPlays.v1", JSON.stringify(seed)); localStorage.setItem("playbook.onboarded.v1", "1"); localStorage.setItem("playbook.tourDone.v1", "1"); }, { seed });
    const p = await ctx.newPage();
    const refs = []; p.on("request", async r => { if (r.url().includes("video.twimg.com")) refs.push(r.headers().referer ?? "(none)"); });
    const relay = []; p.on("request", r => { if (/\/tw-video/.test(r.url())) relay.push(r.url()); });
    await p.goto("http://127.0.0.1:5341/?skip=1", { timeout: 120000 });
    await p.waitForSelector('[data-testid="clip-video-active"]', { timeout: 120000, state: "attached" });
    const read = () => p.evaluate(() => { const v = document.querySelector('[data-testid="clip-video-active"]'); const c = document.querySelector('[data-testid="feed-card-active"]'); const a = c?.querySelector('a[href*="status/"]'); return { id: a?.href.match(/status\/(\d+)/)?.[1], src: v?.currentSrc || "", paused: v?.paused, t: v?.currentTime ?? 0, loop: v?.loop, muted: v?.muted, inline: v?.playsInline, vw: v?.videoWidth, vh: v?.videoHeight, iframes: c ? c.querySelectorAll("iframe").length : -1, text: c ? c.innerText.replace(/\n+/g, " | ") : "" }; });
    let st;
    for (let i = 0; i < 120; i++) { st = await read(); if (st.id === id && !st.paused && st.t > 0.8) break; await p.waitForTimeout(500); }
    const t0 = st.t; let looped = false;
    for (let i = 0; i < 300 && st.t > 0.8; i++) { const t = (await read()).t; if (t < t0 - 0.5) { looped = true; break; } await p.waitForTimeout(500); }
    // 2x hold on the right side
    await p.mouse.move(vp.width * 0.86, vp.height * 0.25); await p.mouse.down(); await p.waitForTimeout(1000);
    const held = await p.evaluate(() => ({ rate: document.querySelector('[data-testid="clip-video-active"]').playbackRate, pill: !!document.querySelector('[data-testid="speed-pill"]') }));
    await p.mouse.up(); await p.waitForTimeout(500);
    const rel = await p.evaluate(() => document.querySelector('[data-testid="clip-video-active"]').playbackRate);
    await p.screenshot({ path: `/workspace/pla34/out/after-${vp.width}x${vp.height}-${id}.png`, timeout: 180000 }).catch(() => {});
    const why = [];
    if (st.id !== id) why.push("clip not on screen: " + st.id);
    if (st.paused || !(st.t > 0.8)) why.push("not playing");
    if (!st.muted || !st.loop || !st.inline) why.push(`attrs muted=${st.muted} loop=${st.loop} inline=${st.inline}`);
    if (!/^https:\/\/video\.twimg\.com\/.+\.mp4/.test(st.src)) why.push("not direct " + st.src.slice(0, 70));
    if (Math.min(st.vw, st.vh) > 736) why.push(`${st.vw}x${st.vh}`);
    if (st.iframes) why.push("iframe");
    if (/dan casey|coachdancasey|tap to play|post by/i.test(st.text)) why.push("text " + st.text);
    if (!/View original on X/.test(st.text)) why.push("no attribution");
    if (!looped) why.push("did not loop");
    if (held.rate !== 2) why.push("hold rate " + held.rate);
    if (rel !== 1) why.push("release rate " + rel);
    if (refs.some(r => r !== "(none)")) why.push("referer sent");
    if (relay.length) why.push("relay used");
    if (!why.length) pass++;
    line = `${why.length ? "FAIL" : "PASS"} ${vp.width}x${vp.height} ${id} ${st.vw}x${st.vh} looped=${looped} hold=${held.rate}${held.pill ? "+pill" : ""} release=${rel} refs=${refs.length} ${why.join("; ")}`;
    await ctx.close();
  } catch (e) { line = `FAIL ${vp.width}x${vp.height} ${id} ${String(e.message).split("\n")[0]}`; }
  console.log(line);
}
await b.close();
console.log(`${pass}/${total} passed`);
