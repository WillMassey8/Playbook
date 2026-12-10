import assert from "node:assert/strict";
import { parsePlaySaveLink, webHashForDeepLink } from "../src/lib/deepLinks.ts";
import { searchPlays } from "../src/lib/searchPlays.ts";

const cats = [
  { id: "1", name: "Pass Plays", parentId: null },
  { id: "3", name: "Rub Routes", parentId: "1" },
];
const plays = [
  { id: "user-1", title: "Speed Out Rub", platform: "twitter", sourceUrl: "https://x.com/a/status/1",
    savedAt: "Rub Routes", categoryId: "3", notes: "trips bunch look" },
  { id: "user-2", title: "Inside Zone", platform: "tiktok", sourceUrl: "https://tiktok.com/x",
    savedAt: "Inside Zone", categoryId: "9", notes: "" },
];

let failed = 0;
function test(name: string, fn: () => void) {
  try { fn(); console.log("PASS  " + name); }
  catch (e) { failed++; console.log("FAIL  " + name + " — " + (e as Error).message); }
}

test("parses playsave://clip/id", () => {
  assert.deepEqual(parsePlaySaveLink("playsave://clip/remote-abc"), { kind: "clip", playId: "remote-abc" });
});
test("parses playsave://playbook", () => {
  assert.deepEqual(parsePlaySaveLink("playsave://playbook"), { kind: "playbook" });
});
test("parses import url", () => {
  const link = parsePlaySaveLink("playsave://import?url=" + encodeURIComponent("https://x.com/a/status/1"));
  assert.equal(link?.kind, "import");
  assert.equal(link && link.kind === "import" && link.url, "https://x.com/a/status/1");
});
test("legacy playbook:// is accepted", () => {
  assert.deepEqual(parsePlaySaveLink("playbook://liked"), { kind: "liked" });
});
test("web hash and ?pb= work", () => {
  assert.deepEqual(parsePlaySaveLink("https://playbook-pink.vercel.app/#/playbook"), { kind: "playbook" });
  assert.deepEqual(parsePlaySaveLink("https://playbook-pink.vercel.app/?pb=clip/xyz"), { kind: "clip", playId: "xyz" });
  assert.deepEqual(parsePlaySaveLink("#/search?q=rub"), { kind: "search", query: "rub" });
});
test("webHashForDeepLink matches parsers", () => {
  const hash = webHashForDeepLink({ kind: "import", url: "https://x.com/a/status/1" });
  assert.deepEqual(parsePlaySaveLink(hash), { kind: "import", url: "https://x.com/a/status/1" });
});
test("paste quick action: playsave://paste prefills the clipboard link", () => {
  assert.deepEqual(parsePlaySaveLink("playsave://paste?url=https%3A%2F%2Fx.com%2Fa%2Fstatus%2F1"), { kind: "paste", url: "https://x.com/a/status/1" });
  assert.deepEqual(parsePlaySaveLink("playsave://paste"), { kind: "paste", url: "" });
  const hash = webHashForDeepLink({ kind: "paste", url: "https://x.com/a/status/1" });
  assert.deepEqual(parsePlaySaveLink(hash), { kind: "paste", url: "https://x.com/a/status/1" });
});
test("search matches title, notes, category, parent, and X alias", () => {
  assert.equal(searchPlays(plays, "speed", cats).length, 1);
  assert.equal(searchPlays(plays, "trips bunch", cats).length, 1);
  assert.equal(searchPlays(plays, "pass plays", cats).length, 1);
  assert.equal(searchPlays(plays, "rub routes", cats).length, 1);
  assert.equal(searchPlays(plays, "x", cats).map(p => p.id).join(), "user-1");
  assert.equal(searchPlays(plays, "tiktok", cats).map(p => p.id).join(), "user-2");
});
test("search empty state: no hits", () => {
  assert.equal(searchPlays(plays, "jet sweep xyz", cats).length, 0);
});

if (failed) process.exit(1);
console.log("all passed");
