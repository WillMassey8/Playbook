/**
 * "Coach {Name}" — the name a coach gives during onboarding, used everywhere
 * the app talks to them. Stored on the device (instant, works signed out) and
 * mirrored to the account's user_metadata.coach_name so it follows them to a
 * new device. A leading "coach" typed by the user is stripped so we never say
 * "Coach Coach Will"; with no name we just say "Coach".
 */
import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { NativeBridge, shellCan } from "./nativeBridge";

const KEY = "playbook.coachName.v1";
const EVENT = "pb-coach-name";
export const COACH_NAME_MAX = 24;

/** "  coach  will " → "Will"; "Head Coach Dan" → "Dan"; "Coach" → "". */
export function cleanCoachName(raw: string | null | undefined): string {
  let s = (raw ?? "").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 3; i++) {
    const next = s.replace(/^(head\s+|assistant\s+)?coach\b[\s.,:;\-–—]*/i, "").trim();
    if (next === s) break;
    s = next;
  }
  s = s.replace(/[<>]/g, "").slice(0, COACH_NAME_MAX).trim();
  return s.replace(/(^|[\s\-'])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
}

export function getCoachName(): string {
  try { return cleanCoachName(localStorage.getItem(KEY)); } catch { return ""; }
}

/** Name suffixes that are never the surname ("Will Massey Jr." -> Massey). */
const NAME_SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv"]);
const bare = (w: string) => w.replace(/[.,]+$/g, "").toLowerCase();

/**
 * The name PlaySave puts after "Coach" when it talks to the coach (display only;
 * the full name they typed stays stored):
 *   "Will Massey" / "  will   massey " / "Will J. Massey" / "Will Massey Jr." -> "Massey"
 *   "Heh" -> "Heh", "dan" -> "Dan", "" -> "".
 * 2+ words use the last real surname word (skipping Jr/Sr/II/III/IV). Capitalization
 * is kept as typed, except an all-lowercase word gets its first letter capitalized.
 */
export function coachDisplayName(raw: string | null | undefined): string {
  const n = cleanCoachName(raw);
  if (!n) return "";
  const words = n.split(/\s+/).filter(Boolean);
  if (words.length < 2) return words[0] ?? "";
  let i = words.length - 1;
  while (i > 0 && NAME_SUFFIXES.has(bare(words[i]))) i--;
  const w = words[i].replace(/,+$/g, "");
  if (NAME_SUFFIXES.has(bare(w)) && i === 0) return words[0];
  return w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w;
}

/** "Coach Massey" (last name when 2+ words), "Coach Heh" (single name), or just "Coach" when there is no name. */
export function coachLabel(name: string = getCoachName()): string {
  const n = coachDisplayName(name);
  return n ? `Coach ${n}` : "Coach";
}
export { coachLabel as coachGreeting, coachLabel as coachName };

export function setCoachName(raw: string): string {
  const n = cleanCoachName(raw);
  try { if (n) localStorage.setItem(KEY, n); else localStorage.removeItem(KEY); } catch { /* private mode */ }
  window.dispatchEvent(new CustomEvent(EVENT));
  syncCoachNameToShell();
  return n;
}

/**
 * Hand the name to the iOS shell so its native screens (share-bar prompt,
 * share extension) say "Coach {Name}" too. Only shells that advertise the
 * "shareSetup" capability (1.0.2+) know this message; older shells never get it.
 */
export function syncCoachNameToShell(): void {
  try {
    if (!NativeBridge.available || !shellCan("shareSetup")) return;
    // Display name only (last name for "Will Massey"): the installed native screens say
    // "Coach {first word}" of whatever they get, so sending the display name makes them
    // match the web without a new build. The stored full name is untouched.
    NativeBridge.post({ type: "coachName", name: coachDisplayName(getCoachName()) });
  } catch { /* not bridged */ }
}

/** Mirror the name to the signed-in account (no-op when signed out). */
export async function pushCoachNameToAccount(): Promise<void> {
  try {
    const { data } = await supabase.auth.getSession();
    if (!data.session) return;
    const n = getCoachName();
    if ((data.session.user.user_metadata?.coach_name ?? "") === n) return;
    await supabase.auth.updateUser({ data: { coach_name: n } });
  } catch { /* offline: the device copy still works */ }
}

/** New device: pick the name up from the account when this device has none. */
export function adoptCoachNameFromAccount(meta: Record<string, unknown> | null | undefined): void {
  if (getCoachName()) { syncCoachNameToShell(); return; }
  const n = cleanCoachName(typeof meta?.coach_name === "string" ? meta.coach_name : "");
  if (n) setCoachName(n);
  else syncCoachNameToShell();
}

/** { name, label } that re-render when the name changes anywhere. */
export function useCoachName(): { name: string; label: string } {
  const [name, setName] = useState(getCoachName);
  useEffect(() => {
    const on = () => setName(getCoachName());
    window.addEventListener(EVENT, on);
    window.addEventListener("storage", on);
    return () => { window.removeEventListener(EVENT, on); window.removeEventListener("storage", on); };
  }, []);
  return { name, label: coachLabel(name) };
}

/**
 * Name for the native "Coach {name}" screens (share-bar prompt, share
 * extension): the display name (last name when 2+ words). Prefers the name given in onboarding (device, then
 * user_metadata.coach_name), then falls back to sign-in profile names.
 */
export function coachFirstName(meta: Record<string, unknown> | undefined | null): string | null {
  const own = getCoachName() || cleanCoachName(typeof meta?.coach_name === "string" ? meta.coach_name : "");
  if (own) return coachDisplayName(own) || null;
  if (!meta) return null;
  const pick = [meta.first_name, meta.given_name, meta.full_name, meta.name]
    .find((v): v is string => typeof v === "string" && v.trim().length > 0);
  if (!pick) return null;
  const first = coachDisplayName(pick);
  return first ? first : null;
}
