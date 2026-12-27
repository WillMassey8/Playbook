import React from "react";

/**
 * Category covers: one play diagram per category, in the Madden play-art style Will picked.
 * Dark forest card, chalk players and X's, orange routes with small filled arrowheads,
 * chalk ball-carrier path, thin light-green line of scrimmage.
 * Shown when a category has no saved clip yet; saved clips still show their own thumbnails.
 * Same art on My Playbook and the Staff playbook.
 *
 * Field geometry (high-school field, drawn to scale): 53 1/3 yd wide.
 *   sidelines x=4 and x=96  ->  1 yd = 1.725 units
 *   hash marks 17.78 yd from each sideline -> x = 34.7 and 65.3 (2 ft long ticks)
 *   yard lines every 5 yd -> 8.6 units apart
 */

type Theme = {
  bg: string;
  line: string;          // yard lines
  hash: string;
  los: string;
  oStroke: string; oFill: string;
  xStroke: string;
  sqStroke: string; sqFill: string;
  route: string;         // pass routes
  carry: string;         // ball carrier / run path
  block: string;
  motion: string;
  throwLine: string;
  def: string;           // defensive drops / blitz paths
  zoneFill: string; zoneStroke: string;
  sw: number;            // route stroke
  pw: number;            // player stroke
  r: number;             // player radius
};

const CHALK = "#F3F8F1", ORANGE = "#B84400";

// Madden play art: dark forest card, chalk players, orange routes, chalk carry path.
const T: Theme = {
  bg: "linear-gradient(180deg, #12301C 0%, #0B2414 100%)", line: "rgba(243,248,241,0.10)", hash: "rgba(243,248,241,0.22)",
  los: "rgba(150,214,160,0.75)",
  oStroke: CHALK, oFill: "rgba(11,36,20,0.9)", xStroke: CHALK, sqStroke: CHALK, sqFill: "rgba(11,36,20,0.9)",
  route: "#F08A3C", carry: CHALK, block: "rgba(243,248,241,0.85)", motion: "rgba(243,248,241,0.8)", throwLine: CHALK, def: "rgba(243,248,241,0.8)",
  zoneFill: "rgba(243,248,241,0.06)", zoneStroke: "rgba(243,248,241,0.28)",
  sw: 1.8, pw: 1.6, r: 3.5,
};

// ─── Field ───────────────────────────────────────────────────────────────────
function Field({ t, losY }: { t: Theme; losY: number }) {
  const yards: number[] = [];
  for (let y = losY - 8.625 * 6; y < 104; y += 8.625) if (y > -2) yards.push(y);
  const hashes: React.ReactNode[] = [];
  for (let y = losY - 8.625 * 6; y < 104; y += 1.725) {
    const k = Math.round((y - losY) / 1.725);
    if (Math.abs(k % 5) === 0 || y < -1) continue;
    hashes.push(<path key={"h" + k} d={`M33.2 ${y}H36.2M63.8 ${y}H66.8`} stroke={t.hash} strokeWidth={0.7} />);
  }
  return (
    <g>
      {yards.map((y, i) => <path key={i} d={`M4 ${y}H96`} stroke={t.line} strokeWidth={0.8} />)}
      {hashes}
      <path d="M4 0V100M96 0V100" stroke={t.line} strokeWidth={0.8} />
      <path d={`M4 ${losY}H96`} stroke={t.los} strokeWidth={1.1} />
    </g>
  );
}

// ─── Symbols ─────────────────────────────────────────────────────────────────
function O({ t, x, y }: { t: Theme; x: number; y: number; label?: string }) {
  return <circle cx={x} cy={y} r={t.r} fill={t.oFill} stroke={t.oStroke} strokeWidth={t.pw} />;
}
function Sq({ t, x, y }: { t: Theme; x: number; y: number }) {
  const s = t.r * 1.8;
  return <rect x={x - s / 2} y={y - s / 2} width={s} height={s} rx={0.4} fill={t.sqFill} stroke={t.sqStroke} strokeWidth={t.pw} />;
}
function X({ t, x, y }: { t: Theme; x: number; y: number; label?: string }) {
  const a = t.r * 0.95;
  return (
    <g stroke={t.xStroke} strokeWidth={t.pw + 0.2} strokeLinecap="round">
      <path d={`M${x - a} ${y - a}L${x + a} ${y + a}`} />
      <path d={`M${x + a} ${y - a}L${x - a} ${y + a}`} />
    </g>
  );
}

// ─── Paths ───────────────────────────────────────────────────────────────────
type Kind = "route" | "carry" | "motion" | "throw" | "def" | "drop";
function P({ t, d, kind = "route", end = "arrow", color }: { t: Theme; d: string; kind?: Kind; end?: "arrow" | "block" | "none"; color?: string }) {
  const c = color ?? (kind === "carry" ? t.carry : kind === "motion" ? t.motion : kind === "throw" ? t.throwLine : kind === "def" || kind === "drop" ? t.def : t.route);
  const dash = kind === "motion" ? "2.2 1.8" : kind === "throw" ? "1.2 1.8" : kind === "drop" ? "2.4 1.6" : undefined;
  const uid = "ca-madden";
  const marker = end === "arrow" ? `url(#${uid}-${kind === "carry" ? "carry" : kind === "throw" ? "throw" : kind === "def" || kind === "drop" ? "def" : kind === "motion" ? "motion" : "route"})` : undefined;
  return (
    <g>
      <path d={d} fill="none" stroke={c} strokeWidth={kind === "carry" ? t.sw + 0.3 : t.sw} strokeLinecap="round" strokeLinejoin="round"
        strokeDasharray={dash} markerEnd={marker} />
      {end === "block" && <BlockCap t={t} d={d} c={c} />}
    </g>
  );
}
// blocking "T": short perpendicular bar at the end of the path
function BlockCap({ t, d, c }: { t: Theme; d: string; c: string }) {
  const nums = d.match(/-?\d+(\.\d+)?/g)?.map(Number) ?? [];
  if (nums.length < 4) return null;
  const [x2, y2] = [nums[nums.length - 2], nums[nums.length - 1]];
  const [x1, y1] = [nums[nums.length - 4], nums[nums.length - 3]];
  const ang = Math.atan2(y2 - y1, x2 - x1) + Math.PI / 2;
  const L = 2.9;
  return <path d={`M${x2 - Math.cos(ang) * L} ${y2 - Math.sin(ang) * L}L${x2 + Math.cos(ang) * L} ${y2 + Math.sin(ang) * L}`} stroke={c} strokeWidth={t.sw} strokeLinecap="round" />;
}
function Zone({ t, cx, cy, rx, ry }: { t: Theme; cx: number; cy: number; rx: number; ry: number }) {
  return <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill={t.zoneFill} stroke={t.zoneStroke} strokeWidth={0.7} strokeDasharray="1.6 1.4" />;
}
function Ball({ x, y }: { t: Theme; x: number; y: number }) {
  return <ellipse cx={x} cy={y} rx={2.6} ry={1.6} fill="#C8763A" stroke={CHALK} strokeWidth={0.5} transform={`rotate(-20 ${x} ${y})`} />;
}
function Uprights() {
  const c = "#F2C14E";
  return <path d="M41 9V22M59 9V22M41 18H59M50 18V25" stroke={c} strokeWidth={1.6} strokeLinecap="round" fill="none" />;
}

function Markers({ t }: { t: Theme }) {
  const colors: Record<string, string> = { route: t.route, carry: t.carry, throw: t.throwLine, def: t.def, motion: t.motion };
  return (
    <defs>
      {Object.entries(colors).map(([k, c]) => (
        <marker key={k} id={`ca-madden-${k}`} viewBox="0 0 10 10" refX="7.5" refY="5" markerWidth="3.8" markerHeight="3.8" orient="auto">
          <path d="M0.5 0.8L9.5 5L0.5 9.2Z" fill={c} />
        </marker>
      ))}
    </defs>
  );
}

// ─── Formations ──────────────────────────────────────────────────────────────
const OL = [36.5, 43.25, 50, 56.75, 63.5];
function OLine({ t, y, labels = ["T", "G", "C", "G", "T"] }: { t: Theme; y: number; labels?: string[] }) {
  return <>{OL.map((x, i) => i === 2 ? <Sq key={x} t={t} x={x} y={y} /> : <O key={x} t={t} x={x} y={y} label={labels[i]} />)}</>;
}
function Shotgun({ t, los, wr = [17, 83], slot }: { t: Theme; los: number; wr?: [number, number]; slot?: number }) {
  return (
    <g>
      <OLine t={t} y={los + 3.6} />
      <O t={t} x={50} y={los + 14} label="Q" />
      <O t={t} x={58.5} y={los + 14.5} label="R" />
      <O t={t} x={wr[0]} y={los + 1.2} label="X" />
      <O t={t} x={wr[1]} y={los + 1.2} label="Z" />
      {slot != null && <O t={t} x={slot} y={los + 3.4} label="Y" />}
    </g>
  );
}

// ─── Plays ───────────────────────────────────────────────────────────────────
// L = line of scrimmage y for offensive diagrams
const L = 60;
type Draw = (t: Theme) => React.ReactNode;

const PLAYS: Record<string, Draw> = {
  // Pass Plays: shotgun, 6-man protection, X/Z verticals, slot out
  "1": t => (<g><Shotgun t={t} los={L} slot={73} />
    <P t={t} d={`M17 ${L + 1.2}V20`} /><P t={t} d={`M83 ${L + 1.2}V20`} />
    <P t={t} d={`M73 ${L + 3.4}V${L - 12}L86 ${L - 14}`} />
    <P t={t} kind="carry" d={`M50 ${L + 14}V${L + 19}`} end="none" /></g>),
  // Quick Game: double slant + hitch
  "2": t => (<g><Shotgun t={t} los={L} slot={27} />
    <P t={t} d={`M17 ${L + 1.2}V${L - 6}L31 ${L - 17}`} /><P t={t} d={`M83 ${L + 1.2}V${L - 6}L69 ${L - 17}`} />
    <P t={t} d={`M27 ${L + 3.4}V${L - 11}`} end="block" /></g>),
  // Rub Routes: mesh — two shallow crossers rub, slot sits
  "3": t => (<g><Shotgun t={t} los={L} slot={73} />
    <P t={t} d={`M17 ${L + 1.2}V${L - 7}H80`} /><P t={t} d={`M83 ${L + 1.2}V${L - 12}H22`} />
    <P t={t} d={`M73 ${L + 3.4}V${L - 4}L64 ${L - 12}`} end="block" /></g>),
  // Screen Game: RB slip screen left, OL release, WR stalk
  "4": t => (<g><Shotgun t={t} los={L} />
    <P t={t} kind="carry" d={`M58.5 ${L + 14.5}Q50 ${L + 19} 38 ${L + 17}T20 ${L + 8}`} />
    <P t={t} kind="throw" d={`M49 ${L + 16}L26 ${L + 11}`} />
    <P t={t} end="block" d={`M36.5 ${L + 3.6}L30 ${L - 1}L24 ${L - 3}`} />
    <P t={t} end="block" d={`M43.25 ${L + 3.6}L34 ${L - 2}`} />
    <P t={t} d={`M17 ${L + 1.2}V${L - 8}`} end="block" />
    <X t={t} x={24} y={L - 8} label="C" /></g>),
  // Play Action: fake handoff, Z deep post, X dig
  "5": t => (<g><OLine t={t} y={L + 3.6} /><O t={t} x={50} y={L + 10} label="Q" /><O t={t} x={50} y={L + 18} label="R" />
    <O t={t} x={17} y={L + 1.2} label="X" /><O t={t} x={83} y={L + 1.2} label="Z" /><O t={t} x={70.5} y={L + 3.6} label="Y" />
    <P t={t} kind="motion" d={`M50 ${L + 11}V${L + 16}`} end="none" />
    <P t={t} kind="carry" d={`M50 ${L + 10}L55 ${L + 14}L58 ${L + 18}`} end="none" />
    <P t={t} d={`M83 ${L + 1.2}V${L - 18}L60 22`} /><P t={t} d={`M17 ${L + 1.2}V${L - 16}H40`} /></g>),
  // Shot Plays: four verticals
  "6": t => (<g><Shotgun t={t} los={L} slot={27} /><O t={t} x={73} y={L + 3.4} label="Y" />
    <P t={t} d={`M17 ${L + 1.2}V16`} /><P t={t} d={`M27 ${L + 3.4}V16`} /><P t={t} d={`M73 ${L + 3.4}V16`} /><P t={t} d={`M83 ${L + 1.2}V16`} /></g>),
  // Run Plays: I-formation, RB downhill off the right guard
  "7": t => (<g><OLine t={t} y={L + 3.6} /><O t={t} x={50} y={L + 10} label="Q" /><O t={t} x={50} y={L + 17} label="F" /><O t={t} x={50} y={L + 24} label="R" />
    <O t={t} x={17} y={L + 1.2} label="X" /><O t={t} x={83} y={L + 1.2} label="Z" />
    <P t={t} kind="carry" d={`M50 ${L + 24}V${L + 15}L55 ${L + 8}L55.5 ${L - 2}L56 ${L - 24}`} />
    <X t={t} x={40} y={L - 4} label="T" /><X t={t} x={60} y={L - 4} label="T" /><X t={t} x={50} y={L - 12} label="M" /></g>),
  // Inside Zone: covered/uncovered rules, combo to backer, RB presses play-side A gap
  "8": t => (<g><Shotgun t={t} los={L} />
    <P t={t} kind="carry" d={`M58.5 ${L + 14.5}L54 ${L + 9}L53 ${L + 3}L53.5 ${L - 6}L54 ${L - 24}`} />
    <P t={t} end="block" d={`M56.75 ${L + 1}L60 ${L - 5}`} /><P t={t} end="block" d={`M63.5 ${L + 1}L60.5 ${L - 5}`} />
    <P t={t} end="block" d={`M50 ${L + 1}L46.5 ${L - 4}`} /><P t={t} end="block" d={`M43.25 ${L + 1}L40 ${L - 4}`} />
    <X t={t} x={61} y={L - 6} label="T" /><X t={t} x={45} y={L - 5} label="T" /><X t={t} x={60} y={L - 14} label="B" /></g>),
  // Outside Zone: all OL reach playside, RB stretches to the edge
  "9": t => (<g><Shotgun t={t} los={L} />
    <P t={t} kind="carry" d={`M58.5 ${L + 14.5}L66 ${L + 11}L74 ${L + 6}L79 ${L - 2}L82 ${L - 22}`} />
    {OL.map(x => <P key={x} t={t} end="block" d={`M${x} ${L + 1}L${x + 5} ${L - 3}`} />)}
    <X t={t} x={69} y={L - 4} label="E" /><X t={t} x={80} y={L - 7} label="S" /></g>),
  // Gap Schemes: Power — backside guard pulls and kicks out, RB follows
  "10": t => (<g><Shotgun t={t} los={L} />
    <P t={t} kind="carry" d={`M58.5 ${L + 14.5}L60 ${L + 8}L61 ${L + 2}L62 ${L - 6}L63 ${L - 24}`} />
    <P t={t} kind="motion" end="block" d={`M43.25 ${L + 5}L44 ${L + 10}L56 ${L + 9}Q64 ${L + 7} 68 ${L - 3}`} />
    <P t={t} end="block" d={`M63.5 ${L + 1}L66 ${L - 4}`} /><P t={t} end="block" d={`M56.75 ${L + 1}L55 ${L - 4}`} />
    <X t={t} x={69} y={L - 4} label="E" /><X t={t} x={54} y={L - 5} label="T" /></g>),
  // Trap & Iso: trap block on the first DL past the hole, FB lead
  "11": t => (<g><OLine t={t} y={L + 3.6} /><O t={t} x={50} y={L + 10} label="Q" /><O t={t} x={50} y={L + 17} label="F" /><O t={t} x={50} y={L + 24} label="R" />
    <P t={t} kind="carry" d={`M50 ${L + 24}V${L + 5}L46.5 ${L - 2}L46 ${L - 24}`} />
    <P t={t} end="block" d={`M50 ${L + 14}L47 ${L - 4}`} />
    <P t={t} kind="motion" end="block" d={`M63.5 ${L + 5}L62 ${L + 9}L50 ${L + 7}L43 ${L - 3}`} />
    <X t={t} x={42} y={L - 4} label="T" /><X t={t} x={57} y={L - 5} label="T" /></g>),
  // Jet & Sweep: jet motion across the formation, sweep to the edge
  "12": t => (<g><Shotgun t={t} los={L} />
    <O t={t} x={27} y={L + 3.4} label="Y" />
    <P t={t} kind="motion" d={`M27 ${L + 3.4}Q40 ${L + 4} 50 ${L + 8}T72 ${L + 9}`} end="none" />
    <P t={t} kind="carry" d={`M58.5 ${L + 14.5}Q66 ${L + 12} 72 ${L + 9}L82 ${L + 2}L86 ${L - 20}`} />
    <X t={t} x={84} y={L - 6} label="C" /></g>),
  // QB Runs: QB draw / power keep
  "13": t => (<g><Shotgun t={t} los={L} />
    <P t={t} kind="carry" d={`M50 ${L + 14}L52 ${L + 8}L57 ${L + 3}L59 ${L - 6}L60 ${L - 24}`} />
    <P t={t} kind="motion" d={`M58.5 ${L + 14.5}L64 ${L + 12}`} end="none" />
    <P t={t} end="block" d={`M56.75 ${L + 1}L60 ${L - 4}`} /><P t={t} end="block" d={`M63.5 ${L + 1}L68 ${L - 4}`} />
    <X t={t} x={62} y={L - 5} label="T" /><X t={t} x={71} y={L - 5} label="E" /></g>),
  // Option: QB reads the DE, pitch relationship with RB
  "14": t => (<g><OLine t={t} y={L + 3.6} /><O t={t} x={50} y={L + 10} label="Q" /><O t={t} x={40} y={L + 16} label="R" /><O t={t} x={60} y={L + 16} label="R" />
    <P t={t} kind="carry" d={`M50 ${L + 10}L58 ${L + 6}L66 ${L + 2}L70 ${L - 6}`} />
    <P t={t} kind="motion" d={`M60 ${L + 16}L72 ${L + 12}L78 ${L + 8}`} end="none" />
    <P t={t} kind="throw" d={`M69 ${L - 2}L77 ${L + 4}`} />
    <X t={t} x={72} y={L - 5} label="E" /><circle cx={72} cy={L - 5} r={5.6} fill="none" stroke={ORANGE} strokeWidth={1.1} /></g>),
  // RPOs: inside zone + glance/slant read
  "15": t => (<g><Shotgun t={t} los={L} slot={73} />
    <P t={t} kind="carry" d={`M58.5 ${L + 14.5}L54 ${L + 8}L53.5 ${L + 2}L54 ${L - 22}`} />
    <P t={t} d={`M83 ${L + 1.2}V${L - 6}L70 ${L - 16}`} />
    <P t={t} kind="throw" d={`M52 ${L + 12}L70 ${L - 12}`} />
    <X t={t} x={66} y={L - 9} label="B" /><circle cx={66} cy={L - 9} r={5.6} fill="none" stroke={CHALK} strokeWidth={1.1} /></g>),
  // Bubble RPO: zone + bubble screen to the slot
  "16": t => (<g><Shotgun t={t} los={L} /><O t={t} x={72} y={L + 3.4} label="Y" /><O t={t} x={79} y={L + 5} label="H" />
    <P t={t} kind="carry" d={`M58.5 ${L + 14.5}L54 ${L + 8}L53 ${L - 20}`} />
    <P t={t} d={`M79 ${L + 5}Q84 ${L + 9} 87 ${L + 4}L88 ${L - 12}`} />
    <P t={t} kind="throw" d={`M53 ${L + 13}L82 ${L + 7}`} />
    <P t={t} end="block" d={`M72 ${L + 1}L70 ${L - 6}`} /></g>),
  // Glance RPO: glance route behind the linebacker
  "17": t => (<g><Shotgun t={t} los={L} slot={27} />
    <P t={t} kind="carry" d={`M58.5 ${L + 14.5}L54 ${L + 8}L53 ${L - 20}`} />
    <P t={t} d={`M17 ${L + 1.2}V${L - 8}L34 ${L - 26}`} />
    <P t={t} kind="throw" d={`M48 ${L + 12}L33 ${L - 20}`} />
    <X t={t} x={36} y={L - 12} label="B" /></g>),
  // Peek RPO: peek the backer, throw the slant
  "18": t => (<g><Shotgun t={t} los={L} />
    <P t={t} kind="carry" d={`M58.5 ${L + 14.5}L55 ${L + 8}L56 ${L - 20}`} />
    <P t={t} d={`M83 ${L + 1.2}V${L - 5}L66 ${L - 17}`} />
    <X t={t} x={60} y={L - 11} label="M" /><circle cx={60} cy={L - 11} r={5.6} fill="none" stroke={CHALK} strokeWidth={1.1} /></g>),
  // Seam RPO: slot seam up the hash vs the safety
  "19": t => (<g><Shotgun t={t} los={L} slot={72} />
    <P t={t} kind="carry" d={`M58.5 ${L + 14.5}L54 ${L + 8}L53 ${L - 20}`} />
    <P t={t} d={`M72 ${L + 3.4}L68 ${L - 6}L66 16`} />
    <X t={t} x={64} y={L - 14} label="B" /><X t={t} x={76} y={22} label="S" /></g>),
  // Trick Plays: double reverse
  "20": t => (<g><Shotgun t={t} los={L} />
    <P t={t} kind="carry" d={`M50 ${L + 14}L58 ${L + 12}L60 ${L + 15}`} end="none" />
    <P t={t} kind="carry" d={`M58.5 ${L + 14.5}L70 ${L + 12}L80 ${L + 10}`} end="none" />
    <P t={t} kind="carry" d={`M83 ${L + 1.2}L78 ${L + 8}L60 ${L + 12}L38 ${L + 11}L24 ${L + 5}L18 ${L - 6}L16 ${L - 24}`} />
    <P t={t} end="block" d={`M17 ${L + 1.2}L22 ${L - 5}`} /></g>),
  // Defense: 4-3 front vs spread
  "21": t => { const D = 50; return (<g>
    <X t={t} x={33} y={D - 4} label="E" /><X t={t} x={45} y={D - 3} label="T" /><X t={t} x={55} y={D - 3} label="T" /><X t={t} x={67} y={D - 4} label="E" />
    <X t={t} x={38} y={D - 12} label="B" /><X t={t} x={50} y={D - 13} label="M" /><X t={t} x={62} y={D - 12} label="B" />
    <X t={t} x={17} y={D - 8} label="C" /><X t={t} x={83} y={D - 8} label="C" /><X t={t} x={40} y={D - 26} label="S" /><X t={t} x={60} y={D - 26} label="S" />
    <g opacity={0.55}><OLine t={t} y={D + 3.6} labels={["", "", "", "", ""]} /><O t={t} x={50} y={D + 13} /><O t={t} x={17} y={D + 1} /><O t={t} x={83} y={D + 1} /></g></g>); },
  // Pass Coverage: Cover 3, deep thirds
  "22": t => { const D = 64; return (<g>
    <Zone t={t} cx={20} cy={20} rx={15} ry={9} /><Zone t={t} cx={50} cy={17} rx={15} ry={9} /><Zone t={t} cx={80} cy={20} rx={15} ry={9} />
    <X t={t} x={18} y={D - 9} label="C" /><X t={t} x={82} y={D - 9} label="C" /><X t={t} x={50} y={20} label="$" />
    <P t={t} kind="drop" d={`M18 ${D - 12}L20 28`} /><P t={t} kind="drop" d={`M82 ${D - 12}L80 28`} />
    <X t={t} x={36} y={D - 11} label="B" /><X t={t} x={50} y={D - 12} label="M" /><X t={t} x={64} y={D - 11} label="B" />
    <P t={t} kind="drop" d={`M36 ${D - 13}L28 ${D - 22}`} /><P t={t} kind="drop" d={`M64 ${D - 13}L72 ${D - 22}`} />
    <X t={t} x={44} y={D - 3.5} label="T" /><X t={t} x={56} y={D - 3.5} label="T" /><X t={t} x={34} y={D - 4} label="E" /><X t={t} x={66} y={D - 4} label="E" />
    <g opacity={0.5}><OLine t={t} y={D + 3.6} labels={["", "", "", "", ""]} /><O t={t} x={17} y={D + 1} /><O t={t} x={83} y={D + 1} /></g></g>); },
  // Pressure & Blitz: MLB A-gap blitz + nickel edge
  "23": t => { const D = 56; return (<g>
    <X t={t} x={34} y={D - 4} label="E" /><X t={t} x={45} y={D - 3} label="T" /><X t={t} x={56} y={D - 3} label="T" /><X t={t} x={67} y={D - 4} label="E" />
    <X t={t} x={50} y={D - 12} label="M" /><P t={t} kind="def" color={ORANGE} d={`M51 ${D - 7}L52.5 ${D + 1}L53.5 ${D + 10}`} />
    <X t={t} x={76} y={D - 8} label="N" /><P t={t} kind="def" color={ORANGE} d={`M75 ${D - 3.5}L72 ${D + 2}L69 ${D + 10}`} />
    <X t={t} x={40} y={D - 11} label="B" /><X t={t} x={61} y={D - 12} label="B" />
    <g opacity={0.55}><OLine t={t} y={D + 3.6} labels={["", "", "", "", ""]} /><O t={t} x={50} y={D + 13} /><O t={t} x={58.5} y={D + 13.5} /></g></g>); },
  // Run Defense: gap fits, spill/box
  "24": t => { const D = 56; return (<g>
    <X t={t} x={34} y={D - 4} label="E" /><X t={t} x={45} y={D - 3} label="T" /><X t={t} x={56} y={D - 3} label="T" /><X t={t} x={67} y={D - 4} label="E" />
    <P t={t} kind="def" d={`M45 ${D - 1}L47 ${D + 4}`} end="block" /><P t={t} kind="def" d={`M56 ${D - 1}L54 ${D + 4}`} end="block" />
    <X t={t} x={41} y={D - 12} label="B" /><P t={t} kind="def" color={ORANGE} d={`M40.5 ${D - 7.5}L39.5 ${D + 5}`} />
    <X t={t} x={60} y={D - 12} label="B" /><P t={t} kind="def" color={ORANGE} d={`M60.5 ${D - 7.5}L61.5 ${D + 5}`} />
    <X t={t} x={50} y={D - 14} label="M" /><P t={t} kind="def" color={ORANGE} d={`M50 ${D - 9.5}V${D + 5}`} />
    <g opacity={0.55}><OLine t={t} y={D + 3.6} labels={["", "", "", "", ""]} /><O t={t} x={50} y={D + 13} /><O t={t} x={50} y={D + 20} />
      <P t={t} kind="motion" d={`M50 ${D + 18}V${D + 6}`} /></g></g>); },
  // Fronts & Technique: 3-4 front alignment with techniques
  "25": t => { const D = 56; return (<g>
    <X t={t} x={41} y={D - 3.5} label="E" /><X t={t} x={50} y={D - 3} label="N" /><X t={t} x={59} y={D - 3.5} label="E" />
    <X t={t} x={36} y={D - 12} label="B" /><X t={t} x={46} y={D - 13} label="M" /><X t={t} x={54} y={D - 13} label="M" /><X t={t} x={64} y={D - 12} label="B" />
    <X t={t} x={18} y={D - 7} label="C" /><X t={t} x={82} y={D - 7} label="C" />
    <g opacity={0.5}><OLine t={t} y={D + 3.6} labels={["", "", "", "", ""]} /></g></g>); },
  // Special Teams: kickoff coverage lanes
  "26": t => { const K = 84; return (<g>
    <path d={`M4 ${K - 8.625 * 4}H96`} stroke={t.line} strokeWidth={0.8} />
    {[14, 23, 32, 41, 59, 68, 77, 86].map(x => <O key={x} t={t} x={x} y={K} />)}
    <O t={t} x={50} y={K + 1} label="K" />
    {[14, 23, 32, 41, 59, 68, 77, 86].map(x => <P key={"r" + x} t={t} d={`M${x} ${K - 3.5}L${x + (x - 50) * 0.08} ${28 + Math.abs(50 - x) * 0.25}`} />)}
    <Ball t={t} x={50} y={K + 6} />
    <X t={t} x={50} y={12} label="R" /><X t={t} x={38} y={18} /></g>); },
  // Punt & Kick: punt protection, gunners release
  "27": t => (<g><OLine t={t} y={L + 3.6} /><O t={t} x={44} y={L + 10} /><O t={t} x={56} y={L + 10} /><O t={t} x={50} y={L + 24} label="P" />
    <O t={t} x={14} y={L + 1.2} label="G" /><O t={t} x={86} y={L + 1.2} label="G" />
    <P t={t} d={`M14 ${L - 2}V14`} /><P t={t} d={`M86 ${L - 2}V14`} />
    <P t={t} kind="throw" d={`M50 ${L + 3}L50 ${L + 21}`} end="none" />
    <X t={t} x={50} y={12} label="R" /><X t={t} x={42} y={L - 5} /><X t={t} x={58} y={L - 5} /></g>),
  // Returns: kick return lanes and wedge
  "28": t => { const D = 30; return (<g>
    <O t={t} x={50} y={90} label="R" /><O t={t} x={36} y={62} /><O t={t} x={45} y={65} /><O t={t} x={55} y={65} /><O t={t} x={64} y={62} />
    <O t={t} x={22} y={52} /><O t={t} x={78} y={52} />
    <P t={t} kind="carry" d={`M50 87V74L42 66L41 56L41 ${D - 14}`} />
    <P t={t} end="block" d={`M36 59L34 48`} /><P t={t} end="block" d={`M45 62L44 50`} />
    <X t={t} x={30} y={D} /><X t={t} x={50} y={D - 4} /><X t={t} x={70} y={D} /><X t={t} x={20} y={D + 6} /><X t={t} x={80} y={D + 6} /></g>); },
  // Field Goals: FG/PAT protection, holder, kicker
  "29": t => (<g><Uprights />
    <OLine t={t} y={L + 3.6} /><O t={t} x={30} y={L + 3.6} /><O t={t} x={70} y={L + 3.6} />
    <O t={t} x={50} y={L + 12} label="H" /><O t={t} x={50} y={L + 21} label="K" />
    <P t={t} kind="throw" d={`M50 ${L + 9}Q52 ${L - 10} 50 26`} />
    <X t={t} x={40} y={L - 4} /><X t={t} x={60} y={L - 4} /><X t={t} x={50} y={L - 5} /></g>),
};

const FALLBACK: Draw = t => (<g><Shotgun t={t} los={L} />
  <P t={t} d={`M17 ${L + 1.2}V${L - 14}L36 ${L - 24}`} /><P t={t} d={`M83 ${L + 1.2}V${L - 10}H62`} /></g>);

const LOS_FOR: Record<string, number> = { "21": 50, "22": 64, "23": 56, "24": 56, "25": 56, "26": 84, "28": 30 };

export function hasCategoryArt(catId: string): boolean {
  return !!PLAYS[catId];
}

export function CategoryArt({ catId, parentId, radius = 16 }: { catId: string; parentId?: string | null; radius?: number; label?: string; tone?: "board" | "light" }) {
  const t = T;
  const id = PLAYS[catId] ? catId : (PLAYS[parentId ?? ""] ? (parentId as string) : "");
  const draw = PLAYS[id] ?? FALLBACK;
  const losY = LOS_FOR[id] ?? L;
  // Subcategory cards are 3:4 portrait (radius 14): frame the field so no players are cut off at the sides.
  const portrait = radius <= 14;
  return (
    <div data-testid="category-art" data-cat={catId} style={{ position: "absolute", inset: 0, overflow: "hidden", background: t.bg, borderRadius: radius }}>
      <svg viewBox={portrait ? "10 -6 80 106.67" : "0 0 100 100"} width="100%" height="100%" preserveAspectRatio="xMidYMid slice" aria-hidden="true" shapeRendering="geometricPrecision">
        <Markers t={t} />
        <Field t={t} losY={losY} />
        {draw(t)}
      </svg>
    </div>
  );
}
