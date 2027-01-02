/**
 * PLA-80 — paywall purchase readiness + failure reasons.
 *
 * Why: during App Review of 1.0.3 (build 27) a purchase failed ~0.1 s after the tap and
 * purchase_failed carried no reason, so nobody could tell whether StoreKit had no product,
 * the coach cancelled, or StoreKit threw.
 *
 *  - useStoreProducts(): in a native shell, tells the paywall whether StoreKit has handed the
 *    web its prices yet (window.__pbPrices, set by the shell with the "pb-products" event).
 *    Paywalls show "Loading App Store…" on the buy button until then. If prices still have not
 *    arrived after PRODUCTS_WAIT_MS the button is enabled again (the shell retries loading
 *    products on purchase), so a coach is never stuck behind a disabled button.
 *  - purchaseFailure(): reads the reason / error code / message a newer shell attaches to
 *    "pb-purchase-result". Older shells (build 27 and earlier) send only { success, plan },
 *    which is reported as reason "not_reported".
 *  - Nothing here changes behaviour outside the native shells' paywalls.
 */
import { useEffect, useState } from "react";
import { NativeBridge, isAndroidShell } from "./nativeBridge";

export const PRODUCTS_WAIT_MS = 6000;

export const PURCHASE_RETRY_MESSAGE = "The App Store couldn't complete the purchase. Please try again.";
export const PRODUCTS_RETRY_MESSAGE = "Couldn't reach the App Store. Check your connection and tap Try again.";

type Prices = { weekly?: unknown; annual?: unknown };

function pricesLoaded(): boolean {
  if (typeof window === "undefined") return false;
  const p = (window as unknown as { __pbPrices?: Prices }).__pbPrices;
  if (!p || typeof p !== "object") return false;
  const ok = (v: unknown) => typeof v === "string" && v.length > 0;
  return ok(p.weekly) || ok(p.annual);
}

export interface StoreProductsState {
  /** Buy button may start a purchase. Always true outside a native shell. */
  ready: boolean;
  /** Native shell, prices not in yet, still inside the wait window → show loading. */
  loading: boolean;
  /** Native shell and prices never arrived within the wait window. */
  timedOut: boolean;
}

/** Tracks whether the native shell has delivered StoreKit prices to the web app. */
export function useStoreProducts(): StoreProductsState {
  const native = typeof window !== "undefined" && NativeBridge.available && !isAndroidShell();
  const [loaded, setLoaded] = useState(() => !native || pricesLoaded());
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    if (!native || loaded) return;
    const check = () => { if (pricesLoaded()) setLoaded(true); };
    window.addEventListener("pb-products", check);
    window.addEventListener("pb-entitlement", check);
    const poll = window.setInterval(check, 250);
    const timer = window.setTimeout(() => { check(); setTimedOut(true); }, PRODUCTS_WAIT_MS);
    check();
    return () => {
      window.removeEventListener("pb-products", check);
      window.removeEventListener("pb-entitlement", check);
      window.clearInterval(poll);
      window.clearTimeout(timer);
    };
  }, [native, loaded]);
  return {
    ready: !native || loaded || timedOut,
    loading: native && !loaded && !timedOut,
    timedOut: native && !loaded && timedOut,
  };
}

export interface PurchaseResultDetail {
  success?: boolean;
  plan?: string;
  /** Newer shells: "cancelled" | "pending" | "products_not_loaded" | "product_not_found" | "unknown_plan" | "unverified" | "storekit_error" | "already_subscribed" */
  reason?: string;
  error_code?: string | number;
  error_message?: string;
  cancelled?: boolean;
}

export interface PurchaseFailure {
  reason: string;
  error_code?: string;
  error_message?: string;
  cancelled: boolean;
  products_loaded: boolean;
}

const clip = (v: unknown, n: number) => (v === undefined || v === null ? undefined : String(v).slice(0, n));

export function purchaseFailure(d: PurchaseResultDetail | undefined | null): PurchaseFailure {
  const x = d ?? {};
  const reason = typeof x.reason === "string" && x.reason ? x.reason.slice(0, 60) : "not_reported";
  return {
    reason,
    error_code: clip(x.error_code, 80),
    error_message: clip(x.error_message, 200),
    cancelled: x.cancelled === true || reason === "cancelled",
    products_loaded: pricesLoaded(),
  };
}

/** Coach-facing message for a failed purchase (null when the coach simply cancelled). */
export function purchaseFailureMessage(f: PurchaseFailure): string | null {
  if (f.cancelled) return null;
  if (f.reason === "products_not_loaded" || f.reason === "product_not_found") return PRODUCTS_RETRY_MESSAGE;
  if (f.reason === "pending") return "Your purchase is waiting for approval. We'll unlock Pro as soon as it's approved.";
  return PURCHASE_RETRY_MESSAGE;
}
