import { supabase } from "./supabase";
import { NativeBridge } from "./nativeBridge";

export type PushStatus = "authorized" | "denied" | "notDetermined" | "provisional" | "unavailable";
export type NotificationPrefs = { saves: boolean; feed: boolean; updates: boolean; highlights?: boolean };
export const DEFAULT_PREFS: NotificationPrefs = { saves: true, feed: true, updates: true, highlights: true };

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
  const { data, error } = await supabase.from("notification_prefs").select("saves, feed, updates, highlights").maybeSingle();
  // highlights only exists once the PLA-67 draft migration is applied; fall back to the old columns.
  if (error) {
    const { data: d2 } = await supabase.from("notification_prefs").select("saves, feed, updates").maybeSingle();
    return d2 ? { saves: d2.saves, feed: d2.feed, updates: d2.updates, highlights: true } : DEFAULT_PREFS;
  }
  return data ? { saves: data.saves, feed: data.feed, updates: data.updates, highlights: data.highlights !== false } : DEFAULT_PREFS;
}

export async function savePrefs(prefs: NotificationPrefs) {
  const { data: u } = await supabase.auth.getUser();
  if (!u.user) return;
  const row = { user_id: u.user.id, ...prefs, updated_at: new Date().toISOString() };
  const { error } = await supabase.from("notification_prefs").upsert(row, { onConflict: "user_id" });
  if (error && "highlights" in row) {
    const { highlights: _h, ...rest } = row;
    void _h;
    await supabase.from("notification_prefs").upsert(rest, { onConflict: "user_id" });
  }
}
