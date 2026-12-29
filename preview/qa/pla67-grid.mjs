import { chromium } from "playwright";
import fs from "node:fs";
const OUT = "/workspace/pla67/shots";
const sample = JSON.parse(fs.readFileSync("/workspace/pla67/sample-lines.json", "utf8"));
const want = ["bc1fe016", "ebb13032", "00e8f989"];
const clips = want.map(w => sample.clips.find(c => c.clip_id.startsWith(w)));
const fill = (s) => s.replace("Coach {last_name}", "Coach Massey");
const arms = [["W1", "W1 question hook"], ["W2", "W2 statement hook"], ["W3", "W3 coach angle"]];
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const p = await b.newPage({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2 });
const cells = [];
for (const c of clips) for (const [a, label] of arms) {
  const L = c.lines[a];
  const q = new URLSearchParams({ t: fill(L.title), b: L.body, tag: label + "  ·  " + (c.category ?? "") });
  await p.goto("file:///workspace/pla67/mock/lock.html?" + q.toString());
  await p.waitForTimeout(150);
  const f = OUT + "/lock-" + c.clip_id.slice(0, 8) + "-" + a + ".png";
  await p.screenshot({ path: f });
  cells.push({ f, cap: label + "<br><span style='font-weight:400'>" + (c.team ?? "") + " · " + (c.category ?? "") + "</span>" });
}
const g = await b.newPage({ viewport: { width: 3 * 300 + 80, height: 3 * 650 + 110 }, deviceScaleFactor: 1 });
const html = cells.map(c => '<figure><img src="data:image/png;base64,' + fs.readFileSync(c.f).toString("base64") + '"><figcaption>' + c.cap + '</figcaption></figure>').join("");
await g.setContent('<html><body style="margin:0;background:#F3F8F1;font-family:-apple-system,Helvetica,sans-serif;color:#0B2414"><h2 style="margin:18px 20px 2px">PlaySave play highlights: 3 wording arms x 3 real feed clips (mockups, nothing sent)</h2><div style="margin:0 20px 6px;font-size:14px">Rows: Air Force QB throwback (Trick Plays), Miami glance RPO, Army split zone. Columns: W1 question, W2 statement, W3 coach angle.</div><div style="display:grid;grid-template-columns:repeat(3,300px);gap:18px;padding:10px 20px">' + html + '</div><style>figure{margin:0}img{width:300px;border-radius:16px;display:block}figcaption{font-size:14px;font-weight:600;text-align:center;margin-top:6px}</style></body></html>');
await g.waitForTimeout(500);
await g.screenshot({ path: OUT + "/lock-highlights-grid.png", fullPage: true });
await b.close();
console.log("done");
