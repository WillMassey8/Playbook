/**
 * Session persistence helpers for PlaySave.
 *
 * Rules:
 *  - Never clear the cached Supabase session except on explicit Sign Out
 *    or Delete Account.
 *  - A failed or offline token refresh must keep the cached session and retry.
 *  - Remember that this device has signed in before, so a returning coach
 *    never sees the first-run Get Started onboarding.
 *  - Mirror the session JSON to the native Keychain (when the iOS bridge is
 *    present) so a wiped WKWebView localStorage can be restored on launch.
 */
import { NativeBridge } from "./nativeBridge";

/** Default supabase-js key — do not rename, or existing logins would be lost. */
export const AUTH_STORAGE_KEY = "sb-riwjijzjqfdsfocnzria-auth-token";
export const HAS_SIGNED_IN_KEY = "playbook.hasSignedIn.v1";
export const SESSION_BACKUP_KEY = "playbook.sessionBackup.v1";

type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

function rawStorage(): StorageLike {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  } catch { /* private mode */ }
  return memoryStorage();
}

const raw = rawStorage();
let allowAuthClear = 0;
let explicitSignOut = 0;

/** True while the coach tapped Sign Out or Delete Account. */
export function isExplicitSignOut(): boolean {
  return explicitSignOut > 0;
}

export function beginExplicitSignOut(): void {
  explicitSignOut += 1;
}

export function endExplicitSignOut(): void {
  explicitSignOut = Math.max(0, explicitSignOut - 1);
}

export function withExplicitSignOut<T>(fn: () => Promise<T>): Promise<T> {
  // Increment flags synchronously so callers can flip the UI in the same turn.
  beginExplicitSignOut();
  allowAuthClear += 1;
  return (async () => {
    try {
      return await fn();
    } finally {
      allowAuthClear = Math.max(0, allowAuthClear - 1);
      // Leave the explicit flag up briefly so a trailing SIGNED_OUT is recognized.
      setTimeout(() => endExplicitSignOut(), 1500);
    }
  })();
}

export function hasSignedInBefore(): boolean {
  try { return raw.getItem(HAS_SIGNED_IN_KEY) === "1"; } catch { return false; }
}

export function markHasSignedIn(): void {
  try { raw.setItem(HAS_SIGNED_IN_KEY, "1"); } catch { /* ignore */ }
  NativeBridge.persistSession({
    session: raw.getItem(AUTH_STORAGE_KEY) ?? raw.getItem(SESSION_BACKUP_KEY),
    hasSignedIn: true,
  });
}

export function clearHasSignedIn(): void {
  try { raw.removeItem(HAS_SIGNED_IN_KEY); } catch { /* ignore */ }
}

/** If supabase-js lost its key, put the backup copy back before createClient. */
export function rehydrateAuthStorageFromBackup(): void {
  try {
    const current = raw.getItem(AUTH_STORAGE_KEY);
    const backup = raw.getItem(SESSION_BACKUP_KEY);
    if (!current && backup) raw.setItem(AUTH_STORAGE_KEY, backup);
  } catch { /* ignore */ }
}

export function readStoredSessionJson(): string | null {
  try {
    return raw.getItem(AUTH_STORAGE_KEY) ?? raw.getItem(SESSION_BACKUP_KEY);
  } catch {
    return null;
  }
}

export function parseStoredSession(json: string | null): {
  access_token: string;
  refresh_token: string;
} | null {
  if (!json) return null;
  try {
    const data = JSON.parse(json) as Record<string, unknown>;
    const src = (data.currentSession && typeof data.currentSession === "object"
      ? data.currentSession
      : data) as Record<string, unknown>;
    const access = typeof src.access_token === "string" ? src.access_token : "";
    const refresh = typeof src.refresh_token === "string" ? src.refresh_token : "";
    if (!access || !refresh) return null;
    return { access_token: access, refresh_token: refresh };
  } catch {
    return null;
  }
}

function mirrorToBackupAndNative(value: string): void {
  try { raw.setItem(SESSION_BACKUP_KEY, value); } catch { /* ignore */ }
  markHasSignedIn();
  NativeBridge.persistSession({ session: value, hasSignedIn: true });
}

/**
 * localStorage adapter for supabase-js. `removeItem` on the auth key is a
 * no-op unless we are in an explicit Sign Out / Delete Account.
 */
export const guardedAuthStorage: StorageLike = {
  getItem: (key) => {
    try { return raw.getItem(key); } catch { return null; }
  },
  setItem: (key, value) => {
    try { raw.setItem(key, value); } catch { /* ignore */ }
    if (key === AUTH_STORAGE_KEY && value) mirrorToBackupAndNative(value);
  },
  removeItem: (key) => {
    if (key === AUTH_STORAGE_KEY && allowAuthClear <= 0) {
      return;
    }
    try { raw.removeItem(key); } catch { /* ignore */ }
    if (key === AUTH_STORAGE_KEY) {
      try { raw.removeItem(SESSION_BACKUP_KEY); } catch { /* ignore */ }
      NativeBridge.persistSession({
        session: null,
        hasSignedIn: hasSignedInBefore(),
      });
    }
  },
};

/** Clear tokens after an explicit sign-out or account deletion. */
export function clearCachedSession({ forgetDevice }: { forgetDevice: boolean }): void {
  allowAuthClear += 1;
  try {
    try { raw.removeItem(AUTH_STORAGE_KEY); } catch { /* ignore */ }
    try { raw.removeItem(SESSION_BACKUP_KEY); } catch { /* ignore */ }
    if (forgetDevice) clearHasSignedIn();
    NativeBridge.persistSession({
      session: null,
      hasSignedIn: !forgetDevice && hasSignedInBefore(),
    });
  } finally {
    allowAuthClear = Math.max(0, allowAuthClear - 1);
  }
}
