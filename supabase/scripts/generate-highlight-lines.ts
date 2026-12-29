#!/usr/bin/env -S deno run --allow-net --allow-env --allow-read --allow-write
/**
 * PLA-67 — play highlight line generator (DRAFT, run by hand on the box; nothing is deployed).
 *
 *   deno run --allow-net --allow-env --allow-read --allow-write supabase/scripts/generate-highlight-lines.ts \
 *     --limit 40 --days 7 --out /workspace/pla67/sample-lines.json [--sql /workspace/pla67/lines.sql]
 *
 * 1. Reads the public feed pool (feed_pool RPC, anon key that ships in the web app). Read-only.
 * 2. Gets each X post's text from FxTwitter (the same public source preview/api/x-media.js uses),
 *    because post_text is not exposed to the anon role.
 * 3. Writes three short hype lines per clip (W1 question, W2 statement, W3 coach angle) with an LLM
 *    when a key is configured: HIGHLIGHT_LLM_API_KEY (or OPENAI_API_KEY / AI_GATEWAY_API_KEY),
 *    HIGHLIGHT_LLM_BASE_URL (default https://api.openai.com/v1; Vercel AI Gateway is
 *    https://ai-gateway.vercel.sh/v1), HIGHLIGHT_LLM_MODEL (default gpt-4o-mini).
 *    With no key it uses the rule-based writer below and marks model = "rules".
 * 4. Validates every line: length, no links, one category emoji at the end of the title only, never "steal", and any team named must appear
 *    in the post text. Lines that fail fall back to the rule-based writer.
 * 5. Writes JSON for review and, with --sql, INSERT statements for push_highlight_lines
 *    (NOT run anywhere; the table only exists in the DRAFT migration).
 */
import { buildHighlightCopy, highlightEmoji, titleLength, type CopyArm, type LineFacts } from "../functions/_shared/playHighlights.ts";

const SUPABASE_URL = "https://riwjijzjqfdsfocnzria.supabase.co";
const ANON = "sb_publishable_dDyrNmILRObvGMTsDTLb2g_uj94nVXj";

type PoolRow = { id: string; source_url: string; category_name: string | null; created_at: string; source_kind: string | null; account_handle: string | null; saves: number | null; likes: number | null };

const args = new Map<string, string>();
for (let i = 0; i < Deno.args.length; i++) if (Deno.args[i].startsWith("--")) args.set(Deno.args[i].slice(2), Deno.args[i + 1]?.startsWith("--") || Deno.args[i + 1] == null ? "true" : Deno.args[++i]);
const LIMIT = Number(args.get("limit") ?? 40);
const DAYS = Number(args.get("days") ?? 7);
const OUT = args.get("out") ?? "sample-lines.json";
const SQL = args.get("sql");

const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D]/gu;
export function cleanText(t: string): string {
  return t.replace(/https?:\/\/\S+/g, " ").replace(EMOJI, " ").replace(/#\w+/g, " ").replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}

const PRO = ["Cardinals","Falcons","Ravens","Bills","Panthers","Bears","Bengals","Browns","Cowboys","Broncos","Lions","Packers","Texans","Colts","Jaguars","Chiefs","Raiders","Chargers","Rams","Dolphins","Vikings","Patriots","Saints","Giants","Jets","Eagles","Steelers","49ers","Seahawks","Buccaneers","Titans","Commanders"];
const COLLEGE = ["Alabama","Auburn","Georgia","Florida","LSU","Tennessee","Texas","Oklahoma","Ohio State","Michigan","Penn State","Clemson","Notre Dame","USC","Oregon","Washington","TCU","Baylor","Texas A&M","Texas Tech","Oklahoma State","Kansas State","Iowa","Wisconsin","Nebraska","Minnesota","Miami","Florida State","Louisville","Kentucky","Ole Miss","Mississippi State","Arkansas","Missouri","South Carolina","Vanderbilt","Air Force","Army","Navy","Boise State","SMU","Utah","Colorado","Arizona","Arizona State","UCLA","Stanford","California","Duke","North Carolina","NC State","Virginia","Virginia Tech","Pittsburgh","Syracuse","Wake Forest","Boston College","Georgia Tech","West Virginia","Cincinnati","UCF","Houston","BYU","Kansas","Iowa State","Purdue","Indiana","Illinois","Northwestern","Maryland","Rutgers","Michigan State","Tulane","Memphis","Liberty","James Madison","App State","Coastal Carolina","Troy","South Alabama","Marshall","Montana State","North Dakota State","South Dakota State","Stephen F. Austin","Georgetown","Mount St. Joseph","Calvin","North Carolina A&T","Samford","Mercer","Furman","Wofford","Chattanooga","Kennesaw State","Jacksonville State","Delaware","UConn","Temple","Tulsa"];
const ALIAS: Record<string, string> = { Chicago: "Bears", KC: "Chiefs", SF: "49ers", NE: "Patriots", GB: "Packers", PHI: "Eagles", BAL: "Ravens", UGA: "Georgia", BAMA: "Alabama", OSU: "Ohio State", ND: "Notre Dame", OU: "Oklahoma" };
const HASHTAG_TEAM: Record<string, string> = { "49ers": "49ers", saints: "Saints", uga: "Georgia", chiefs: "Chiefs", alabama: "Alabama", bama: "Alabama" };
const ALL_TEAMS = [...PRO, ...COLLEGE];

function teamInPost(team: string, post: string): boolean {
  if (post.toLowerCase().includes(team.toLowerCase())) return true;
  return Object.entries({ ...ALIAS, ...HASHTAG_TEAM }).some(([a, v]) => v === team && new RegExp("(^|[^A-Za-z])#?" + a + "(?=$|[^A-Za-z])", "i").test(post));
}

export function findTeam(raw: string): string | null {
  const text = raw.replace(/https?:\/\/\S+/g, " ");
  const hits: { team: string; at: number }[] = [];
  for (const t of ALL_TEAMS) {
    const re = new RegExp("(^|[^A-Za-z])" + t.replace(/[.&]/g, "\\$&") + "(?=$|[^A-Za-z])", "i");
    const m = re.exec(text);
    if (m) hits.push({ team: t, at: m.index });
  }
  for (const m of text.matchAll(/#(\w+)/g)) { const t = HASHTAG_TEAM[m[1].toLowerCase()]; if (t) hits.push({ team: t, at: m.index ?? 0 }); }
  for (const [a, t] of Object.entries(ALIAS)) {
    const m = new RegExp("(^|[^A-Za-z#])" + a + "(?=$|[^A-Za-z])").exec(text);
    if (m) hits.push({ team: t, at: m.index });
  }
  const header = /^\s*20\d\d\s+([^\n]+)/.exec(text);
  if (header) {
    const hs = hits.filter((x) => header[1].toLowerCase().includes(x.team.toLowerCase())).sort((a, b) => b.team.length - a.team.length);
    if (hs.length) return hs[0].team;
  }
  // Earliest mention wins; at the same spot the longer name wins ("North Carolina A&T" over "North Carolina").
  hits.sort((a, b) => a.at - b.at || b.team.length - a.team.length);
  return hits[0]?.team ?? null;
}

const PLAY_TERMS: [RegExp, string][] = [
  [/\bflea[- ]flicker\b/i, "flea flicker"], [/\bthrowback screen\b/i, "throwback screen"], [/\bthrowback\b/i, "QB throwback"],
  [/\bdouble pass\b/i, "double pass"], [/\bphilly special\b/i, "Philly Special"], [/\bfake punt\b/i, "fake punt"], [/\bfake field goal\b/i, "fake field goal"],
  [/\bpin\s?['’]?\s?n\s?['’]?\s?pull\b|\bpin and pull\b|\bpin & pull\b/i, "pin and pull"], [/\brocket toss\b/i, "rocket toss"],
  [/\bpower read\b/i, "power read"], [/\bsplit zone\b/i, "split zone"], [/\boutside zone\b/i, "outside zone"], [/\binside zone\b/i, "inside zone"],
  [/\bcounter\b/i, "counter"], [/\bpower\b/i, "power"], [/\bduo\b/i, "duo"], [/\bsweep\b/i, "sweep"], [/\btoss\b/i, "toss"],
  [/\bscreen\b/i, "screen"], [/\bplay[- ]action\b|\bPAP\b/i, "play action"], [/\bbootleg\b|\bboot\b/i, "bootleg"],
  [/\bglance\b/i, "glance RPO"], [/\brpo\b/i, "RPO"], [/\bmesh\b/i, "mesh"], [/\bsmash\b/i, "smash"], [/\bflood\b/i, "flood"],
  [/\bcover 0\b/i, "Cover 0"], [/\bcover 1\b/i, "Cover 1"], [/\bcover 6\b/i, "Cover 6"], [/\bbracket\b/i, "bracket coverage"],
  [/\bblitz\b/i, "blitz"], [/\bpressure\b/i, "pressure"], [/\bjet\b/i, "jet motion"],
];
export function findPlay(raw: string, category: string | null): string | null {
  const text = cleanText(raw);
  const t = text.replace(/\btoss show\b/gi, " ");
  for (const [re, name] of PLAY_TERMS) if (re.test(t)) return name;
  const c = (category ?? "").trim();
  if (!c) return null;
  return c.toLowerCase().replace(/s$/, "");
}

function diagramConcept(raw: string): { school: string; concept: string } | null {
  const m = /^\s*20\d\d\s+([^\n]+)\n+([^\n]+)/.exec(raw);
  if (!m) return null;
  return { school: m[1].trim(), concept: cleanText(m[2]).replace(/[➡️→|]+/g, " ").replace(/\s+/g, " ").trim() };
}

const HYPE: [RegExp, string][] = [
  [/trick|flea|throwback|double pass|fake/i, "crazy trick play"],
  [/screen/i, "sweet screen"],
  [/blitz|pressure/i, "nasty pressure"],
  [/play action|boot/i, "beautiful play action"],
  [/rpo|glance/i, "clean RPO"],
  [/zone|power|counter|sweep|toss|pull|duo/i, "great run design"],
  [/cover|bracket/i, "sharp coverage look"],
];
function hookFor(play: string | null, category: string | null): string | null {
  const s = (play ?? "") + " " + (category ?? "");
  for (const [re, h] of HYPE) if (re.test(s)) return h;
  return null;
}

export function factsFor(raw: string, category: string | null): LineFacts & { quality: number } {
  const diag = diagramConcept(raw);
  let team = findTeam(raw);
  if (!team && diag) team = findTeam(diag.school) ?? (/^[A-Z][\w.&' ]{2,28}$/.test(diag.school) ? diag.school : null);
  let play = findPlay(raw, null);
  if (diag?.concept && (!play || play === findPlay("", category))) {
    // Diagram posts name the concept on line 2 ("Jet➡️QB Split Zone Follow"). Use it when short enough.
    const c = diag.concept.replace(/DBL/g, "Double").replace(/PAP/g, "Play-Action").replace(/IZ/g, "Inside Zone").replace(/OZ/g, "Outside Zone").replace(/Fk/g, "Fake");
    if (c.length <= 18) play = c.toLowerCase().replace(/\b[a-z]/g, (ch) => ch.toUpperCase()).replace(/\bQb\b/g, "QB").replace(/\bRpo\b/g, "RPO").replace(/\bRb\b/g, "RB");
  }
  if (!play) play = findPlay("", category);
  const quality = (team ? 0.45 : 0) + (play ? 0.3 : 0) + (category ? 0.15 : 0) + (cleanText(raw).length > 12 ? 0.1 : 0);
  return { team, play, category, hook: hookFor(play, category), quality: Math.round(quality * 100) / 100 };
}

const LLM_KEY = Deno.env.get("HIGHLIGHT_LLM_API_KEY") ?? Deno.env.get("OPENAI_API_KEY") ?? Deno.env.get("AI_GATEWAY_API_KEY") ?? "";
const LLM_BASE = Deno.env.get("HIGHLIGHT_LLM_BASE_URL") ?? (Deno.env.get("AI_GATEWAY_API_KEY") && !Deno.env.get("HIGHLIGHT_LLM_API_KEY") ? "https://ai-gateway.vercel.sh/v1" : "https://api.openai.com/v1");
const LLM_MODEL = Deno.env.get("HIGHLIGHT_LLM_MODEL") ?? "gpt-4o-mini";

const SYSTEM = `You write push notifications for PlaySave, an iPhone app where football coaches swipe real football play clips and save them to their Playbook.
For one clip, write three notifications, one per style:
W1 question hook, like: title "Have you seen that TCU flea flicker? 🎯" body "Tap to watch."
W2 statement hook, like: title "Alabama ran a crazy trick play 🎯" body "Tap to watch."
W3 coach angle, like: title "Coach {last_name}, watch this trick play 🎯" body "Tap to watch and save it." Keep the literal placeholder {last_name}.
Rules: title at most 40 characters including one space and the ending emoji, body at most 90. For W3, count {last_name} as 8 letters. Name the team or play ONLY if it is in the post text; never invent a team, player or result. No links, no hashtags. Every title in W1, W2 and W3 ends with exactly one emoji, placed after any punctuation. Never put emoji anywhere else in the title or in the body. Use only the emoji given for this clip. Plain coach language. Never use the word "steal". Each body ends with a tap-to-watch or save hook.
Return JSON only: {"team": string|null, "play": string|null, "W1": {"title","body"}, "W2": {"title","body"}, "W3": {"title","body"}}`;

async function llmLines(post: string, category: string | null): Promise<Record<string, unknown> | null> {
  if (!LLM_KEY) return null;
  try {
    const res = await fetch(LLM_BASE.replace(/\/$/, "") + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + LLM_KEY },
      body: JSON.stringify({ model: LLM_MODEL, temperature: 0.7, response_format: { type: "json_object" },
        messages: [{ role: "system", content: SYSTEM }, { role: "user", content: "Category: " + (category ?? "unknown") + "\nEnding title emoji: " + highlightEmoji(factsFor(post, category)) + "\nPost text: " + post }] }),
    });
    if (!res.ok) return null;
    const j = await res.json();
    return JSON.parse(j.choices?.[0]?.message?.content ?? "null");
  } catch { return null; }
}

export function validate(msg: { title: string; body: string }, post: string, expectedEmoji?: string): string[] {
  const errs: string[] = [];
  const title = msg.title.trim();
  const ending = title.match(/ (🎯|🔥|🛡️|💪|🏈)$/u);
  const allowed = !!ending && (!expectedEmoji || ending[1] === expectedEmoji);
  if (!msg.title || titleLength(title) > 40) errs.push("title_length");
  if (!msg.body || msg.body.length > 90) errs.push("body_length");
  const all = msg.title + " " + msg.body;
  if (/https?:|www\./i.test(all)) errs.push("link");
  const titleText = allowed && ending ? title.slice(0, title.length - ending[0].length) : title;
  const hasEmoji = (v: string) => new RegExp(EMOJI.source, "u").test(v);
  if (!allowed || hasEmoji(titleText) || hasEmoji(msg.body) || /\p{Regional_Indicator}/u.test(titleText + " " + msg.body)) errs.push("emoji");
  if (/steal/i.test(all)) errs.push("steal");
  if (/#\w/.test(all)) errs.push("hashtag");
  for (const team of ALL_TEAMS) {
    const re = new RegExp("(^|[^A-Za-z])" + team.replace(/[.&]/g, "\\$&") + "(?=$|[^A-Za-z])");
    if (re.test(all) && !teamInPost(team, post)) errs.push("invented_team:" + team);
  }
  return errs;
}

async function postText(sourceUrl: string): Promise<string | null> {
  const p = sourceUrl.split("/");
  if (p.length < 6 || p[4] !== "status") return null;
  try {
    const r = await fetch("https://api.fxtwitter.com/" + p[3] + "/status/" + p[5].split("?")[0], { headers: { "User-Agent": "PlaySaveBot/1.0" } });
    if (!r.ok) return null;
    const j = await r.json();
    return j?.tweet?.text ?? null;
  } catch { return null; }
}

if (import.meta.main) {
  const poolRes = await fetch(SUPABASE_URL + "/rest/v1/rpc/feed_pool", { method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify({ max_rows: 1000 }) });
  const pool = (await poolRes.json()) as PoolRow[];
  const since = Date.now() - DAYS * 86400000;
  const recent = pool.filter((r) => r.source_kind === "x_auto" && new Date(r.created_at).getTime() >= since)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const out: Record<string, unknown>[] = [];
  let llmUsed = 0, fallbacks = 0;
  for (const r of recent) {
    if (out.length >= LIMIT) break;
    const text = await postText(r.source_url);
    if (!text) continue;
    const facts = factsFor(text, r.category_name);
    if (!r.category_name && !facts.play) continue;
    const rule = (arm: CopyArm) => buildHighlightCopy(arm, facts, arm === "W3" ? "Coach {last_name}" : undefined);
    const llm = await llmLines(text, r.category_name);
    const variants: Record<string, { title: string; body: string; source: string; errors?: string[] }> = {};
    for (const arm of ["W1", "W2", "W3"] as CopyArm[]) {
      const cand = llm && typeof llm === "object" ? (llm[arm] as { title: string; body: string } | undefined) : undefined;
      if (cand?.title && cand?.body) {
        const errs = validate(cand, text, highlightEmoji(facts));
        if (!errs.length) { variants[arm] = { title: cand.title.trim(), body: cand.body.trim(), source: "llm" }; llmUsed++; continue; }
        variants[arm] = { ...rule(arm), source: "rules_fallback", errors: errs }; fallbacks++; continue;
      }
      variants[arm] = { ...rule(arm), source: "rules" };
    }
    out.push({
      clip_id: r.id, source_url: r.source_url, category: r.category_name, account: r.account_handle, posted_at: r.created_at,
      post_text: text, team: facts.team, play: facts.play, quality: facts.quality,
      model: llm ? LLM_MODEL : "rules", lines: variants,
      deep_link: "playsave://feed?clip_id=" + r.id + "&pk=highlight",
    });
    await new Promise((res) => setTimeout(res, 200));
  }
  await Deno.writeTextFile(OUT, JSON.stringify({ generated_at: new Date().toISOString(), llm_configured: !!LLM_KEY, count: out.length, llm_lines: llmUsed, fallback_lines: fallbacks, clips: out }, null, 2));
  if (SQL && SQL !== "true") {
    const q = (s: unknown) => s == null ? "null" : "'" + String(s).replace(/'/g, "''") + "'";
    const rows = out.map((o) => {
      const l = o.lines as Record<string, { title: string; body: string }>;
      return "(" + [q(o.clip_id), q(o.source_url), q(o.category), q(o.post_text), q(o.team), q(o.play), q(o.quality), q(o.model),
        q(l.W1.title), q(l.W1.body), q(l.W2.title), q(l.W2.body), q(l.W3.title), q(l.W3.body)].join(", ") + ")";
    });
    await Deno.writeTextFile(SQL, "-- DRAFT: for push_highlight_lines once the DRAFT migration is applied (not applied).\ninsert into public.push_highlight_lines (clip_id, source_url, category_name, post_text, team, play_name, quality, model, w1_title, w1_body, w2_title, w2_body, w3_title, w3_body) values\n" + rows.join(",\n") + "\non conflict (clip_id) do nothing;\n");
  }
  console.log(JSON.stringify({ count: out.length, llm_configured: !!LLM_KEY, llm_lines: llmUsed, fallback_lines: fallbacks, out: OUT }));
}
