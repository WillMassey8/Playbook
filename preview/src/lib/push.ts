import { supabase } from "./supabase";
import { NativeBridge } from "./nativeBridge";

export type PushStatus = "authorized" | "denied" | "notDetermined" | "provisional" | "unavailable";
export type NotificationPrefs = { saves: boolean; feed: boolean; updates: boolean; highlights?: boolean };
export const DEFAULT_PREFS: NotificationPrefs = { saves: true, feed: true, updates: true, highlights: false };

// Stays "unavailable" until the native shell answers, so older app builds (no push support) hide the settings.
let lastStatus: PushStatus = "unavailable";
const listeners = new Set<(s: PushStatus) => void>();
let installed = false;

async function saveToken(token: string, environment: string) {
  // PLA-66: keeps the token if the coach isn't signed in yet, and tracks token_saved.
  const { saveDeviceToken } = await import("./pushPrePrompt");
  await saveDeviceToken(token, environment);
}

/** Install once at app start: listens for native push events and stores the device token. */
export function installPushBridge() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("pb-push-status", (e) => {
    lastStatus = ((e as CustomEvent).detail?.status ?? "notDetermined") as PushStatus;
    listeners.forEach((l) => l(lastStatus));
  });
  window.addEventListener("pb-push-token", (e) => {
    const d = (e as CustomEvent).detail ?? {};
    if (typeof d.token === "string") void saveToken(d.token, d.environment ?? "production");
  });
  if (NativeBridge.available) NativeBridge.pushStatus();
}

/** Call after sign-in so an already-granted device re-registers under this account. */
export function refreshPushRegistration() {
  if (NativeBridge.available) NativeBridge.pushStatus();
  void import("./pushPrePrompt").then(m => m.flushPendingToken()).catch(() => {});
}

export function onPushStatus(fn: (s: PushStatus) => void) {
  listeners.add(fn);
  fn(lastStatus);
  return () => { listeners.delete(fn); };
}

export async function loadPrefs(): Promise<NotificationPrefs> {
  const { data, error } = await supabase.from("notification_prefs").select("saves, feed, updates, highlights, highlights_consent_at").maybeSingle();
  // highlights only exists once the PLA-67 draft migration is applied; fall back to the old columns.
  if (error) {
    const { data: d2 } = await supabase.from("notification_prefs").select("saves, feed, updates").maybeSingle();
    return d2 ? { saves: d2.saves, feed: d2.feed, updates: d2.updates, highlights: false } : DEFAULT_PREFS;
  }
  return data ? { saves: data.saves, feed: data.feed, updates: data.updates, highlights: data.highlights !== false && !!data.highlights_consent_at } : DEFAULT_PREFS;
}

export async function savePrefs(prefs: NotificationPrefs, changed?: keyof NotificationPrefs) {
  const { data: u } = await supabase.auth.getUser();
  if (!u.user) return;
  const now = new Date().toISOString();
  const { highlights, ...basic } = prefs;
  // Changing another toggle must not grant or change consent for play highlights.
  const row: Record<string, unknown> = { user_id: u.user.id, ...basic, updated_at: now };
  if (changed === "highlights") {
    row.highlights = !!highlights;
    row.highlights_consent_at = highlights ? now : null;
  }
  const { error } = await supabase.from("notification_prefs").upsert(row, { onConflict: "user_id" });
  if (error) throw error;
}


/** Record that the coach saw the Play highlights disclosure and agreed. No-op before the draft migration. */
export async function recordHighlightConsent() {
  try {
    const { data } = await supabase.auth.getSession();
    const u = data.session?.user;
    if (!u) return;
    const { data: cur, error } = await supabase.from("notification_prefs").select("highlights, highlights_consent_at").eq("user_id", u.id).maybeSingle();
    if (error) return;
    if (cur?.highlights === false) return; // never undo an earlier opt-out
    await supabase.from("notification_prefs").upsert(
      { user_id: u.id, highlights: true, highlights_consent_at: cur?.highlights_consent_at ?? new Date().toISOString(), updated_at: new Date().toISOString() },
      { onConflict: "user_id" },
    );
  } catch { /* ignore */ }
}
