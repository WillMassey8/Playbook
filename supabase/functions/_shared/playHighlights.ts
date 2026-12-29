/**
 * PLA-67 — play highlight push notifications: pure scheduling, eligibility, A/B assignment
 * and notification copy. No I/O, so the same file runs in the send-push edge function (Deno)
 * and in the Node unit tests (preview/qa/unit-play-highlights.ts).
 *
 * Will, Dec 28 (call): several short, hype notifications a day, each pulled from a feed play
 * ("Alabama ran a crazy trick play, tap to watch", "Have you seen that TCU flea flicker? Click now"),
 * each opening that exact clip, A/B tested. Nothing here sends until the DRAFT migration
 * 20261228210000_play_highlight_pushes_DRAFT.sql is applied, send-push is deployed and the
 * highlight_pushes_enabled switch is turned on — all need Will's OK.
 */

export const HIGHLIGHT_FLAG_KEY = "playsave-play-highlight-push";
export const DEFAULT_TZ = "America/Chicago";

export type FreqArm = "F1" | "F2" | "F3";
export type CopyArm = "W1" | "W2" | "W3";
export const FREQ_ARMS: FreqArm[] = ["F1", "F2", "F3"];
export const COPY_ARMS: CopyArm[] = ["W1", "W2", "W3"];

/** Local send slots per frequency arm (minutes after local midnight). All inside 8 AM–9 PM. */
export const SLOTS: Record<FreqArm, number[]> = {
  F1: [18 * 60 + 30],                              // 6:30 PM
  F2: [11 * 60, 18 * 60 + 30],                     // 11:00 AM, 6:30 PM
  F3: [11 * 60, 15 * 60 + 30, 19 * 60 + 30],       // 11:00 AM, 3:30 PM, 7:30 PM
};
export const DAILY_MAX: Record<FreqArm, number> = { F1: 1, F2: 2, F3: 3 };
/** A slot stays open this long after its time, so an hourly cron can hit it once. */
export const SLOT_WINDOW_MIN = 60;
export const QUIET_START_MIN = 21 * 60; // 9 PM
export const QUIET_END_MIN = 8 * 60;    // 8 AM
export const RECENT_OPEN_MS = 2 * 60 * 60 * 1000;
export const MIN_GAP_MS = 90 * 60 * 1000;
/** Don't stack a highlight on a staff alert / reminder from the last 30 minutes. */
export const OTHER_PUSH_GAP_MS = 30 * 60 * 1000;

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

/** Two independent stable hashes: frequency arm and wording arm. */
export function assignArms(userId: string): { freq: FreqArm; copy: CopyArm } {
  const f = fnv1a(HIGHLIGHT_FLAG_KEY + ":freq:" + userId) % 3;
  const c = fnv1a(HIGHLIGHT_FLAG_KEY + ":copy:" + userId) % 3;
  return { freq: FREQ_ARMS[f], copy: COPY_ARMS[c] };
}

export function variantLabel(freq: FreqArm, copy: CopyArm): string { return freq + "-" + copy; }

/** ?highlightVariant=F2-W3 (or F2 / W3 alone) overrides the hash, for QA. */
export function parseVariantOverride(raw: string | null | undefined): { freq?: FreqArm; copy?: CopyArm } | null {
  if (!raw) return null;
  const s = raw.trim().toUpperCase();
  const out: { freq?: FreqArm; copy?: CopyArm } = {};
  for (const part of s.split(/[-_,]/)) {
    if ((FREQ_ARMS as string[]).includes(part)) out.freq = part as FreqArm;
    if ((COPY_ARMS as string[]).includes(part)) out.copy = part as CopyArm;
  }
  return out.freq || out.copy ? out : null;
}

export type LocalTime = { day: string; minutes: number };

export function safeTz(tz: string | null | undefined): string {
  if (!tz) return DEFAULT_TZ;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return DEFAULT_TZ; }
}

export function localTime(now: Date, tz: string | null | undefined): LocalTime {
  const zone = safeTz(tz);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return { day: g("year") + "-" + g("month") + "-" + g("day"), minutes: Number(g("hour")) * 60 + Number(g("minute")) };
}

export function inQuietHours(minutes: number): boolean {
  return minutes >= QUIET_START_MIN || minutes < QUIET_END_MIN;
}

/** The slot that is open right now for this arm, or null. */
export function openSlot(freq: FreqArm, minutes: number): number | null {
  if (inQuietHours(minutes)) return null;
  for (const s of SLOTS[freq]) if (minutes >= s && minutes < s + SLOT_WINDOW_MIN) return s;
  return null;
}

export type CoachState = {
  userId: string;
  tz?: string | null;
  hasToken: boolean;
  /** notification_prefs.highlights (own category toggle, default on once allowed). */
  highlightsOn: boolean;
  lastActiveAt?: string | null;
  coachName?: string | null;
  /** Local day (YYYY-MM-DD) -> slot minutes already sent that day. */
  sentSlots: Record<string, number[]>;
  /** Every push of any kind (highlight, staff, reminder) sent to this coach, ISO strings. */
  pushesToday: string[];
  /** clip ids already pushed to this coach. */
  pushedClipIds: string[];
  /** source_urls the coach has saved. */
  savedSourceUrls: string[];
};

export type SkipReason =
  | "no_token" | "opted_out" | "quiet_hours" | "no_open_slot" | "slot_already_sent"
  | "daily_max_reached" | "opened_recently" | "too_soon_after_push" | "no_clip";

export type Decision = { send: true; slot: number; localDay: string; freq: FreqArm; copy: CopyArm } | { send: false; reason: SkipReason };

export function decide(coach: CoachState, now: Date, arms = assignArms(coach.userId)): Decision {
  if (!coach.hasToken) return { send: false, reason: "no_token" };
  if (!coach.highlightsOn) return { send: false, reason: "opted_out" };
  const lt = localTime(now, coach.tz);
  if (inQuietHours(lt.minutes)) return { send: false, reason: "quiet_hours" };
  const slot = openSlot(arms.freq, lt.minutes);
  if (slot == null) return { send: false, reason: "no_open_slot" };
  if ((coach.sentSlots[lt.day] ?? []).includes(slot)) return { send: false, reason: "slot_already_sent" };

  // Daily max counts every push the coach got today (local day), so staff alerts and reminders
  // use up the arm's budget instead of stacking on top of it.
  const todayCount = coach.pushesToday.filter((iso) => localTime(new Date(iso), coach.tz).day === lt.day).length;
  const highlightsToday = (coach.sentSlots[lt.day] ?? []).length;
  if (todayCount >= DAILY_MAX[arms.freq] || highlightsToday >= DAILY_MAX[arms.freq]) return { send: false, reason: "daily_max_reached" };

  if (coach.lastActiveAt && now.getTime() - new Date(coach.lastActiveAt).getTime() < RECENT_OPEN_MS) {
    return { send: false, reason: "opened_recently" };
  }
  const lastPush = Math.max(0, ...coach.pushesToday.map((iso) => new Date(iso).getTime()));
  if (lastPush) {
    const gap = now.getTime() - lastPush;
    const lastWasHighlight = highlightsToday > 0;
    if (gap < OTHER_PUSH_GAP_MS || (lastWasHighlight && gap < MIN_GAP_MS)) return { send: false, reason: "too_soon_after_push" };
  }
  return { send: true, slot, localDay: lt.day, freq: arms.freq, copy: arms.copy };
}

// ─── Clip choice ─────────────────────────────────────────────────────────────
export type HighlightClip = {
  clipId: string;
  sourceUrl: string;
  category: string | null;
  postedAt: string;
  /** 0..1 quality from the generator (has a team / play name, clean text). */
  quality: number;
  saves?: number;
  likes?: number;
};

function normUrl(u: string): string {
  return u.trim().toLowerCase().replace(/^https?:\/\/(www\.|mobile\.)?/, "https://").replace("https://twitter.com/", "https://x.com/").replace(/[?#].*$/, "").replace(/\/+$/, "");
}

/** Best clip this coach hasn't been pushed and hasn't saved. Recent and high quality first,
 *  with a small per-coach shuffle so everyone doesn't get the same clip at the same slot. */
export function pickClip(clips: HighlightClip[], coach: CoachState, now: Date, slot: number): HighlightClip | null {
  const pushed = new Set(coach.pushedClipIds);
  const saved = new Set(coach.savedSourceUrls.map(normUrl));
  const ok = clips.filter((c) => !pushed.has(c.clipId) && !saved.has(normUrl(c.sourceUrl)));
  if (!ok.length) return null;
  const score = (c: HighlightClip) => {
    const ageDays = Math.max(0, (now.getTime() - new Date(c.postedAt).getTime()) / 86400000);
    const recency = Math.max(0, 1 - ageDays / 10);
    const pop = Math.min(1, ((c.saves ?? 0) + (c.likes ?? 0)) / 5);
    const jitter = (fnv1a(coach.userId + ":" + slot + ":" + c.clipId) % 1000) / 1000 * 0.35;
    return c.quality * 1.2 + recency * 0.8 + pop * 0.3 + jitter;
  };
  return ok.slice().sort((a, b) => score(b) - score(a))[0];
}

// ─── Copy ────────────────────────────────────────────────────────────────────
export const TITLE_MAX = 40;
export const BODY_MAX = 90;

export type LineFacts = {
  team: string | null;       // only if it appears in the post text
  play: string | null;       // short play name from the post text, e.g. "flea flicker"
  category: string | null;
  hook: string | null;       // optional LLM phrase, e.g. "crazy trick play"
};

/** "Coach Widdon" -> "Widdon"; "" when unknown. */
export function coachLastName(raw: string | null | undefined): string {
  const full = String(raw ?? "").replace(/^\s*(head\s+)?coach\b[\s.,:;-]*/i, "").replace(/\s+/g, " ").trim().slice(0, 24);
  const suffixes = new Set(["jr", "sr", "ii", "iii", "iv"]);
  const words = full.split(" ").filter(Boolean);
  if (words.length >= 2) { while (words.length > 1 && suffixes.has(words[words.length - 1].replace(/[.,]+$/, "").toLowerCase())) words.pop(); }
  let n = words.length >= 2 ? words[words.length - 1].replace(/,+$/, "") : (words[0] ?? "");
  if (n && n === n.toLowerCase()) n = n.charAt(0).toUpperCase() + n.slice(1);
  return n;
}

const article = (w: string) => (/^[aeiou]/i.test(w) ? "an" : "a");
const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const CAT_PHRASE: Record<string, string> = {
  "trick plays": "trick play", "play action": "play-action pass", "pressure & blitz": "blitz", "screen game": "screen",
  "pass coverage": "coverage look", "defense": "defensive play", "run defense": "run fit", "pass plays": "pass play",
  "run plays": "run play", "gap schemes": "gap scheme", "screen": "screen", "rub routes": "rub route", "jet & sweep": "sweep",
  "quick game": "quick-game throw", "shot plays": "shot play", "deep shots": "deep shot", "outside zone": "outside zone run",
  "inside zone": "inside zone run", "qb runs": "QB run", "trap & iso": "trap play", "rpos": "RPO", "glance rpo": "glance RPO",
  "peek rpo": "peek RPO", "seam rpo": "seam RPO", "bubble rpo": "bubble RPO", "option": "option play", "fronts & technique": "defensive front",
  "field goals": "field goal", "returns": "return", "punt & kick": "kick play",
};
const DEFENSE = /coverage|blitz|pressure|defense|fronts|run fit/;

/** "a screen", "an RPO", "a Cover 1 look". */
export function playPhrase(play: string | null, category: string | null): string {
  const p = (play ?? "").trim();
  if (/^cover \d$/i.test(p)) return p.replace(/^c/i, "C") + " look";
  if (/^power$/i.test(p)) return "power play";
  if (/^pressure$/i.test(p)) return "pressure package";
  if (/^flood$/i.test(p)) return "flood concept";
  if (/^counter$/i.test(p)) return "counter play";
  if (/^pressure & blitz$/i.test(p)) return "blitz";
  if (/^fronts & technique$/i.test(p)) return "defensive front";
  if (/^jet & sweep$/i.test(p)) return "sweep";
  if (p && !/^(pass coverage|defense|fronts & technique|pass plays?)$/i.test(p)) return p;
  const c = (category ?? "").trim().toLowerCase();
  return CAT_PHRASE[c] ?? "play";
}
const withArticle = (w: string) => (/^(RPO|RPO |NFL)/.test(w) ? "an " : article(w) + " ") + w;
const MEASURED = "{last_name}".length - "Thompson".length;

function fit(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > 10 ? cut.slice(0, sp) : cut).replace(/[,;:\-–]+$/, "") + "…";
}

/** One emoji per highlight title, chosen from the clip's category (or its play if uncategorized). */
function emojiForLabel(label: string | null | undefined): string | null {
  const s = (label ?? "").toLowerCase().replace(/[-_]+/g, " ");
  if (!s.trim()) return null;
  if (/\btrick|flea flick|throwback|double pass|philly special|fake punt|fake field goal/.test(s)) return "🎯";
  if (/defen[sc]|coverage|pressure|\bfronts?\b|blitz|\bcover\b|bracket|run fit/.test(s)) return "🛡️";
  if (/\brpos?\b|play action|bootleg|\bpap\b/.test(s)) return "🔥";
  if (/screen|shot play|deep shot/.test(s)) return "🎯";
  if (/pass|quick game|route|\bmesh\b|\bsmash\b|\bflood\b/.test(s)) return "🏈";
  if (/\bruns?\b|\brun game\b|\bqb run|\bzone\b|\bgap|\btrap\b|\biso\b|counter|\bpower\b|\bduo\b|sweep|\btoss\b|pin and pull|jet/.test(s)) return "💪";
  return null;
}

export function highlightEmoji(f: { category?: string | null; play?: string | null }): string {
  return emojiForLabel(f.category) ?? (f.category && /field goal|returns?|punt|kick/.test(f.category.toLowerCase()) ? "🏈" : emojiForLabel(f.play)) ?? "🏈";
}

const TITLE_EMOJI = /(?:\p{Extended_Pictographic}|\p{Emoji_Presentation}|\p{Regional_Indicator}|[\uFE0F\u200D\u20E3\u{1F3FB}-\u{1F3FF}])/gu;

export function hasEmoji(s: string): boolean {
  return new RegExp(TITLE_EMOJI.source, "u").test(s);
}

export function stripEmoji(s: string): string {
  if (!hasEmoji(s)) return s;
  return s.replace(TITLE_EMOJI, " ").replace(/\s+/g, " ").trim();
}

/** Visible length: the ending emoji counts as one character. */
export function titleLength(s: string): number {
  const t = s.replace("{last_name}", "Thompson");
  const m = t.match(/ (🎯|🔥|🛡️|💪|🏈|🤝|✅)$/u);
  return m ? [...t.slice(0, t.length - m[0].length)].length + 2 : [...t].length;
}

/** Shorten the wording before giving it a single ending emoji; the emoji never gets cut off. */
export function withTitleEmoji(title: string, emoji: string, fallback?: string): string {
  let t = stripEmoji(title).trim();
  const max = TITLE_MAX - 2;
  const len = (s: string) => s.replace("{last_name}", "Thompson").length;
  const steps: ((s: string) => string)[] = [
    (s) => s.replace(/^Have you (seen|noticed) (that|this) /, "Seen $2 "),
    (s) => s.replace(/ yet\?$/, "?"),
    (s) => s.replace(/^Coach [^,:]+, /, (m) => m.replace(/, $/, ": ")),
    (s) => s.replace(/^Coach [^,:]+: here's /, (m) => m.replace(": here's", ",")),
    (s) => s.replace(/\b(a|an) (.+) worth saving$/, (_m, _a, play) => "watch this " + play),
  ];
  for (const step of steps) {
    if (len(t) <= max) break;
    t = step(t);
  }
  if (len(t) > max && /^Coach\b[^,:]*[,:] /.test(t)) {
    const rest = t.replace(/^Coach\b[^,:]*[,:] /, "");
    t = "Coach, " + rest;
  }
  if (len(t) > max && fallback) t = stripEmoji(fallback);
  if (len(t) > max && /^Coach\b[^,:]*[,:] /.test(t)) t = "Coach, " + t.replace(/^Coach\b[^,:]*[,:] /, "");
  if (len(t) > max) {
    const words = t.split(" ");
    while (words.length > 1 && len(words.join(" ")) > max) words.pop();
    t = words.join(" ").replace(/[,;:\-–]+$/, "");
    if (len(t) > max) t = t.slice(0, max);
  }
  return t ? t + " " + emoji : emoji;
}

/**
 * Build the notification for one wording arm. Falls back gracefully when team or play is unknown.
 * coachName may be the literal "{last_name}" to produce a template stored in push_highlight_lines;
 * fillCoach() swaps in the real last name at send time.
 */
export type HighlightMsg = { title: string; body: string };
export function buildHighlightCopy(arm: CopyArm, f: LineFacts, coachName?: string | null): HighlightMsg {
  const team = f.team ? f.team.trim() : null;
  const phrase = playPhrase(f.play, f.category);
  const defense = DEFENSE.test(((f.category ?? "") + " " + phrase).toLowerCase());
  const verb = defense ? "showed" : "ran";
  const max = TITLE_MAX - 2; // reserve a space and one emoji
  let title = "", body = "";
  if (arm === "W1") {
    // Question hook: "Have you seen that TCU flea flicker? 🎯"
    const opts = [
      team ? "Have you seen that " + team + " " + phrase + "?" : "Have you seen this " + phrase + "?",
      team ? "Seen that " + team + " " + phrase + " yet?" : "Seen this " + phrase + " yet?",
      team ? "Seen that " + team + " " + phrase + "?" : "Seen this " + phrase + "?",
      team ? team + ": " + phrase + "?" : cap(phrase) + "?",
      team ? "Seen that " + team + " play?" : "Seen this play yet?",
    ];
    title = opts.find((o) => o.length <= max) ?? "Seen this play yet?";
    body = "Tap to watch it, then save it to your Playbook.";
  } else if (arm === "W2") {
    // Statement hook: "Alabama ran a crazy trick play 🎯"
    const hype = f.hook && !defense ? f.hook : null;
    const thing = hype ?? phrase;
    const opts = team
      ? [team + " " + verb + " " + withArticle(thing), team + " " + verb + " " + withArticle(phrase), team + ": " + withArticle(phrase), team + ": " + phrase]
      : [cap(withArticle(phrase)) + " worth watching", "A play worth watching"];
    title = opts.find((o) => o.length <= max) ?? "A play worth watching";
    body = "Tap to watch." + (team && hype && phrase !== hype && !hype.includes(phrase) && !phrase.includes(hype) ? " It's " + withArticle(phrase) + "." : "") + " Save it to your Playbook if you like it.";
    if (body.length > BODY_MAX) body = "Tap to watch and save it to your Playbook.";
  } else {
    // Coach angle: "Coach {last name}, save this {category}"
    const last = coachName === "{last_name}" ? "{last_name}" : coachLastName(coachName);
    const who = last ? "Coach " + last : "Coach";
    const opts = [
      who + ", here's " + withArticle(phrase) + " worth saving",
      who + ", " + withArticle(phrase) + " worth saving",
      who + ", watch this " + phrase,
      who + ": " + phrase + " worth saving",
      who + ", see this " + phrase,
      who + ": " + phrase,
      "Coach, " + withArticle(phrase) + " worth saving",
      "Coach, watch this " + phrase,
      "Coach, watch this play",
    ];
    const len = (o: string) => o.replace("{last_name}", "Thompson").length;
    title = opts.find((o) => len(o) <= max) ?? opts[opts.length - 1];
    body = (team ? team + " " + (defense ? "shows" : "runs") + " it here. " : "") + "Tap to watch and save it to your Playbook.";
  }
  return { title: withTitleEmoji(title, highlightEmoji(f)), body: fit(stripEmoji(body), BODY_MAX) };
}

/** Swap the stored {last_name} placeholder for the coach's last name (or drop it). */
export function fillCoach(msg: HighlightMsg, coachName: string | null | undefined, facts?: Partial<LineFacts>, arm?: CopyArm): HighlightMsg {
  const last = coachLastName(stripEmoji(coachName ?? ""));
  let title = last ? msg.title.replace("{last_name}", last) : msg.title.replace(/Coach \{last_name\}/g, "Coach");
  const existing = title.match(/ (🎯|🔥|🛡️|💪|🏈)$/u)?.[1];
  const emoji = facts ? highlightEmoji(facts) : existing ?? "🏈";
  if (titleLength(title) > TITLE_MAX || [...stripEmoji(title)].length > TITLE_MAX - 2) {
    // Rebuild older cached lines that are too long once the emoji is added.
    if (facts && arm) {
      const rebuilt = buildHighlightCopy(arm, {
        team: facts.team ?? null, play: facts.play ?? null, category: facts.category ?? null, hook: facts.hook ?? null,
      }, last ? "Coach " + last : "");
      title = rebuilt.title;
    }
  }
  return { title: withTitleEmoji(title, emoji), body: stripEmoji(msg.body) };
}

/** Push payload. url is what the PLA-66 native tap patch forwards to the web as pb-deep-link. */
export function highlightPayload(clip: { clipId: string; sourceUrl: string }, freq: FreqArm, copy: CopyArm, sendId: string) {
  const v = variantLabel(freq, copy);
  const q = "clip_id=" + encodeURIComponent(clip.clipId) + "&pk=highlight&pv=" + v + "&hf=" + freq + "&hw=" + copy + "&hs=" + encodeURIComponent(sendId);
  return {
    kind: "highlight", pk: "highlight", pv: v, variant: v, flag: HIGHLIGHT_FLAG_KEY,
    freq_arm: freq, copy_arm: copy, clip_id: clip.clipId, source_url: clip.sourceUrl, send_id: sendId,
    url: "playsave://feed?" + q,
  };
}
