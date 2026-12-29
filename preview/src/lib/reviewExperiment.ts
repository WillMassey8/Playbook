/**
 * PLA-38c — A/B test of the "Loving PlaySave?" review prompt (Will: every feature is A/B tested).
 *
 * PostHog experiment / feature flag key: playsave-review-prompt-ab (project 795982).
 * PostHog flags are not evaluated inside the app (flags are only loaded for session
 * replay, and previews / QA never load PostHog), so the variant is assigned locally
 * with a stable hash of a per-device id, split evenly in thirds, and stored so the
 * device always sees the same variant.
 *
 *  - loving_2_saves        control: "Loving PlaySave?" / "YES, I LOVE IT!" / eligible at 2 saves
 *  - enjoying_coach        "Enjoying PlaySave, Coach?" / "YES, LOVE IT!" / eligible at 2 saves
 *  - loving_3_saves        control copy, but eligible only at 3+ saves
 *
 * QA override: ?review_variant=<name> (stored for the session).
 */
import { tagExperiment } from "./analytics";

export const REVIEW_EXPERIMENT_KEY = "playsave-review-prompt-ab";
export const REVIEW_VARIANT_KEY = "pb.reviewVariant.v1";
const DEVICE_KEY = "pb.reviewDeviceId.v1";

export type ReviewVariant = "loving_2_saves" | "enjoying_coach" | "loving_3_saves";
export const REVIEW_VARIANTS: ReviewVariant[] = ["loving_2_saves", "enjoying_coach", "loving_3_saves"];

export const REVIEW_VARIANT_COPY: Record<ReviewVariant, { title: string; yes: string; minSaves: number }> = {
  loving_2_saves: { title: "Loving PlaySave?", yes: "YES, I LOVE IT!", minSaves: 2 },
  enjoying_coach: { title: "Enjoying PlaySave, Coach?", yes: "YES, LOVE IT!", minSaves: 2 },
  loving_3_saves: { title: "Loving PlaySave?", yes: "YES, I LOVE IT!", minSaves: 3 },
};

function isVariant(v: unknown): v is ReviewVariant {
  return typeof v === "string" && (REVIEW_VARIANTS as string[]).includes(v);
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = (typeof crypto !== "undefined" && "randomUUID" in crypto) ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now();
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch { return "no-storage"; }
}

let cached: ReviewVariant | null = null;

export function getReviewVariant(): ReviewVariant {
  try {
    const q = new URLSearchParams(window.location.search).get("review_variant");
    if (isVariant(q)) { try { sessionStorage.setItem(REVIEW_VARIANT_KEY + ".qa", q); } catch { /* ignore */ } return q; }
    const qa = sessionStorage.getItem(REVIEW_VARIANT_KEY + ".qa");
    if (isVariant(qa)) return qa;
  } catch { /* ignore */ }
  if (cached) return cached;
  try {
    const stored = localStorage.getItem(REVIEW_VARIANT_KEY);
    if (isVariant(stored)) { cached = stored; return stored; }
  } catch { /* ignore */ }
  const v = REVIEW_VARIANTS[fnv1a(REVIEW_EXPERIMENT_KEY + ":" + deviceId()) % REVIEW_VARIANTS.length];
  try { localStorage.setItem(REVIEW_VARIANT_KEY, v); } catch { /* ignore */ }
  cached = v;
  return v;
}

let tagged = false;
/** Tag later events with the variant (super + person property) once the prompt is shown. */
export function tagReviewVariant(v: ReviewVariant) {
  if (tagged) return;
  tagged = true;
  try { tagExperiment(REVIEW_EXPERIMENT_KEY, v); } catch { /* analytics optional */ }
}
