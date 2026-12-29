// Unit tests for verify-play-subscription and play-rtdn with mocked Google
// responses and an in-memory stand-in for the database RPCs.
//   deno test --allow-env supabase/functions/verify-play-subscription/logic_test.ts
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { decide, validTokenShape } from "./logic.ts";
import { makeHandler, type Deps } from "./index.ts";
import { makeRtdnHandler } from "../play-rtdn/index.ts";
import type { SubscriptionV2 } from "../_shared/google_play.ts";

const USER = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";
const WEEKLY = "com.wymas.playbook.sub.individual.weekly";
const ANNUAL = "com.wymas.playbook.sub.individual.annual";
const future = new Date(Date.now() + 7 * 86400e3).toISOString();
const past = new Date(Date.now() - 86400e3).toISOString();

type Row = { user_id: string; entitled: boolean; expires_at: string; state: string; acknowledged: boolean; linked_token: string | null };

function fakeDb() {
  const rows = new Map<string, Row>();
  const notes: unknown[] = [];
  const acks: string[] = [];
  const admin = {
    rpc(name: string, a: Record<string, unknown>) {
      if (name === "record_play_subscription") {
        const tok = a.p_purchase_token as string;
        const ex = rows.get(tok);
        if (a.p_user && ex && ex.user_id !== a.p_user) return Promise.resolve({ data: "owned_by_other", error: null });
        let owner = (a.p_user as string | null) ?? ex?.user_id ?? null;
        if (!owner && a.p_linked_token) owner = rows.get(a.p_linked_token as string)?.user_id ?? null;
        if (!owner) return Promise.resolve({ data: "unknown", error: null });
        rows.set(tok, {
          user_id: owner, entitled: a.p_entitled as boolean, expires_at: a.p_expires_at as string,
          state: a.p_state as string, acknowledged: a.p_acknowledged as boolean, linked_token: (a.p_linked_token as string) ?? null,
        });
        if (a.p_linked_token && rows.has(a.p_linked_token as string)) {
          const old = rows.get(a.p_linked_token as string)!;
          old.entitled = false; old.state = "REPLACED";
        }
        return Promise.resolve({ data: "ok", error: null });
      }
      if (name === "invalidate_play_subscription") {
        const r = rows.get(a.p_purchase_token as string);
        if (r) { r.entitled = false; r.state = a.p_state as string; }
        return Promise.resolve({ data: !!r, error: null });
      }
      if (name === "play_tokens_for_user") {
        return Promise.resolve({ data: [...rows].filter(([, r]) => r.user_id === a.p_user).map(([t]) => ({ purchase_token: t })), error: null });
      }
      if (name === "_free_usage_for") {
        const pro = [...rows.values()].some((r) => r.user_id === a.p_user && r.entitled && Date.parse(r.expires_at) > Date.now());
        return Promise.resolve({ data: { used: 0, saves: 0, shares: 0, limit: 5, is_pro: pro, verified: pro }, error: null });
      }
      return Promise.resolve({ data: null, error: { message: "unknown rpc " + name } });
    },
    from(_t: string) {
      return { upsert: (v: unknown) => { notes.push(v); return Promise.resolve({ error: null }); } };
    },
  } as unknown as Deps["admin"];
  return { admin, rows, notes, acks };
}

function google(responses: Record<string, { status: number; body: unknown }>, acks: string[]) {
  return ((input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith(":acknowledge")) {
      acks.push(url);
      return Promise.resolve(new Response("", { status: 200 }));
    }
    const m = url.match(/subscriptionsv2\/tokens\/([^?]+)$/);
    const tok = m ? decodeURIComponent(m[1]) : "";
    const r = responses[tok] ?? { status: 400, body: { error: { message: "Invalid Value" } } };
    return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } }));
  }) as typeof fetch;
}

function sub(state: string, productId: string, expiry: string, ack = "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED", extra: Partial<SubscriptionV2> = {}): SubscriptionV2 {
  return { subscriptionState: state, acknowledgementState: ack, lineItems: [{ productId, expiryTime: expiry, offerDetails: { basePlanId: productId.endsWith("weekly") ? "weekly" : "annual" } }], startTime: past, ...extra };
}

function setup(responses: Record<string, { status: number; body: unknown }>, user = USER) {
  const db = fakeDb();
  const deps: Deps = {
    admin: db.admin,
    getUser: (jwt) => Promise.resolve(jwt === "good" ? { id: user } : null),
    accessToken: () => Promise.resolve("ya29.test"),
    fetchGoogle: google(responses, db.acks),
  };
  return { db, deps, handler: makeHandler(deps) };
}

const post = (body: unknown, jwt = "good") =>
  new Request("https://x/verify-play-subscription", { method: "POST", headers: { Authorization: "Bearer " + jwt, "Content-Type": "application/json" }, body: JSON.stringify(body) });

Deno.test("decide: active weekly entitles", () => {
  const d = decide(sub("SUBSCRIPTION_STATE_ACTIVE", WEEKLY, future));
  assertEquals([d.entitled, d.productId, d.basePlanId], [true, WEEKLY, "weekly"]);
});
Deno.test("decide: grace period entitles", () => {
  assertEquals(decide(sub("SUBSCRIPTION_STATE_IN_GRACE_PERIOD", ANNUAL, future)).entitled, true);
});
Deno.test("decide: canceled but not yet expired still entitles", () => {
  assertEquals(decide(sub("SUBSCRIPTION_STATE_CANCELED", ANNUAL, future)).entitled, true);
});
Deno.test("decide: expired", () => {
  const d = decide(sub("SUBSCRIPTION_STATE_EXPIRED", WEEKLY, past));
  assertEquals(d.entitled, false);
});
Deno.test("decide: active state but expiry passed", () => {
  const d = decide(sub("SUBSCRIPTION_STATE_ACTIVE", WEEKLY, past));
  assertEquals([d.entitled, d.reason], [false, "expired"]);
});
Deno.test("decide: on hold / paused / pending do not entitle", () => {
  for (const s of ["SUBSCRIPTION_STATE_ON_HOLD", "SUBSCRIPTION_STATE_PAUSED", "SUBSCRIPTION_STATE_PENDING"]) {
    assertEquals(decide(sub(s, WEEKLY, future)).entitled, false, s);
  }
});
Deno.test("decide: wrong product", () => {
  const d = decide(sub("SUBSCRIPTION_STATE_ACTIVE", "com.other.app.sub", future));
  assertEquals([d.entitled, d.reason], [false, "wrong_product"]);
});
Deno.test("decide: claimed product mismatch", () => {
  const d = decide(sub("SUBSCRIPTION_STATE_ACTIVE", WEEKLY, future), ANNUAL);
  assertEquals([d.entitled, d.reason], [false, "product_mismatch"]);
});
Deno.test("decide: pending acknowledgement flagged", () => {
  assertEquals(decide(sub("SUBSCRIPTION_STATE_ACTIVE", WEEKLY, future, "ACKNOWLEDGEMENT_STATE_PENDING")).needsAck, true);
});
Deno.test("token shape", () => {
  assertEquals([validTokenShape("abcdefghij"), validTokenShape("short"), validTokenShape("has space in it"), validTokenShape(5)], [true, false, false, false]);
});

Deno.test("handler: active purchase grants pro", async () => {
  const { handler, db } = setup({ tok_active_123: { status: 200, body: sub("SUBSCRIPTION_STATE_ACTIVE", WEEKLY, future) } });
  const res = await handler(post({ purchases: [{ productId: WEEKLY, purchaseToken: "tok_active_123" }] }));
  const b = await res.json();
  assertEquals([res.status, b.is_pro, db.rows.get("tok_active_123")?.entitled], [200, true, true]);
});

Deno.test("handler: pending ack is acknowledged server-side", async () => {
  const { handler, db } = setup({ tok_pending_ack: { status: 200, body: sub("SUBSCRIPTION_STATE_ACTIVE", ANNUAL, future, "ACKNOWLEDGEMENT_STATE_PENDING") } });
  const b = await (await handler(post({ purchaseToken: "tok_pending_ack", productId: ANNUAL }))).json();
  assertEquals([b.is_pro, db.acks.length, db.rows.get("tok_pending_ack")?.acknowledged], [true, 1, true]);
});

Deno.test("handler: expired purchase does not grant", async () => {
  const { handler } = setup({ tok_expired_123: { status: 200, body: sub("SUBSCRIPTION_STATE_EXPIRED", WEEKLY, past) } });
  const b = await (await handler(post({ purchases: [{ productId: WEEKLY, purchaseToken: "tok_expired_123" }] }))).json();
  assertEquals(b.is_pro, false);
});

Deno.test("handler: renewal then expiry is picked up on re-check", async () => {
  const responses: Record<string, { status: number; body: unknown }> = { tok_renew_1234: { status: 200, body: sub("SUBSCRIPTION_STATE_ACTIVE", WEEKLY, future) } };
  const { handler } = setup(responses);
  assertEquals((await (await handler(post({ purchases: [{ purchaseToken: "tok_renew_1234", productId: WEEKLY }] }))).json()).is_pro, true);
  // Subscription expires; device no longer lists it, app opens and sends [].
  responses.tok_renew_1234 = { status: 200, body: sub("SUBSCRIPTION_STATE_EXPIRED", WEEKLY, past) };
  assertEquals((await (await handler(post({ purchases: [], playIsPro: false }))).json()).is_pro, false);
});

Deno.test("handler: canceled keeps pro until expiry", async () => {
  const { handler } = setup({ tok_cancel_123: { status: 200, body: sub("SUBSCRIPTION_STATE_CANCELED", ANNUAL, future) } });
  assertEquals((await (await handler(post({ purchases: [{ purchaseToken: "tok_cancel_123", productId: ANNUAL }] }))).json()).is_pro, true);
});

Deno.test("handler: bad token (Google 400) does not grant", async () => {
  const { handler } = setup({});
  const b = await (await handler(post({ purchases: [{ purchaseToken: "tok_bogus_12345", productId: WEEKLY }] }))).json();
  assertEquals([b.is_pro, b.play[0].reason], [false, "invalid_token"]);
});

Deno.test("handler: token for another package (Google 404) does not grant", async () => {
  const { handler } = setup({ tok_otherpkg_1: { status: 404, body: { error: { message: "No application was found for the given package name." } } } });
  const b = await (await handler(post({ purchases: [{ purchaseToken: "tok_otherpkg_1", productId: WEEKLY }] }))).json();
  assertEquals([b.is_pro, b.play[0].reason], [false, "invalid_token"]);
});

Deno.test("handler: wrong product does not grant", async () => {
  const { handler } = setup({ tok_wrongprod_1: { status: 200, body: sub("SUBSCRIPTION_STATE_ACTIVE", "com.other.app.sub", future) } });
  const b = await (await handler(post({ purchases: [{ purchaseToken: "tok_wrongprod_1" }] }))).json();
  assertEquals([b.is_pro, b.play[0].reason], [false, "wrong_product"]);
});

Deno.test("handler: a purchase bound to another account is not granted", async () => {
  const { handler, db } = setup({ tok_shared_123: { status: 200, body: sub("SUBSCRIPTION_STATE_ACTIVE", WEEKLY, future) } });
  db.rows.set("tok_shared_123", { user_id: OTHER, entitled: true, expires_at: future, state: "SUBSCRIPTION_STATE_ACTIVE", acknowledged: true, linked_token: null });
  const b = await (await handler(post({ purchases: [{ purchaseToken: "tok_shared_123", productId: WEEKLY }] }))).json();
  assertEquals([b.is_pro, b.play[0].reason, db.rows.get("tok_shared_123")?.user_id], [false, "owned_by_other", OTHER]);
});

Deno.test("handler: Google outage does not revoke an existing entitlement", async () => {
  const responses: Record<string, { status: number; body: unknown }> = { tok_outage_123: { status: 200, body: sub("SUBSCRIPTION_STATE_ACTIVE", WEEKLY, future) } };
  const { handler } = setup(responses);
  await handler(post({ purchases: [{ purchaseToken: "tok_outage_123", productId: WEEKLY }] }));
  responses.tok_outage_123 = { status: 503, body: {} };
  const b = await (await handler(post({ purchases: [{ purchaseToken: "tok_outage_123", productId: WEEKLY }] }))).json();
  assertEquals([b.is_pro, b.google_unavailable], [true, true]);
});

Deno.test("handler: unauthenticated rejected", async () => {
  const { handler } = setup({});
  assertEquals((await handler(post({ purchases: [] }, "bad"))).status, 401);
  const noAuth = await handler(new Request("https://x/", { method: "POST", body: "{}" }));
  assertEquals(noAuth.status, 401);
});

Deno.test("handler: malformed token rejected without calling Google", async () => {
  const { handler } = setup({});
  const b = await (await handler(post({ purchases: [{ purchaseToken: "x" }] }))).json();
  assertEquals([b.is_pro, b.play[0].reason], [false, "bad_token_shape"]);
});

// ── RTDN ──
const rtdnReq = (payload: unknown, token = "s3cret") =>
  new Request("https://x/play-rtdn?token=" + token, {
    method: "POST",
    body: JSON.stringify({ message: { data: btoa(JSON.stringify(payload)), messageId: "m" + Math.random() } }),
  });

Deno.test("rtdn: rejects missing/wrong secret", async () => {
  const { deps } = setup({});
  const h = makeRtdnHandler(deps, () => "s3cret");
  assertEquals((await h(rtdnReq({}, "wrong"))).status, 401);
  const h2 = makeRtdnHandler(deps, () => undefined);
  assertEquals((await h2(rtdnReq({}))).status, 401);
});

Deno.test("rtdn: renewal extends, expiry revokes", async () => {
  const responses: Record<string, { status: number; body: unknown }> = { tok_rtdn_12345: { status: 200, body: sub("SUBSCRIPTION_STATE_ACTIVE", WEEKLY, future) } };
  const { deps, db } = setup(responses);
  db.rows.set("tok_rtdn_12345", { user_id: USER, entitled: true, expires_at: past, state: "SUBSCRIPTION_STATE_ACTIVE", acknowledged: true, linked_token: null });
  const h = makeRtdnHandler(deps, () => "s3cret");
  let b = await (await h(rtdnReq({ packageName: "com.wymas.playbook", eventTimeMillis: String(Date.now()), subscriptionNotification: { notificationType: 2, purchaseToken: "tok_rtdn_12345" } }))).json();
  assertEquals([b.matched, db.rows.get("tok_rtdn_12345")?.entitled], [true, true]);
  responses.tok_rtdn_12345 = { status: 200, body: sub("SUBSCRIPTION_STATE_EXPIRED", WEEKLY, past) };
  b = await (await h(rtdnReq({ packageName: "com.wymas.playbook", subscriptionNotification: { notificationType: 13, purchaseToken: "tok_rtdn_12345" } }))).json();
  assertEquals(db.rows.get("tok_rtdn_12345")?.entitled, false);
  assertEquals(db.notes.length, 2);
});

Deno.test("rtdn: wrong package ignored", async () => {
  const { deps } = setup({});
  const h = makeRtdnHandler(deps, () => "s3cret");
  const b = await (await h(rtdnReq({ packageName: "com.evil.app", subscriptionNotification: { notificationType: 2, purchaseToken: "tok_rtdn_12345" } }))).json();
  assertEquals(b.ignored, "wrong_package");
});

Deno.test("rtdn: voided purchase revokes", async () => {
  const { deps, db } = setup({ tok_void_12345: { status: 200, body: sub("SUBSCRIPTION_STATE_CANCELED", WEEKLY, future) } });
  db.rows.set("tok_void_12345", { user_id: USER, entitled: true, expires_at: future, state: "SUBSCRIPTION_STATE_ACTIVE", acknowledged: true, linked_token: null });
  const h = makeRtdnHandler(deps, () => "s3cret");
  await h(rtdnReq({ packageName: "com.wymas.playbook", voidedPurchaseNotification: { purchaseToken: "tok_void_12345", productType: 1 } }));
  assertEquals(db.rows.get("tok_void_12345")?.entitled, false);
});
