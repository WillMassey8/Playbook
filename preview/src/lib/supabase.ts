import { createClient } from "@supabase/supabase-js";
import {
  AUTH_STORAGE_KEY,
  guardedAuthStorage,
  rehydrateAuthStorageFromBackup,
} from "./session";

// Project URL + publishable (anon) key. Safe to ship in the client — access is
// governed by row-level security. Overridable via Vercel env vars.
const SUPABASE_URL =
  (import.meta.env.VITE_SUPABASE_URL as string | undefined) ??
  "https://riwjijzjqfdsfocnzria.supabase.co";

const SUPABASE_ANON_KEY =
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ??
  "sb_publishable_dDyrNmILRObvGMTsDTLb2g_uj94nVXj";

// Put a backup copy back under the default supabase-js key before the client
// reads storage, so a wiped or half-cleared key still restores the session.
rehydrateAuthStorageFromBackup();

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    // Apple sign-in is native (id token); email is a password grant. There is
    // no OAuth redirect hash in the WebView, and a stray URL fragment should
    // not be allowed to disturb a stored session.
    detectSessionInUrl: false,
    storage: guardedAuthStorage,
    storageKey: AUTH_STORAGE_KEY,
  },
});
