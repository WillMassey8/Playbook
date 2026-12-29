// PLA-67 unit tests: play highlight scheduler, eligibility, clip choice, arm assignment and copy.
//   node --experimental-strip-types qa/unit-play-highlights.ts
import * as HL from "../../supabase/functions/_shared/playHighlights.ts";

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { pass++; console.log("PASS  " + name); } else { fail++; console.log("FAIL  " + name + (detail ? " — " + detail : "")); }
}

// Find a user id for each arm combination.
const ids: Record<string, string> = {};
for (let i = 0; i < 5000 && Object.keys(ids).length < 9; i++) {
  const id = "user-" + i;
  const a = HL.assignArms(id);
  ids[a.freq + "-" + a.copy] ??= id;
}
check("arm assignment covers all 9 freq x wording combos", Object.keys(ids).length === 9, Object.keys(ids).join(","));

// Stable + roughly even split.
const fc: Record<string, number> = {}, cc: Record<string, number> = {};
for (let i = 0; i < 9000; i++) { const a = HL.assignArms("coach-" + i); fc[a.freq] = (fc[a.freq] ?? 0) + 1; cc[a.copy] = (cc[a.copy] ?? 0) + 1; }
check("assignment is stable for the same user", JSON.stringify(HL.assignArms("coach-1")) === JSON.stringify(HL.assignArms("coach-1")));
check("frequency arms split about evenly (each 27–39%)", Object.values(fc).every(n => n > 2430 && n < 3510), JSON.stringify(fc));
check("wording arms split about evenly (each 27–39%)", Object.values(cc).every(n => n > 2430 && n < 3510), JSON.stringify(cc));
check("override ?highlightVariant=F2-W3 parses", JSON.stringify(HL.parseVariantOverride("f2-w3")) === JSON.stringify({ freq: "F2", copy: "W3" }));
check("override W1 alone parses", JSON.stringify(HL.parseVariantOverride("W1")) === JSON.stringify({ copy: "W1" }));

// Local time helpers. 2026-12-29 17:05 UTC = 11:05 CST.
const at = (iso: string) => new Date(iso);
check("local time defaults to US Central", JSON.stringify(HL.localTime(at("2026-12-29T17:05:00Z"), null)) === JSON.stringify({ day: "2026-12-29", minutes: 11 * 60 + 5 }), JSON.stringify(HL.localTime(at("2026-12-29T17:05:00Z"), null)));
check("local time uses coach tz when known (New York)", HL.localTime(at("2026-12-29T17:05:00Z"), "America/New_York").minutes === 12 * 60 + 5);
check("bad tz falls back to Central", HL.localTime(at("2026-12-29T17:05:00Z"), "Not/AZone").minutes === 11 * 60 + 5);
check("quiet hours 9 PM–8 AM", HL.inQuietHours(21 * 60) && HL.inQuietHours(3 * 60) && HL.inQuietHours(7 * 60 + 59) && !HL.inQuietHours(8 * 60) && !HL.inQuietHours(20 * 60 + 59));
check("F1 slot 6:30 PM open 6:30–7:30", HL.openSlot("F1", 18 * 60 + 30) === 1110 && HL.openSlot("F1", 19 * 60 + 29) === 1110 && HL.openSlot("F1", 19 * 60 + 30) === null);
check("F3 has three slots", HL.SLOTS.F3.length === 3 && HL.SLOTS.F2.length === 2 && HL.SLOTS.F1.length === 1);
check("no slot is in quiet hours", (["F1", "F2", "F3"] as HL.FreqArm[]).every(f => HL.SLOTS[f].every(s => !HL.inQuietHours(s) && !HL.inQuietHours(s + 59))));

const base = (userId: string): HL.CoachState => ({
  userId, tz: null, hasToken: true, highlightsOn: true, lastActiveAt: "2026-12-28T12:00:00Z", coachName: "Will Massey",
  sentSlots: {}, pushesToday: [], pushedClipIds: [], savedSourceUrls: [],
});
const f1 = ids["F1-W1"], f2 = ids["F2-W2"], f3 = ids["F3-W3"];

// 11:05 AM CST Dec 29
const morning = at("2026-12-29T17:05:00Z");
// 6:35 PM CST
const evening = at("2026-12-30T00:35:00Z");
// 3:35 PM CST
const afternoon = at("2026-12-29T21:35:00Z");
// 7:35 PM CST
const lateEve = at("2026-12-30T01:35:00Z");
// 10 PM CST
const night = at("2026-12-30T04:00:00Z");

let d = HL.decide(base(f2), morning);
check("F2 sends at the 11 AM slot", d.send && d.slot === 660, JSON.stringify(d));
d = HL.decide(base(f2), evening);
check("F2 sends at the 6:30 PM slot", d.send && d.slot === 1110, JSON.stringify(d));
d = HL.decide(base(f2), afternoon);
check("F2 does not send in the afternoon", !d.send && d.reason === "no_open_slot", JSON.stringify(d));
d = HL.decide(base(f1), morning);
check("F1 does not send in the morning", !d.send && d.reason === "no_open_slot", JSON.stringify(d));
d = HL.decide(base(f1), evening);
check("F1 sends once, in the evening", d.send, JSON.stringify(d));
d = HL.decide(base(f3), afternoon);
check("F3 sends at the 3:30 PM slot", d.send && d.slot === 930, JSON.stringify(d));
d = HL.decide(base(f3), lateEve);
check("F3 sends at the 7:30 PM slot", d.send && d.slot === 1170, JSON.stringify(d));
d = HL.decide(base(f3), night);
check("nothing sends during quiet hours", !d.send && d.reason === "quiet_hours", JSON.stringify(d));

// Eastern coach: 11:05 AM Eastern = 16:05 UTC.
d = HL.decide({ ...base(f2), tz: "America/New_York" }, at("2026-12-29T16:05:00Z"));
check("slots follow the coach's own time zone", d.send && d.slot === 660, JSON.stringify(d));

d = HL.decide({ ...base(f2), hasToken: false }, morning);
check("no device token -> skip", !d.send && d.reason === "no_token");
d = HL.decide({ ...base(f2), highlightsOn: false }, morning);
check("Play highlights toggle off -> skip", !d.send && d.reason === "opted_out");
d = HL.decide({ ...base(f2), lastActiveAt: "2026-12-29T16:00:00Z" }, morning);
check("opened the app in the last 2 h -> skip", !d.send && d.reason === "opened_recently", JSON.stringify(d));
d = HL.decide({ ...base(f2), lastActiveAt: "2026-12-29T14:00:00Z" }, morning);
check("opened the app 3 h ago -> still eligible", d.send, JSON.stringify(d));
d = HL.decide({ ...base(f2), sentSlots: { "2026-12-29": [660] } }, morning);
check("same slot never fires twice", !d.send && (d.reason === "slot_already_sent" || d.reason === "daily_max_reached"), JSON.stringify(d));

// Daily max counts other pushes too.
d = HL.decide({ ...base(f1), pushesToday: ["2026-12-29T18:00:00Z"] }, evening);
check("F1: a staff alert earlier today uses up the 1/day budget", !d.send && d.reason === "daily_max_reached", JSON.stringify(d));
d = HL.decide({ ...base(f2), pushesToday: ["2026-12-29T15:00:00Z", "2026-12-29T17:02:00Z"] , sentSlots: { "2026-12-29": [660] } }, evening);
check("F2: morning highlight + one other push = 2, evening skipped", !d.send && d.reason === "daily_max_reached", JSON.stringify(d));
d = HL.decide({ ...base(f3), pushesToday: ["2026-12-29T17:02:00Z", "2026-12-29T19:00:00Z"], sentSlots: { "2026-12-29": [660] } }, afternoon);
check("F3: two pushes already today leaves room for one more", d.send, JSON.stringify(d));
d = HL.decide({ ...base(f3), pushesToday: ["2026-12-29T17:02:00Z", "2026-12-29T19:00:00Z", "2026-12-29T20:00:00Z"] }, afternoon);
check("F3: three pushes today -> daily max reached", !d.send && d.reason === "daily_max_reached", JSON.stringify(d));
d = HL.decide({ ...base(f3), pushesToday: ["2026-12-29T04:30:00Z"] }, morning); // 10:30 PM CST previous local day
check("pushes from the previous local day don't count", d.send, JSON.stringify(d));
d = HL.decide({ ...base(f3), pushesToday: ["2026-12-29T21:20:00Z"] }, afternoon);
check("staff alert 15 min ago -> don't stack", !d.send && d.reason === "too_soon_after_push", JSON.stringify(d));

// Clip choice.
const clips: HL.HighlightClip[] = [
  { clipId: "a", sourceUrl: "https://x.com/a/status/1", category: "Trick Plays", postedAt: "2026-12-28T20:00:00Z", quality: 1 },
  { clipId: "b", sourceUrl: "https://x.com/b/status/2", category: "Screen Game", postedAt: "2026-12-28T19:00:00Z", quality: 0.9 },
  { clipId: "c", sourceUrl: "https://x.com/c/status/3", category: "Play Action", postedAt: "2026-12-27T19:00:00Z", quality: 0.8 },
];
let c = HL.pickClip(clips, base(f2), morning, 660);
check("picks a clip when none were pushed", !!c);
c = HL.pickClip(clips, { ...base(f2), pushedClipIds: ["a", "b", "c"] }, morning, 660);
check("never sends the same clip twice to a coach", c === null);
c = HL.pickClip(clips, { ...base(f2), pushedClipIds: ["a"], savedSourceUrls: ["https://twitter.com/b/status/2?s=20"] }, morning, 660);
check("skips clips the coach already saved (url normalized)", !!c && c.clipId === "c", JSON.stringify(c));
const picks = new Set<string>();
for (let i = 0; i < 60; i++) { const p = HL.pickClip(clips, base("coach-" + i), morning, 660); if (p) picks.add(p.clipId); }
check("different coaches get varied clips at the same slot", picks.size >= 2, [...picks].join(","));

// Copy.
const af = { team: "Air Force", play: "QB throwback", category: "Trick Plays", hook: "crazy trick play" };
const w1 = HL.buildHighlightCopy("W1", af), w2 = HL.buildHighlightCopy("W2", af), w3 = HL.fillCoach(HL.buildHighlightCopy("W3", af, "{last_name}"), "Will Massey");
check("W1 is a question hook naming team + play", /\? 🎯$/u.test(w1.title) && w1.title.includes("Air Force") && w1.title.includes("throwback"), w1.title);
check("W2 statement hook: 'Air Force ran a crazy trick play'", w2.title === "Air Force ran a crazy trick play 🎯", w2.title);
check("W3 coach angle uses last name", w3.title.startsWith("Coach Massey"), w3.title);
const noTeam = HL.buildHighlightCopy("W2", { team: null, play: "rocket toss", category: "Jet & Sweep", hook: null });
check("no team in post -> no team named", !/Alabama|Air Force/.test(noTeam.title) && noTeam.title.includes("rocket toss"), noTeam.title);
const all = [w1, w2, w3, noTeam];
check("titles <= ~40 chars and bodies <= 90", all.every(m => HL.titleLength(m.title) <= 40 && m.body.length <= 90), JSON.stringify(all.map(m => [m.title.length, m.body.length])));
check("never says steal", all.every(m => !/steal/i.test(m.title + m.body)));
check("W3 without a coach name says plain Coach", HL.fillCoach(HL.buildHighlightCopy("W3", af, "{last_name}"), "").title.startsWith("Coach,") || HL.fillCoach(HL.buildHighlightCopy("W3", af, "{last_name}"), "").title.startsWith("Coach:"));

const emojiCases: [string | null, string, string][] = [
  ["Trick Plays", "QB throwback", "🎯"],
  ["RPOs", "RPO", "🔥"],
  ["Glance RPO", "glance RPO", "🔥"],
  ["Play Action", "bootleg", "🔥"],
  ["Pass Coverage", "Cover 1", "🛡️"],
  ["Pressure & Blitz", "blitz", "🛡️"],
  ["Fronts & Technique", "defensive front", "🛡️"],
  ["Defense", "play", "🛡️"],
  ["Run Defense", "run fit", "🛡️"],
  ["Inside Zone", "split zone", "💪"],
  ["Gap Schemes", "power", "💪"],
  ["QB Runs", "QB run", "💪"],
  ["Run Plays", "run play", "💪"],
  ["Screen Game", "screen", "🎯"],
  ["Pass Plays", "pass play", "🏈"],
  [null, "play", "🏈"],
  ["Field Goals", "field goal", "🏈"],
];
for (const [category, play, emoji] of emojiCases) {
  const msgs: HL.HighlightMsg[] = [];
  for (const arm of HL.COPY_ARMS) {
    for (const team of ["Kansas City", "North Carolina A&T", null]) {
      const stored = HL.buildHighlightCopy(arm, { team, play, category, hook: null }, arm === "W3" ? "Coach {last_name}" : undefined);
      msgs.push(HL.fillCoach(stored, "Will Holsenbeck", { team, play, category }, arm));
    }
  }
  const good = msgs.every(m => {
    const suffix = " " + emoji;
    return m.title.endsWith(suffix) && !HL.hasEmoji(m.title.slice(0, -suffix.length)) && !HL.hasEmoji(m.body)
      && HL.titleLength(m.title) <= 40 && !m.title.includes("…") && !m.title.includes("{last_name}");
  });
  check("all arms, " + (category ?? "uncategorized") + ": one ending emoji " + emoji + " and title fits", good, JSON.stringify(msgs));
}
const legacy = HL.fillCoach({ title: "🔥 Alabama ran a crazy trick play 🔥", body: "Tap to watch. 🎯" }, "Will Massey",
  { category: "Trick Plays", team: "Alabama", play: "trick play" }, "W2");
check("sender leaves exactly one ending emoji", legacy.title === "Alabama ran a crazy trick play 🎯" && legacy.body === "Tap to watch.", JSON.stringify(legacy));

const pl = HL.highlightPayload({ clipId: "bc1fe016-11a9-4b64-8505-2486364eb44f", sourceUrl: "https://x.com/a/status/1" }, "F2", "W1", "42");
check("payload deep link opens the feed on the clip", pl.url.startsWith("playsave://feed?clip_id=bc1fe016-11a9-4b64-8505-2486364eb44f") && pl.pk === "highlight" && pl.pv === "F2-W1", pl.url);

// Simulate a day for each arm: hourly cron at :02, count sends.
for (const [arm, id] of [["F1", f1], ["F2", f2], ["F3", f3]] as [HL.FreqArm, string][]) {
  const st = base(id);
  let sends = 0;
  for (let h = 0; h < 24; h++) {
    const now = new Date(Date.UTC(2026, 11, 29, 6 + h, 2)); // 00:02 CST onwards
    const dd = HL.decide(st, now);
    if (dd.send) {
      sends++;
      (st.sentSlots[dd.localDay] ??= []).push(dd.slot);
      st.pushesToday.push(now.toISOString());
    }
  }
  check(arm + " gets exactly " + HL.DAILY_MAX[arm] + " highlight(s) in a day", sends === HL.DAILY_MAX[arm], "got " + sends);
}

console.log("\n" + pass + " passed, " + fail + " failed");
if (fail) process.exit(1);
