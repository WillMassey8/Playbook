// cleanClipTitle: author credit never shows on a clip.   node --experimental-strip-types qa/clip-title.mjs
import { cleanClipTitle } from "../src/lib/clipTitle.ts";
const cases = [
  ["Mesh concept (Lions) · Coach Dan Casey", "Mesh concept (Lions)"],
  ["Wide Zone with Inside Flip Reverse (Colorado State) · Coach Dan Casey", "Wide Zone with Inside Flip Reverse (Colorado State)"],
  ["Counter · @CoachDanCasey", "Counter"],
  ["Dagger concept", "Dagger concept"],
  ["Direct Snap Sweep – Fake Reverse", "Direct Snap Sweep – Fake Reverse"],   // en dash is title punctuation
  ["Post by Coach Dan Casey", ""],
  ["X post", ""],
  ["", ""], [null, ""], [undefined, ""],
  ["Power O · goal line", "Power O · goal line"],   // lower-case tail is part of the title
];
let bad = 0;
for (const [i, o] of cases) { const g = cleanClipTitle(i); if (g !== o) { bad++; console.log("FAIL", JSON.stringify(i), "→", JSON.stringify(g), "want", JSON.stringify(o)); } }
console.log(bad ? `${bad} FAILED` : `PASS  cleanClipTitle (${cases.length} cases)`);
process.exit(bad ? 1 : 0);
