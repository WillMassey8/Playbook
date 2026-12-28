// PLA-38b: background ≥30 min starts a new session; <30 min does not.
import { chromium } from "playwright";
const BASE = process.env.PB_WEB_URL ?? "http://127.0.0.1:5199/";
const b = await chromium.launch({ executablePath: "/opt/google/chrome/chrome" });
const p = await b.newPage();
await p.goto(BASE + "?skip=1"); await p.waitForTimeout(2500);
const sess = () => p.evaluate(() => JSON.parse(localStorage.getItem("pb.reviewGate.v1")).sessions);
async function bg(ms) {
  await p.evaluate((ms) => {
    const s = JSON.parse(localStorage.getItem("pb.reviewGate.v1"));
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    const s2 = JSON.parse(localStorage.getItem("pb.reviewGate.v1")); s2.hiddenAt = Date.now() - ms; localStorage.setItem("pb.reviewGate.v1", JSON.stringify(s2));
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  }, ms);
}
const a = await sess(); await bg(5 * 60e3); const c = await sess(); await bg(31 * 60e3); const d = await sess();
console.log(`sessions: open=${a}, after 5 min background=${c}, after 31 min background=${d}`);
console.log(a === 1 && c === 1 && d === 2 ? "PASS  background session rule" : "FAIL  background session rule");
await b.close();
