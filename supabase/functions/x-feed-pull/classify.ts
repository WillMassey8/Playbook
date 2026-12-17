// PLA-36 football clip classifier: keeps play/scheme clips, files them under the app's save-sheet taxonomy.
// Shared by the x-feed-pull edge function and the box research script. Pure functions, no I/O.

export type Category = { name: string; parent: string | null };

// Order matters: the first subcategory rule that matches wins.
const SUB_RULES: Array<{ name: string; parent: string; re: RegExp }> = [
  { name: "Bubble RPO", parent: "RPOs", re: /\bbubble\b[^.]{0,30}\b(rpos?|read)\b|\brpos?\b[^.]{0,30}\bbubble\b/i },
  { name: "Glance RPO", parent: "RPOs", re: /\bglance\b/i },
  { name: "Peek RPO", parent: "RPOs", re: /\b(peek|pop pass|alert)\b[^.]{0,30}\b(rpos?|read|throw)\b|\bpop pass\b/i },
  { name: "Seam RPO", parent: "RPOs", re: /\bseam\b[^.]{0,30}\brpos?\b|\brpos?\b[^.]{0,30}\bseam\b/i },
  { name: "Trick Plays", parent: "", re: /\b(trick play|flea flicker|flea-flicker|double pass|hook and lateral|hook & lateral|philly special|statue of liberty|fumblerooski|fake punt|fake field goal|fake fg|throwback|reverse pass|halfback pass|wr pass|receiver pass|onside)\b/i },
  { name: "Screen Game", parent: "Pass Plays", re: /\b(screen|tunnel|bubble|swing pass|slip screen|jailbreak|rocket screen|now screen|smoke)\b/i },
  { name: "Play Action", parent: "Pass Plays", re: /\b(play[- ]action|pa pass|pa boot|boot(leg)?|naked|keeper|pa post|pa cross|yankee concept|yankee)\b/i },
  { name: "Rub Routes", parent: "Pass Plays", re: /\b(mesh|rub|pick play|switch release|cross(ers|ing)? concept|shallow cross|drive concept|snag|switch concept|china concept)s?\b/i },
  { name: "Shot Plays", parent: "Pass Plays", re: /\b(shot play|deep shot|four verts|4 verts|verticals|go ball|fade|post[- ]wheel|wheel route|smash|dagger|sail concept|flood|deep post|corner route|seam route|y[- ]cross|levels|scissors|deep cross|double move|sluggo|chip shot)\b/i },
  { name: "Quick Game", parent: "Pass Plays", re: /\b(quick game|slant|hitch|stick concept|stick|quick out|spacing|curl[- ]flat|speed out|out route|quick pass|stick[- ]nod|choice route|option route|spot concept|y[- ]option)\b/i },
  { name: "Option", parent: "Run Plays", re: /\b(triple option|speed option|midline|veer|loaded option|load option|pitch phase|inverted veer|flexbone|wing[- ]t option)\b/i },
  { name: "QB Runs", parent: "Run Plays", re: /\b(qb power|qb counter|qb draw|qb sneak|qb run|quarterback run|zone read|read option|power read|qb iso|qb sweep|designed qb)\b/i },
  { name: "Gap Schemes", parent: "Run Plays", re: /\b(power|counter|gt counter|g\/t counter|counter trey|duo|puller|pulling guard|power o|power g|down block|kick[- ]out|buck sweep|belly)s?\b/i },
  { name: "Jet & Sweep", parent: "Run Plays", re: /\b(jet sweep|jet motion|sweep|toss|end around|orbit|fly sweep|speed sweep|pin[- ]and[- ]pull|pin and pull|crack toss)\b/i },
  { name: "Trap & Iso", parent: "Run Plays", re: /\b(trap|iso|lead play|fb lead|fullback lead|wham)s?\b/i },
  { name: "Outside Zone", parent: "Run Plays", re: /\b(outside zone|wide zone|stretch|mid[- ]zone|oz)\b/i },
  { name: "Inside Zone", parent: "Run Plays", re: /\b(inside zone|split zone|iz|zone run|zone scheme|zone split)s?\b/i },
];

const RPO_RE = /\b(rpo|run[- ]pass option)s?\b/i;
const PASS_RE = /\b(route|concept|pass(ing)? game|coverage beater|vs cover|beats cover|cover [0-6]|throw|qb read|progression|pass pro|protection)\b/i;
const RUN_RE = /\b(run game|run scheme|run play|zone|gap scheme|blocking scheme|ol |o-line|offensive line|double team|combo block)\b/i;

// A clip must name at least one scheme / teaching term to count as a football play clip.
const FOOTBALL_RE = /\b(rpo|zone|counter|power|duo|trap|iso|sweep|toss|option|midline|veer|screen|play[- ]action|boot(leg)?|mesh|smash|flood|dagger|four verts|4 verts|slant|hitch|stick|fade|wheel|post|corner route|seam|concept|route|coverage|cover [0-6]|cover-[0-6]|quarters|tampa 2|man coverage|zone coverage|match|blitz|pressure|sim pressure|creeper|fire zone|stunt|twist|front|odd front|tite|3-3|4-2-5|3-4|4-3|nickel|dime|safety|linebacker|lb |dl |d-line|ol |o-line|offensive line|defensive line|pass pro|protection|block(ing)?|pull|kick[- ]out|motion|shift|formation|trips|bunch|empty|pistol|shotgun|under center|wing[- ]t|flexbone|spread|air raid|play call|playcall|install|film|all-22|all 22|breakdown|coaching point|teaching|drill|technique|footwork|leverage|read|scheme|play design|trick play|red zone|goal line|3rd down|third down|punt|kickoff|special teams|field goal|onside|release|naked|slider|short yardage|flow|ball security|pass rush|rush move|get[- ]off|stance|hand placement|press technique|bail technique|diesel|y[- ]cross|wildcat|personnel|11 personnel|12 personnel|21 personnel|pocket|shallow|spacing|variation|dropback|drop back)s?\b/i;

// Not play clips: betting, video games, recruiting/hype, pressers.
const REJECT_RE = /\b(parlay|odds|\+ev|anytime td|prop(s)? pick|best bet|sportsbook|fanduel|draftkings|prizepicks|underdog fantasy|betting|wager|madden|cfb ?2[5-9]|college football 2[5-9]|ultimate team|\bmut\b|dynasty mode|gameplan(s)? (for|in) cfb|offer from|blessed to receive|committed|commitment|recruitment open|ncaa id|class of 20\d\d|c\/o 20\d\d|gpa|giveaway|subscribe|promo code|merch|press conference|presser|postgame interview|pregame interview|podcast episode|full episode|watch live|tickets|promotion|discount|use code|link in bio|register now|sign up now|on sale|% off|live clinics?)\b|\$\d+/i;

export function normalizeText(t: string): string {
  return (t || "").replace(/https?:\/\/\S+/g, " ").replace(/[#@]/g, " ").replace(/\s+/g, " ").trim();
}

export function isFootballPlayClip(text: string): boolean {
  const t = normalizeText(text);
  if (!t) return false;
  if (REJECT_RE.test(t)) return false;
  return FOOTBALL_RE.test(t);
}

/** Category name for the feed (subcategory when one matches, else the top-level), or null for General. */
const DEF_TERMS = /\b(cover [0-6]|cover-[0-6]|coverage|rotation|rotates?|blitz|pressure|creeper|sim pressure|fire zone|stunt|twist|safety|safeties|corner ?back|cb|db|lb|linebacker|edge rusher|edge|dl|d-line|defensive|defense|dc|front|run fit|fits|tackl\w*|press|bail|covering|pass rush|rusher|sack)\b/gi;
const OFF_TERMS = /\b(rpo|zone run|inside zone|outside zone|split zone|counter|power|duo|sweep|toss|option|screen|play[- ]action|boot|naked|mesh|smash|flood|dagger|verts|slant|hitch|stick|fade|wheel|concept|qb|quarterback|oc|offense|offensive|run game|pass game|route|motion|formation|bunch|trips|empty|pistol|wildcat|o-line|ol|oline|pull|kick[- ]out|block\w*|receiver|wr|te|rb)\b/gi;


// ── Special teams / defense (PLA-36 round 2) ────────────────────────────────
const ST_RE = /\b(special teams|punt(s|er|ers|ing)?|kickoffs?|kick[- ]?offs?|kick returns?|punt returns?|returners?|field goals?|extra points?|onside|long snappers?|gunners|kickers?)\b|\b(FGs?|PATs?)\b/;
const TRICK_FAKE_RE = /\b(trick play|flea flicker|flea-flicker|fake punt|fake field goal|fake fg|fake kick|onside|fumblerooski|philly special|statue of liberty|double pass|hook and lateral)\b/i;
const DEF_SUBS: Array<{ name: string; re: RegExp }> = [
  { name: "Pressure & Blitz", re: /\b(blitz(es|ing)?|pressures?|creepers?|stunts?|twists?|sim(ulated)? pressures?|fire zone|pass rush(er|ers)?|rush(ing)? (lane|plan|move)s?|sacks?|zero blitz)\b/i },
  { name: "Run Defense", re: /\b(run fits?|run defense|stop(ping)? the run|spill|force player|gap integrity|pursuit|box defender|run[- ]stopp(er|ing))\b/i },
  { name: "Pass Coverage", re: /\b(cover[- ]?[0-6]|cover ?[0-9] ?match|coverage|quarters|quarter-quarter-half|tampa 2|palms|poach|robber|man (coverage|to man|press)|man[- ]match|press (man|technique|coverage)|bail|zone coverage|rotat(e|es|ion|ions)|disguise|safeties?|corner ?backs?|cbs?|dbs?|deep (half|third)|double move|pattern match|match coverage|2[- ]man)\b/i },
  { name: "Fronts & Technique", re: /\b(odd (front|flex|spacing)|tite front|3-3|4-2-5|3-4|4-3|stack|front|alignment|technique|stance|get[- ]?off|hand (placement|fighting)|footwork|drills?|leverage|d[- ]?line|dl|linebackers?|lbs?|edge|nose|tackle box|block shed|read keys?|key reading|tackling)\b/i },
];
const DEF_TOP: Category = { name: "Defense", parent: null };
const ST_SUBS: Array<{ name: string; re: RegExp }> = [
  { name: "Field Goals", re: /\b(field goals?|extra points?|kickers?)\b|\b(FGs?|PATs?)\b/ },
  { name: "Returns", re: /\b(returns?|returner|return (man|team|scheme)|punt return|kick(off)? return|wedge)\b/i },
  { name: "Punt & Kick", re: /\b(punt(s|er|ing)?|kickoffs?|kick[- ]?offs?|gunner|long snapper?|coverage lanes?|punt (team|protection|coverage|block)|directional|onside)\b/i },
];

export function categorize(text: string): Category | null {
  const t = normalizeText(text);
  if (TRICK_FAKE_RE.test(t)) return { name: "Trick Plays", parent: null };
  if (ST_RE.test(t)) {
    for (const s of ST_SUBS) if (s.re.test(t)) return { name: s.name, parent: "Special Teams" };
    return { name: "Special Teams", parent: null };
  }
  const def = (t.match(DEF_TERMS) || []).length, off = (t.match(OFF_TERMS) || []).length;
  if (def > off) {
    for (const s of DEF_SUBS) if (s.re.test(t)) return { name: s.name, parent: "Defense" };
    return DEF_TOP;
  }
  const rpo = RPO_RE.test(t);
  for (const r of SUB_RULES) {
    if (!r.re.test(t)) continue;
    if (r.parent === "RPOs" && !rpo && r.name !== "Peek RPO") continue;
    if (r.name === "Peek RPO" && !rpo && !/\bpop pass\b/i.test(t)) continue;
    // A screen / quick-game word inside an RPO post files under RPOs.
    if (rpo && (r.parent === "Pass Plays" || r.parent === "Run Plays")) return { name: "RPOs", parent: null };
    return { name: r.name, parent: r.parent || null };
  }
  if (rpo) return { name: "RPOs", parent: null };
  if (PASS_RE.test(t) && !/\b(defense|defensive|dc|coverage|blitz|pressure)\b/i.test(t)) return { name: "Pass Plays", parent: null };
  if (RUN_RE.test(t) && !/\b(defense|defensive|dc|run fit|fits)\b/i.test(t)) return { name: "Run Plays", parent: null };
  return null;
}

// ── PLA-36 Dec 16: keep ONLY real football play clips ──
// Will (Dec 16, 9:50 PM CT): "there's still a lot of non-play videos in the feed — podcasts, people talking on a
// podcast, and random football content". Real play = game/practice film of a play (all-22, end zone, broadcast replay),
// a coach breaking down actual play film, or a drawn-up play diagram paired with the play.
// Non-play = podcasts, talking heads, interviews, press conferences, studio/film-room shows, clinic talks and
// presentations, drills, technique lessons, promos, player hype, motivational clips. Strict: when unsure, drop.
const NONPLAY_TEXT: Array<[string, RegExp]> = [
  ["podcast_show", /\b(podcasts?|pods?|episodes?|ep\.? ?\d+|interview(s|ed|ing)?|pressers?|press conference|media availability|live stream|livestream|streaming|watch live|(x |twitter )?spaces (with|tonight|tomorrow|recording)|hosted spaces|webinar|q&a|panel|studio|debates?|reaction videos?|reacts to|film room (with|show)|talk show|radio show|sit[- ]down interview|joins (us|the|me)|joined (us|the|me)|guest)\b/i],
  ["clinic_talk", /(?<!putting on a )(?<!put on a )\b(head |assistant |position |offensive |defensive )?(coach|coordinator)\b[^.]{0,30}\b(on|explains?|shares?|breaks down how|talks?|discusses)\b|\b\w+ \| (ol|dl|db|lb|qb|rb|wr|te|st|ol coach|db coach|head coach|offensive coordinator|defensive coordinator)\b|\b(clinics?|lecture|presentations? (from|by|on)|whiteboard wednesday|oc school|school #\d|academy \||tomorrow night|tonight|thank you to everyone|joined us|shares (how|why|a|his|her|an|the)|explains|reflects|discuss(ed|es|ing)?|talking (offensive|defensive|football)|talks about|guide to|mastering|o-?line coaches|coaches, what if|\(database\)|film studio)\b/i],
  ["drill", /(?<!minute )(?<!scramble )\b(drills?|indy|individual period|motion period|gauntlet|guantlet|bosu|sled|half[- ]?line|practice (structure|plan|expectations|circuit)|turnover circuit|automatic drill|circuit)\b/i],
  ["technique_lesson", /\b(how to|keys? for|\d+ keys|stance & start|stance &amp; start|tips|common .* mistake|technique tuesday|teaching the details|progression \||master the|#1 rule|rule to|shows off|get to his toes|attack leverage|active hands)\b|🔑|‼️|✅/i],
  ["promo", /\b(in case you missed|dropping (tonight|tomorrow|at|this|a|part)|i'?m dropping|join us|sign up|register|(?<!of )course|membership|training package|command trainer|link in bio|available in|mega drive|use code|early bird|tickets|subscribe|new episode|full video|youtube|teach tape|free download\w*|preview drops|ever wonder)\b|🧪|👻/i],
  ["question_hook", /\bhow (are|do|should|does|can) (you|a|coaches)\b|\bwhy linebackers\b|\bsecret to\b|\bwho is the best\b|\bdid they get it right\b/i],
  ["recruiting_hype", /\b(recruit(ing|s)?|(scholarship |nil )?offers? (from|to)|received an offer|highlight tape|mixtape|committed|commitment|transfer portal|draft stock|injury update|injury report|who'?s next|clear leader|difference maker)\b/i],
  ["motivation", /\b(no place for nice guys|define success|asst coach|assistant coach(es)?|block out the noise|never too early)\b/i],
  ["talk_promo", /\b(academy|symposium|featured (tony|in|by)|i share|explain how|breaks down how|webinar|read it here|link in reply|presented by|sponsored)\b/i],
  ["system_explainer", /\b(adjustable tags|capped vs\.? uncapped|academy \||what❓|why❓)\b|❓/i],
];

export type MediaInfo = { duration_ms?: number | null; thumb?: ThumbFeatures | null; handle?: string | null };
export type ThumbFeatures = { green: number; white: number; turf: number; top3: number; ar: number };

// Accounts whose poster frames are play diagrams / tracking graphics (white or dark background), verified in the Dec 16 audit.
const DIAGRAM_ACCOUNTS = new Set(["the_ballmanac", "patward71", "playdesignerpro", "pavel_vab", "lonestarclinic1"]);

/** Returns a reason string when the clip is NOT a real play clip, else null. */
export function nonPlayReason(text: string, media: MediaInfo = {}): string | null {
  const t = normalizeText(text);
  const tt = t.replace(/\bclinic (example|on how)\b/gi, "example").replace(/\blast night\b/gi, " ").replace(/\bshowing how to\b/gi, "showing how").replace(/\b(greatest|great) show on turf\b/gi, " ");
  for (const [name, re] of NONPLAY_TEXT) if (re.test(tt)) return name;
  const dur = media.duration_ms;
  // No duration = we could not confirm it is a video clip of a play (deleted / unavailable post): drop.
  if (typeof dur !== "number" || !(dur > 0)) return "no_duration";
  if (dur < 3000) return "too_short";
  // Long videos are podcasts, shows, clinic talks or cut-up reels: drop (strict).
  if (dur > 150_000) return "too_long";
  const f = media.thumb;
  const handle = (media.handle ?? "").toLowerCase();
  if (f) {
    // Portrait poster frame with little turf = talking head / promo card / show graphic.
    if (f.ar < 0.95 && f.turf < 0.25 && f.white < 0.35) return "thumb_not_field";
  }
  return null;
}
