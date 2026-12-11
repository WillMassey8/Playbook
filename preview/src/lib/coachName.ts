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

/** "Coach Will", or just "Coach" when there is no name. */
export function coachLabel(name: string = getCoachName()): string {
  const n = cleanCoachName(name);
  return n ? `Coach ${n}` : "Coach";
}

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
    NativeBridge.post({ type: "coachName", name: getCoachName() });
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
 * First name for the native "Coach {first name}" screens (share-bar prompt,
 * share extension). Prefers the name given in onboarding (device, then
 * user_metadata.coach_name), then falls back to sign-in profile names.
 */
export function coachFirstName(meta: Record<string, unknown> | undefined | null): string | null {
  const own = getCoachName() || cleanCoachName(typeof meta?.coach_name === "string" ? meta.coach_name : "");
  if (own) return own.split(/\s+/)[0] || null;
  if (!meta) return null;
  const pick = [meta.first_name, meta.given_name, meta.full_name, meta.name]
    .find((v): v is string => typeof v === "string" && v.trim().length > 0);
  if (!pick) return null;
  const first = cleanCoachName(pick).split(/\s+/)[0];
  return first ? first : null;
}
