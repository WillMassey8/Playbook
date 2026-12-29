/**
 * Free tier: 5 free actions, then the paywall.
 *
 * A "free action" is either a save into the playbook (feed picker, paste-a-link,
 * share-extension intake) or a completed share of a clip (Share… row, Share as
 * Card, Copy Link). Both count toward the same 5, whichever mix comes first.
 *
 * The count lives server-side (public.free_actions, see
 * supabase/migrations/20261207010000_free_actions_limit.sql) so reinstalling the
 * app never resets it. ingest-shared-url enforces it for every new save and
 * answers 402 { code: "free_limit_reached" } once the coach is over the limit.
 *
 * Subscribers are unlimited. Newer iOS shells send Apple-signed StoreKit 2
 * transactions that the verify-subscription edge function checks server-side;
 * older shells mirror a boolean via sync_entitlement() (honoured while
 * app_settings.entitlement_mode = 'legacy'). Restore lifts the block at once.
 */
import { supabase } from "./supabase";
import { isAndroidShell } from "./nativeBridge";
import { canonicalizeSourceUrl } from "./urls";

export const FREE_ACTION_LIMIT = 5;

export type FreeUsage = { used: number; saves: number; shares: number; limit: number; is_pro: boolean };

/** Fired on window whenever the server returns a fresh usage snapshot. */
export const FREE_USAGE_EVENT = "pb-free-usage";
/** Fired when a save was refused because the free limit is used up. */
export const FREE_LIMIT_EVENT = "pb-free-limit-reached";
/** Fired after any successful save so the app can refresh the count. */
export const FREE_SAVED_EVENT = "pb-free-saved";

function parseUsage(raw: unknown): FreeUsage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.used !== "number") return null;
  return {
    used: r.used,
    saves: Number(r.saves ?? 0),
    shares: Number(r.shares ?? 0),
    limit: typeof r.limit === "number" ? r.limit : FREE_ACTION_LIMIT,
    is_pro: r.is_pro === true,
  };
}

function emitUsage(u: FreeUsage | null) {
  if (u && typeof window !== "undefined") window.dispatchEvent(new CustomEvent(FREE_USAGE_EVENT, { detail: u }));
  return u;
}

async function signedIn(): Promise<boolean> {
  const { data } = await supabase.auth.getSession();
  return !!data.session;
}

export async function fetchFreeUsage(): Promise<FreeUsage | null> {
  if (!(await signedIn())) return null;
  try {
    const { data, error } = await supabase.rpc("get_free_usage");
    if (error) return null;
    return emitUsage(parseUsage(data));
  } catch { return null; }
}

function shareKey(url: string): string {
  try { return canonicalizeSourceUrl(url); } catch { return url; }
}

/** A share of a clip completed (not just the sheet opening). Never blocks sharing. */
export async function recordFreeShare(sourceUrl: string): Promise<FreeUsage | null> {
  if (!sourceUrl || !(await signedIn())) return null;
  try {
    const { data, error } = await supabase.rpc("record_free_share", { p_item_key: shareKey(sourceUrl) });
    if (error) return null;
    return emitUsage(parseUsage(data));
  } catch { return null; }
}

// Saves wait for the latest entitlement sync so a just-restored subscriber is
// never refused by the server a moment after Restore succeeds.
let entitlementSync: Promise<unknown> = Promise.resolve();
export function awaitEntitlementSync(): Promise<unknown> {
  return entitlementSync.catch(() => undefined);
}

/**
 * Apple-signed JWS of the device's current StoreKit 2 entitlements, set by shell
 * builds that include shell-patches/verified-subscriptions (undefined on older
 * builds, and until the shell's first entitlement check finishes).
 */
function shellEntitlementJWS(): string[] | undefined {
  if (typeof window === "undefined") return undefined;
  const v = (window as unknown as { __pbStoreKitJWS?: unknown }).__pbStoreKitJWS;
  if (!Array.isArray(v)) return undefined;
  return v.filter((s): s is string => typeof s === "string").slice(0, 20);
}

/**
 * Tell the server about the StoreKit 2 entitlement (iOS shell only).
 * Newer shells hand over Apple's signed transactions, which the
 * verify-subscription edge function checks against Apple's certificates.
 * Older shells (the current App Store build) only have the boolean, which goes
 * through the legacy sync_entitlement() RPC the server still honours.
 */
export function syncEntitlement(isPro: boolean): Promise<FreeUsage | null> {
  const run = async () => {
    if (!(await signedIn())) return null;
    // Android shell: the Play purchase tokens are checked by Google on the
    // server (verify-play-subscription). Never fall back to the legacy
    // sync_entitlement(true) mirror here, which would trust the client.
    if (isAndroidShell()) return syncPlayEntitlement();
    const signedTransactions = shellEntitlementJWS();
    if (signedTransactions) {
      try {
        const { data, error } = await supabase.functions.invoke("verify-subscription", {
          body: { signedTransactions, storekitIsPro: isPro },
        });
        if (!error) {
          const u = parseUsage(data);
          if (u) return emitUsage(u);
        }
      } catch { /* fall back to the legacy mirror below */ }
    }
    try {
      const { data, error } = await supabase.rpc("sync_entitlement", { p_is_pro: isPro });
      if (error) return null;
      return emitUsage(parseUsage(data));
    } catch { return null; }
  };
  const p = entitlementSync.catch(() => undefined).then(run);
  entitlementSync = p;
  return p;
}

type PlayPurchaseToken = { productId: string; purchaseToken: string };

/**
 * Google Play purchase tokens set by the Android shell right before it fires
 * pb-entitlement (undefined until the shell's first Play Billing check ends).
 */
function shellPlayPurchaseTokens(): PlayPurchaseToken[] | undefined {
  if (typeof window === "undefined") return undefined;
  const v = (window as unknown as { __pbPlayPurchaseTokens?: unknown }).__pbPlayPurchaseTokens;
  if (!Array.isArray(v)) return undefined;
  return v
    .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
    .filter(p => typeof p.purchaseToken === "string" && (p.purchaseToken as string).length > 0)
    .map(p => ({ productId: typeof p.productId === "string" ? p.productId : "", purchaseToken: p.purchaseToken as string }))
    .slice(0, 10);
}

/**
 * Android: ask verify-play-subscription to check the device's Play purchases
 * with Google and to re-check purchases already stored for this account
 * (renewals, expiries, refunds). On any error, report the server's current
 * usage instead of trusting the device.
 */
async function syncPlayEntitlement(): Promise<FreeUsage | null> {
  const purchases = shellPlayPurchaseTokens() ?? [];
  try {
    const { data, error } = await supabase.functions.invoke("verify-play-subscription", {
      body: { purchases },
    });
    if (!error) {
      const u = parseUsage(data);
      if (u) return emitUsage(u);
    }
  } catch { /* fall through to the read-only usage fetch */ }
  return fetchFreeUsage();
}

/** True when an edge-function error body says the free limit is used up. */
export function isFreeLimitBody(body: unknown): boolean {
  return !!body && typeof body === "object"
    && ((body as { code?: string }).code === "free_limit_reached"
      || (body as { error?: string }).error === "free_limit_reached");
}

export function announceFreeLimit(source: "save" | "pending-share", url?: string) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(FREE_LIMIT_EVENT, { detail: { source, url } }));
}
