/**
 * Titles shown on a clip. The coach wants the clip itself, not the poster's
 * name, so author credit that older saves baked into the title is dropped:
 *   "Mesh concept (Lions) · Coach Dan Casey"  → "Mesh concept (Lions)"
 *   "Post by Coach Dan Casey" / "X post"      → ""  (callers fall back to a category label)
 * Only a middle-dot suffix is treated as author credit. En/em dashes are
 * real title punctuation ("Direct Snap Sweep – Fake Reverse") and stay.
 */
export function cleanClipTitle(title: string | null | undefined): string {
  let t = (title ?? "").trim();
  if (!t) return "";
  // "<title> · Coach Dan Casey", "<title> · @CoachDanCasey"
  t = t.replace(/\s+[·•]\s+(?:@\w+|(?:Coach\s+)?\p{Lu}[\p{L}.'’-]*(?:\s+\p{Lu}[\p{L}.'’-]*){0,3})\s*$/u, "").trim();
  // Generic placeholders the importer used for X posts.
  if (/^(?:post by\b.*|x post|tweet|saved link)$/i.test(t)) return "";
  return t;
}
