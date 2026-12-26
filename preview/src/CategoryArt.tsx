import React from "react";

/**
 * Category covers: one play-diagram per category, drawn in the same chalkboard style.
 * Reference: coaches' play diagrams (offense O, defense X, route arrows) on a field-green board,
 * used as collection art the way Pinterest boards and Spotify playlists use one cover per collection.
 * Shown when a category has no saved clip yet; saved clips still show their own thumbnails.
 */

type Pt = [number, number];

const O = ({ x, y, c = "currentColor" }: { x: number; y: number; c?: string }) => (
  <circle cx={x} cy={y} r={4.2} fill="none" stroke={c} strokeWidth={2} />
);
const X = ({ x, y, c = "currentColor" }: { x: number; y: number; c?: string }) => (
  <g stroke={c} strokeWidth={2} strokeLinecap="round">
    <path d={`M${x - 3.4} ${y - 3.4}L${x + 3.4} ${y + 3.4}`} />
    <path d={`M${x + 3.4} ${y - 3.4}L${x - 3.4} ${y + 3.4}`} />
  </g>
);
const Sq = ({ x, y, c = "currentColor" }: { x: number; y: number; c?: string }) => (
  <rect x={x - 3.8} y={y - 3.8} width={7.6} height={7.6} fill="none" stroke={c} strokeWidth={2} />
);

function Route({ d, color = "currentColor", dash, block }: { d: string; color?: string; dash?: boolean; block?: boolean }) {
  return (
    <path d={d} fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round"
      strokeDasharray={dash ? "3 3" : undefined} markerEnd={block ? undefined : "url(#ca-arrow)"} />
  );
}

const LOS = ({ y = 62 }: { y?: number }) => (
  <path d={`M4 ${y}H96`} stroke="rgba(243,248,241,0.35)" strokeWidth={1.2} strokeDasharray="4 3" />
);

function oLine(y = 66, xs = [30, 40, 50, 60, 70]) {
  return xs.map(x => <O key={x} x={x} y={y} />);
}

const ART: Record<string, () => React.ReactNode> = {
  // Pass Plays: five-man protection, QB drop, two vertical routes
  "1": () => (<g><LOS />{oLine()}<Sq x={50} y={80} /><Route d="M50 80V88" /><O x={16} y={62} /><Route d="M16 62V22" /><O x={84} y={62} /><Route d="M84 62V22" /><O x={74} y={72} /><Route d="M74 72V52L88 40" /></g>),
  // Quick Game: slants and hitch
  "2": () => (<g><LOS />{oLine()}<Sq x={50} y={76} /><O x={16} y={62} /><Route d="M16 62V52L32 38" /><O x={84} y={62} /><Route d="M84 62V52L68 38" /><O x={26} y={62} /><Route d="M26 62V46" /><path d="M22 46H30" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" /></g>),
  // Rub Routes: mesh crossing routes
  "3": () => (<g><LOS />{oLine()}<Sq x={50} y={78} /><O x={16} y={62} /><Route d="M16 62V48H84" /><O x={84} y={62} /><Route d="M84 62V42H16" /><O x={74} y={72} /><Route d="M74 72V54L64 44" /></g>),
  // Screen Game: OL releases, RB slips out to the flat
  "4": () => (<g><LOS />{oLine()}<Sq x={50} y={78} /><O x={40} y={80} /><Route d="M40 80V70L22 60" dash /><Route d="M50 78L40 82" /><Route d="M36 82L18 66L14 50" /><O x={84} y={62} /><Route d="M84 62V40" dash /></g>),
  // Play Action: fake handoff then deep post
  "5": () => (<g><LOS />{oLine()}<Sq x={50} y={76} /><O x={50} y={86} /><Route d="M50 80L50 84" dash /><Route d="M50 78L42 84" /><O x={84} y={62} /><Route d="M84 62V40L62 18" /><O x={16} y={62} /><Route d="M16 62V30" /></g>),
  // Shot Plays: four verticals
  "6": () => (<g><LOS />{oLine()}<Sq x={50} y={80} /><O x={12} y={62} /><Route d="M12 62V16" /><O x={28} y={62} /><Route d="M28 62V16" /><O x={72} y={62} /><Route d="M72 62V16" /><O x={88} y={62} /><Route d="M88 62V16" /></g>),
  // Run Plays: RB downhill through the line
  "7": () => (<g><LOS />{oLine()}<Sq x={50} y={76} /><O x={50} y={88} /><Route d="M50 88V80L58 70L58 30" /><X x={36} y={56} /><X x={64} y={56} /><X x={50} y={44} /></g>),
  // Inside Zone: double teams, RB presses the playside A gap
  "8": () => (<g><LOS />{oLine()}<Sq x={50} y={76} /><O x={44} y={88} /><Route d="M44 88L52 76L56 66L56 34" /><Route d="M40 62L36 54" block /><Route d="M50 62L46 54" block /><X x={34} y={54} /><X x={62} y={54} /></g>),
  // Outside Zone: stretch path to the edge
  "9": () => (<g><LOS />{oLine()}<Sq x={50} y={76} /><O x={44} y={88} /><Route d="M44 88L62 80L80 68L88 40" /><X x={80} y={54} /><X x={60} y={54} /></g>),
  // Gap Schemes: puller leads through the hole
  "10": () => (<g><LOS />{oLine()}<Sq x={50} y={76} /><O x={56} y={88} /><Route d="M56 88L60 76L64 66L66 36" /><Route d="M30 66L36 74L58 72L64 56" dash /><X x={70} y={54} /><X x={44} y={54} /></g>),
  // Trap & Iso: trap block and FB lead
  "11": () => (<g><LOS />{oLine()}<Sq x={50} y={76} /><O x={50} y={90} /><O x={50} y={82} /><Route d="M50 90V40" /><Route d="M70 66L64 74L46 62L42 54" dash /><X x={42} y={54} /><X x={60} y={52} /></g>),
  // Jet & Sweep: jet motion across the formation
  "12": () => (<g><LOS />{oLine()}<Sq x={50} y={76} /><O x={14} y={66} /><Route d="M14 66H46L62 76" dash /><O x={50} y={88} /><Route d="M50 88L66 80L84 70L90 44" /><X x={84} y={54} /></g>),
  // QB Runs: QB keeps it
  "13": () => (<g><LOS />{oLine()}<Sq x={50} y={78} /><O x={50} y={88} /><Route d="M50 80L58 74L70 66L74 38" /><X x={66} y={54} /><X x={40} y={54} /></g>),
  // Option: QB reads the end, pitch to RB
  "14": () => (<g><LOS />{oLine()}<Sq x={50} y={78} /><O x={62} y={84} /><Route d="M50 78L66 70L74 60" /><Route d="M62 84L80 78" dash /><X x={76} y={54} /><circle cx={76} cy={54} r={7} fill="none" stroke="#F2B33D" strokeWidth={1.6} /></g>),
  // RPOs: run path plus quick throw read
  "15": () => (<g><LOS />{oLine()}<Sq x={50} y={78} /><O x={50} y={88} /><Route d="M50 88V70L56 64L56 40" /><O x={84} y={62} /><Route d="M84 62V52L70 42" /><Route d="M52 76L70 46" dash /><X x={62} y={50} /></g>),
  // Bubble RPO: bubble screen behind the line
  "16": () => (<g><LOS />{oLine()}<Sq x={50} y={78} /><O x={50} y={88} /><Route d="M50 88V72L54 66" /><O x={86} y={64} /><Route d="M86 64L80 72L70 74" /><Route d="M52 76L72 74" dash /><O x={14} y={62} /></g>),
  // Glance RPO: glance route behind the linebacker
  "17": () => (<g><LOS />{oLine()}<Sq x={50} y={78} /><O x={50} y={88} /><Route d="M50 88V70L54 64L54 42" /><O x={82} y={62} /><Route d="M82 62V52L64 32" /><X x={66} y={46} /></g>),
  // Peek RPO: peek at the backer, slant
  "18": () => (<g><LOS />{oLine()}<Sq x={50} y={78} /><O x={50} y={88} /><Route d="M50 88V72L46 66L46 44" /><O x={18} y={62} /><Route d="M18 62V52L36 38" /><X x={40} y={46} /><circle cx={40} cy={46} r={7} fill="none" stroke="#F2B33D" strokeWidth={1.6} /></g>),
  // Seam RPO: seam up the hash
  "19": () => (<g><LOS />{oLine()}<Sq x={50} y={78} /><O x={50} y={88} /><Route d="M50 88V72L56 66" /><O x={70} y={66} /><Route d="M70 66V20" /><X x={66} y={42} /><X x={80} y={36} /></g>),
  // Trick Plays: reverse with a flea-flicker feel
  "20": () => (<g><LOS />{oLine()}<Sq x={50} y={78} /><O x={58} y={86} /><Route d="M50 78L60 84" /><Route d="M58 86L40 82L22 72L14 46" /><O x={84} y={64} /><Route d="M84 64L70 76" dash /></g>),
  // Defense: front seven vs offensive line
  "21": () => (<g><LOS y={50} /><X x={34} y={44} /><X x={50} y={42} /><X x={66} y={44} /><X x={24} y={32} /><X x={50} y={28} /><X x={76} y={32} /><X x={14} y={44} /><X x={86} y={44} />{oLine(56)}<Sq x={50} y={70} /><O x={50} y={82} /></g>),
  // Pass Coverage: deep thirds
  "22": () => (<g><path d="M6 30H94" stroke="rgba(243,248,241,0.25)" strokeWidth={1} /><X x={20} y={20} /><X x={50} y={16} /><X x={80} y={20} /><Route d="M20 20L10 34" dash /><Route d="M50 16V34" dash /><Route d="M80 20L90 34" dash /><X x={36} y={46} /><X x={64} y={46} /><LOS y={64} /><O x={16} y={68} /><O x={84} y={68} />{oLine(68, [40, 50, 60])}</g>),
  // Pressure & Blitz: backers and DB coming
  "23": () => (<g><LOS y={52} /><X x={36} y={44} /><X x={64} y={44} /><X x={50} y={32} /><Route d="M50 32L44 60" /><X x={86} y={40} /><Route d="M86 40L74 62" /><X x={22} y={34} />{oLine(58)}<Sq x={50} y={72} /></g>),
  // Run Defense: fits in the gaps
  "24": () => (<g><LOS y={52} /><X x={35} y={44} /><X x={65} y={44} /><X x={50} y={34} /><Route d="M35 44L40 58" /><Route d="M65 44L60 58" /><Route d="M50 34V56" />{oLine(58)}<Sq x={50} y={72} /><O x={50} y={84} /><Route d="M50 84V64" dash /></g>),
  // Fronts & Technique: 3-4 front alignment
  "25": () => (<g><LOS y={54} /><X x={38} y={46} /><X x={50} y={44} /><X x={62} y={46} /><X x={30} y={34} /><X x={44} y={32} /><X x={56} y={32} /><X x={70} y={34} />{oLine(60)}</g>),
  // Special Teams: kickoff coverage lanes
  "26": () => (<g><path d="M4 84H96" stroke="rgba(243,248,241,0.35)" strokeWidth={1.2} />{[14, 26, 38, 50, 62, 74, 86].map(x => <O key={x} x={x} y={80} />)}{[14, 26, 38, 50, 62, 74, 86].map(x => <Route key={`r${x}`} d={`M${x} 80V${30 + Math.abs(50 - x) * 0.3}`} />)}<X x={50} y={16} /><ellipse cx={50} cy={90} rx={3.4} ry={2.2} fill="currentColor" /></g>),
  // Punt & Kick: punter and gunners
  "27": () => (<g><LOS />{oLine(66, [36, 44, 52, 60, 68])}<Sq x={50} y={88} /><O x={12} y={62} /><Route d="M12 62V18" /><O x={88} y={62} /><Route d="M88 62V18" /><Route d="M50 86L50 30" dash /><X x={50} y={18} /></g>),
  // Returns: return lanes and wedge
  "28": () => (<g><LOS y={40} /><O x={50} y={86} /><Route d="M50 86V70L38 58L38 20" /><O x={30} y={60} /><O x={40} y={64} /><O x={50} y={62} /><X x={30} y={34} /><X x={70} y={34} /><X x={50} y={14} /></g>),
  // Field Goals: holder, kicker, uprights
  "29": () => (<g><path d="M40 14V30M60 14V30M40 26H60M50 26V36" stroke="#F2B33D" strokeWidth={2} strokeLinecap="round" /><LOS y={62} />{oLine(66)}<Sq x={50} y={76} /><O x={50} y={86} /><Route d="M50 84L50 40" dash /></g>),
};

const BG: Record<string, string> = {
  pass: "#16324F", run: "#4A3416", rpo: "#143D24", trick: "#3E1F45", defense: "#4A1A1A", special: "#3D3A14", other: "#1E2A22",
};

function family(catId: string, parentId?: string | null): string {
  const id = /^\d+$/.test(catId) ? catId : (parentId ?? "");
  const n = Number(id);
  if (n >= 1 && n <= 6) return "pass";
  if (n >= 7 && n <= 14) return "run";
  if (n >= 15 && n <= 19) return "rpo";
  if (n === 20) return "trick";
  if (n >= 21 && n <= 25) return "defense";
  if (n >= 26 && n <= 29) return "special";
  return "other";
}

export function hasCategoryArt(catId: string): boolean {
  return !!ART[catId];
}

export function CategoryArt({ catId, parentId, radius = 16, label, tone }: { catId: string; parentId?: string | null; radius?: number; label?: string; tone?: "board" | "light" }) {
  const custom = !ART[catId] && !ART[parentId ?? ""];
  const draw = ART[catId] ?? ART[parentId ?? ""] ?? (() => (
    <g><LOS />{oLine()}<Sq x={50} y={80} /><Route d="M50 80V90" /><O x={20} y={62} /><Route d="M20 62V36L40 24" /><O x={80} y={62} /><Route d="M80 62V44H60" /></g>
  ));
  const fam = custom ? "other" : family(catId, parentId);
  const lightBg: Record<string, string> = {
    pass: "#E4EEF6", run: "#F6EBD9", rpo: "#E3F1E7", trick: "#F1E6F3", defense: "#F6E4E1", special: "#F3F0D8", other: "#E8EEE9",
  };
  const lightInk: Record<string, string> = {
    pass: "#1D4E78", run: "#8A5A12", rpo: "#1A7338", trick: "#6B3A78", defense: "#8E2F2A", special: "#6E6818", other: "#0B2414",
  };
  const bg = tone === "light" ? lightBg[fam] : BG[fam];
  const ink = tone === "light" ? lightInk[fam] : "#F3F8F1";
  return (
    <div data-testid="category-art" data-cat={catId} data-tone={tone || "board"} style={{ position: "absolute", inset: 0, borderRadius: radius, overflow: "hidden", background: bg, color: ink }}>
      <svg viewBox="0 0 100 100" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" aria-hidden="true" style={{ color: ink }}>

        <defs>
          <marker id="ca-arrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4.5" markerHeight="4.5" orient="auto-start-reverse">
            <path d="M1 1L8 5L1 9" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
          </marker>
        </defs>
        {[20, 40, 60, 80].map(y => <path key={y} d={`M0 ${y}H100`} stroke="rgba(243,248,241,0.07)" strokeWidth={1} />)}
        {draw()}
      </svg>
      {label && (
        <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, padding: "22px 8px 8px",
          background: tone === "light" ? "linear-gradient(transparent, rgba(243,248,241,0.92))" : "linear-gradient(transparent, rgba(0,0,0,0.72))",
          color: tone === "light" ? "#0B2414" : "#FFFFFF", fontSize: 13, fontWeight: 700, letterSpacing: "-0.01em",
          fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif" }}>{label}</div>
      )}
    </div>
  );
}
