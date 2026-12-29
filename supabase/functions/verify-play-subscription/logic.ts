/**
 * Pure decision logic: turn a SubscriptionPurchaseV2 from Google into an
 * entitlement decision. Kept free of I/O so it can be unit tested.
 */
import { PLAY_PRODUCTS, type SubscriptionV2 } from "../_shared/google_play.ts";

export interface PlayDecision {
  productId: string | null;
  basePlanId: string | null;
  state: string;
  expiresAt: string | null;
  startedAt: string | null;
  entitled: boolean;
  needsAck: boolean;
  acknowledged: boolean;
  isTest: boolean;
  linkedToken: string | null;
  latestOrderId: string | null;
  reason: string;
}

// States in which the coach still has access until expires_at.
// CANCELED = auto-renew turned off, paid time remains (Google keeps it until expiry).
const ENTITLING_STATES = new Set([
  "SUBSCRIPTION_STATE_ACTIVE",
  "SUBSCRIPTION_STATE_IN_GRACE_PERIOD",
  "SUBSCRIPTION_STATE_CANCELED",
]);

export function decide(sub: SubscriptionV2, claimedProductId?: string | null, now = Date.now()): PlayDecision {
  const state = sub.subscriptionState ?? "SUBSCRIPTION_STATE_UNSPECIFIED";
  const items = (sub.lineItems ?? []).filter((li) => typeof li.productId === "string");
  const ours = items.filter((li) => (PLAY_PRODUCTS as readonly string[]).includes(li.productId!));
  // Latest expiry among our products.
  let best: (typeof items)[number] | undefined;
  for (const li of ours) {
    if (!best || Date.parse(li.expiryTime ?? "") > Date.parse(best.expiryTime ?? "")) best = li;
  }
  const productId = best?.productId ?? items[0]?.productId ?? null;
  const expiresAt = best?.expiryTime ?? null;
  const expMs = expiresAt ? Date.parse(expiresAt) : NaN;
  const acknowledged = sub.acknowledgementState === "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED";

  let entitled = false;
  let reason = "ok";
  if (!best) reason = "wrong_product";
  else if (claimedProductId && claimedProductId !== best.productId &&
    !ours.some((li) => li.productId === claimedProductId)) reason = "product_mismatch";
  else if (!ENTITLING_STATES.has(state)) reason = "state_" + state.replace("SUBSCRIPTION_STATE_", "").toLowerCase();
  else if (!Number.isFinite(expMs)) reason = "no_expiry";
  else if (expMs <= now) reason = "expired";
  else entitled = true;

  return {
    productId,
    basePlanId: best?.offerDetails?.basePlanId ?? null,
    state,
    expiresAt: Number.isFinite(expMs) ? new Date(expMs).toISOString() : null,
    startedAt: sub.startTime && Number.isFinite(Date.parse(sub.startTime)) ? new Date(sub.startTime).toISOString() : null,
    entitled,
    needsAck: entitled && !acknowledged && sub.acknowledgementState !== undefined
      ? sub.acknowledgementState === "ACKNOWLEDGEMENT_STATE_PENDING" : entitled && !acknowledged,
    acknowledged,
    isTest: sub.testPurchase !== undefined && sub.testPurchase !== null,
    linkedToken: sub.linkedPurchaseToken ?? null,
    latestOrderId: sub.latestOrderId ?? null,
    reason,
  };
}

/** Tokens are opaque strings; reject obviously bad input before calling Google. */
export function validTokenShape(t: unknown): t is string {
  return typeof t === "string" && t.length >= 8 && t.length <= 4096 && !/[\s/]/.test(t);
}
