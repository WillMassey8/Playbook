import { supabase } from "./supabase";
import { NativeBridge, appleRevokeAuth, shellCan } from "./nativeBridge";
import { clearCachedSession, withExplicitSignOut } from "./session";
import { trackSignedOut, trackAccountDeleted } from "./analytics";
import { setCoachName } from "./coachName";

const USER_PLAYS_KEY = "playbook.userPlays.v1";

/** Everything on this device that belongs to one coach's account. The theme
 *  and text-size (device preferences) stay. */
const USER_DATA_KEYS = [
  USER_PLAYS_KEY,
  "playbook.likes.v1",
  "playbook.streak.v1",
  "playbook.recentCats.v1",
  "playbook.customCategories.v1",
  "playbook.affinity.v1",
  "playbook.onboarding.v2",
  "playbook.isPro",
];

/**
 * Clear local playbook cache after sign-out / account deletion.
 *
 * `playbook.isPro` is only a cache of the phone's StoreKit answer: the iOS shell
 * re-publishes it from the Apple ID on every launch (StoreKit, not the account,
 * decides). Clearing it here keeps a stale "pro" from outliving the account
 * until the shell reports again; it never decides onboarding or the paywall.
 */
export function clearLocalUserData(reason: "signOut" | "deleteAccount" = "signOut") {
  try {
    for (const k of USER_DATA_KEYS) localStorage.removeItem(k);
  } catch {
    // ignore quota / private mode
  }
  // "Coach {name}" (also tells the shell to clear its copy), then the rest of the shell state.
  try { setCoachName(""); } catch { /* ignore */ }
  NativeBridge.syncAuthToken(null);
  NativeBridge.accountCleared(reason);
}

/** Sign out of Supabase and clear App Group token via native bridge. */
export function signOutAccount(): Promise<{ ok: boolean; error?: string }> {
  // Clear local state synchronously so the UI can leave the signed-in
  // screens even if supabase.auth.signOut() is slow or hangs.
  clearLocalUserData("signOut");
  trackSignedOut();
  return withExplicitSignOut(async () => {
    clearCachedSession({ forgetDevice: false });
    const { error } = await supabase.auth.signOut();
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  });
}

/**
 * Permanently delete the authenticated account (App Store requirement).
 * Calls the delete-account edge function, then signs out locally.
 */
export async function deleteAccount(): Promise<{ ok: boolean; error?: string }> {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) {
    return { ok: false, error: "Not signed in" };
  }

  // Sign in with Apple accounts: Apple's token must be revoked on delete (Guideline 5.1.1(v)).
  // delete-account revokes the refresh token saved at sign-in; when there is none (signed in on
  // an older build) a build 20+ shell asks Apple for a fresh authorization code first.
  let authorizationCode: string | undefined;
  const providers = (sessionData.session.user.app_metadata?.providers as string[] | undefined) ?? [];
  const isApple = providers.includes("apple") || sessionData.session.user.app_metadata?.provider === "apple";
  if (isApple && NativeBridge.available && shellCan("appleRevoke")) {
    let hasToken = false;
    try {
      const { data: st } = await supabase.functions.invoke("apple-token", {
        method: "POST",
        body: { action: "status" },
      });
      hasToken = !!(st && typeof st === "object" && (st as { hasToken?: boolean }).hasToken);
    } catch { /* fall through to asking Apple */ }
    if (!hasToken) {
      const auth = await appleRevokeAuth();
      if (auth && !auth.ok && auth.cancelled) {
        return { ok: false, error: "Confirm with Apple to delete your account." };
      }
      if (auth && auth.ok) authorizationCode = auth.authorizationCode;
    }
  }

  const { data, error } = await supabase.functions.invoke("delete-account", {
    method: "POST",
    body: authorizationCode ? { authorizationCode } : {},
  });

  if (error) {
    return { ok: false, error: error.message };
  }
  if (data && typeof data === "object" && "error" in data && (data as { error?: string }).error) {
    return { ok: false, error: String((data as { error: string }).error) };
  }

  trackAccountDeleted();
  return withExplicitSignOut(async () => {
    clearLocalUserData("deleteAccount");
    await supabase.auth.signOut();
    clearCachedSession({ forgetDevice: true });
    return { ok: true };
  });
}

/** Push the current access token to the native App Group for the Share Extension. */
export async function syncAuthTokenToNative() {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token ?? null;
  NativeBridge.syncAuthToken(token);
}
