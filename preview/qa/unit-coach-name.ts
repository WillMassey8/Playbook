// PLA-45: "Coach {last name}" display rule. Run: node qa/unit-coach-name.ts
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
};
(globalThis as unknown as { window: unknown }).window = { dispatchEvent: () => true };
(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = class { type: string; constructor(t: string) { this.type = t; } };

const { coachLabel, coachDisplayName, cleanCoachName, setCoachName, getCoachName } = await import("../src/lib/coachName.ts");

let pass = 0, fail = 0;
function eq(input: string | null | undefined, want: string) {
  const got = coachLabel(input as string);
  if (got === want) { pass++; console.log(`PASS  coachLabel(${JSON.stringify(input)}) = ${JSON.stringify(got)}`); }
  else { fail++; console.log(`FAIL  coachLabel(${JSON.stringify(input)}) = ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }
}
eq("Will Massey", "Coach Massey");
eq("  will   massey ", "Coach Massey");
eq("Will J. Massey", "Coach Massey");
eq("Will Massey Jr.", "Coach Massey");
eq("Will Massey Jr", "Coach Massey");
eq("Will Massey Sr.", "Coach Massey");
eq("Will Massey III", "Coach Massey");
eq("will massey iv", "Coach Massey");
eq("Will Massey, Jr.", "Coach Massey");
eq("Coach Will Massey", "Coach Massey");
eq("WILL MASSEY", "Coach MASSEY");
eq("will MASSEY", "Coach MASSEY");
eq("Heh", "Coach Heh");
eq("dan", "Coach Dan");
eq("", "Coach");
eq("   ", "Coach");
eq(null, "Coach");
eq("Coach", "Coach");
eq("Jr", "Coach Jr");

// Stored name stays the full name the user entered (cleaned/capitalized as before).
setCoachName("  will   massey ");
if (getCoachName() === "Will Massey" && store.get("playbook.coachName.v1") === "Will Massey") { pass++; console.log("PASS  stored name keeps the full \"Will Massey\""); }
else { fail++; console.log(`FAIL  stored name = ${JSON.stringify(getCoachName())}`); }
if (coachLabel() === "Coach Massey" && coachDisplayName(getCoachName()) === "Massey") { pass++; console.log("PASS  stored \"Will Massey\" displays as Coach Massey"); }
else { fail++; console.log(`FAIL  display = ${coachLabel()}`); }
if (cleanCoachName("Will Massey Jr.") === "Will Massey Jr.") { pass++; console.log("PASS  cleanCoachName still keeps suffix in storage form"); }
else { fail++; console.log("FAIL  cleanCoachName changed"); }

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
