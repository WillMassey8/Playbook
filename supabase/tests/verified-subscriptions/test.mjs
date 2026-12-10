import { setup } from "./apply.mjs";
import fs from "node:fs";
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const db = await setup({ upTo: "20261207010000_free_actions_limit.sql", verbose: false });
const A = "00000000-0000-0000-0000-00000000000a", B = "00000000-0000-0000-0000-00000000000b",
      C = "00000000-0000-0000-0000-00000000000c", D = "00000000-0000-0000-0000-00000000000d";
for (const u of [A, B, C, D]) await db.query(`insert into auth.users (id, email) values ($1, $2)`, [u, u + "@t"]);
async function as(uid, sql, params = []) {
  await db.exec(`set role authenticated`);
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
  try { return (await db.query(sql, params)).rows; } finally { await db.exec(`reset role`); }
}
const svc = async (sql, p = []) => (await db.query(sql, p)).rows;
const pro = async u => (await svc(`select public._free_usage_for($1) as u`, [u]))[0].u.is_pro;
// Pre-migration: A is a legacy subscriber.
await as(A, `select public.sync_entitlement(true)`);
// Apply the new migration (and once more: must be idempotent).
const mig = fs.readFileSync(new URL("../../migrations/20261210134837_verified_subscriptions.sql", import.meta.url), "utf8");
await db.exec(mig); await db.exec(mig); ok(true, "migration applies twice (idempotent)");
ok((await svc(`select grandfathered from public.user_entitlements where user_id=$1`, [A]))[0].grandfathered, "existing subscriber A grandfathered");
ok(await pro(A), "A still pro after migration");
ok((await svc(`select public._entitlement_mode() m`))[0].m === "legacy", "mode starts legacy");
// Legacy mode: old shells keep working.
await as(B, `select public.sync_entitlement(true)`); ok(await pro(B), "legacy mode: B sync(true) → pro");
await as(B, `select public.sync_entitlement(false)`); ok(!(await pro(B)), "legacy mode: B sync(false) → not pro");
// Client privileges.
const denied = async (sql, p = []) => { try { await as(C, sql, p); return false; } catch { return true; } };
ok(await denied(`select public.set_entitlement_mode('verified')`), "authenticated cannot switch mode");
ok(await denied(`select public.record_verified_transaction($1,'x','x','com.wymas.Playbook.sub.individual.annual','Production',now(),now()+interval '1 year',null,'client')`, [C]), "authenticated cannot record transactions");
ok(await denied(`select public.clear_legacy_entitlement($1)`, [A]), "authenticated cannot clear others' entitlement");
ok(await denied(`insert into public.app_store_subscriptions (original_transaction_id,user_id,product_id,last_transaction_id,environment,expires_at) values ('f',$1,'p','t','Production',now()+interval '1 year')`, [C]), "authenticated cannot insert subscriptions");
ok(await denied(`select * from public.app_settings`), "authenticated cannot read app_settings");
// Verified transaction for C (via service role, as the edge function does).
const rec = (u, otid, tid, exp, rev = null, src = "client") => svc(
  `select public.record_verified_transaction($1,$2,$3,'com.wymas.Playbook.sub.individual.annual','Sandbox',now(),$4::timestamptz,$5::timestamptz,$6) r`, [u, otid, tid, exp, rev, src]);
await rec(C, "OT1", "T1", new Date(Date.now() + 864e5).toISOString());
ok(await pro(C), "verified sub → C pro");
ok((await svc(`select public._free_usage_for($1) u`, [C]))[0].u.verified === true, "usage reports verified");
ok((await as(C, `select count(*)::int n from public.app_store_subscriptions`))[0].n === 1, "C reads own subscription");
ok((await as(D, `select count(*)::int n from public.app_store_subscriptions`))[0].n === 0, "D cannot read C's subscription");
// Notifications: older tx never shortens; renewal extends; refund revokes.
await rec(null, "OT1", "T0", new Date(Date.now() - 864e5).toISOString(), null, "notification");
ok(await pro(C), "older transaction does not shorten expiry");
const r = await rec(null, "OT1", "T2", new Date(Date.now() + 30 * 864e5).toISOString(), null, "notification");
ok(r[0].r === true, "renewal notification matched");
await rec(null, "OT1", "T2", new Date(Date.now() + 30 * 864e5).toISOString(), new Date().toISOString(), "notification");
ok(!(await pro(C)), "refund/revocation → C not pro");
ok((await rec(null, "UNKNOWN", "T9", new Date(Date.now() + 864e5).toISOString(), null, "notification"))[0].r === false, "unknown notification → no row, returns false");
ok((await svc(`select count(*)::int n from public.app_store_subscriptions where original_transaction_id='UNKNOWN'`))[0].n === 0, "unknown notification created nothing");
// Expired sub.
await rec(D, "OT2", "T5", new Date(Date.now() - 1000).toISOString());
ok(!(await pro(D)), "expired verified sub → not pro");
// Switch to verified: B (legacy on now) gets grandfathered; new forged flag ignored.
await as(B, `select public.sync_entitlement(true)`);
await svc(`select public.set_entitlement_mode('verified')`);
ok(await pro(B), "switch grandfathers B (legacy pro at switch time)");
await as(D, `select public.sync_entitlement(true)`);
ok(!(await pro(D)), "verified mode: forged sync(true) from D ignored");
for (let i = 0; i < 5; i++) await svc(`select public.consume_free_save($1, $2)`, [D, "u" + i]);
const sixth = (await svc(`select public.consume_free_save($1, 'u6') r`, [D]))[0].r;
ok(sixth.allowed === false, "verified mode: D's 6th save blocked by server");
await as(A, `select public.sync_entitlement(false)`); ok(!(await pro(A)), "grandfathered A: device says no sub → not pro");
await as(A, `select public.sync_entitlement(true)`); ok(await pro(A), "grandfathered A resubscribes on old shell → pro");
await rec(D, "OT3", "T6", new Date(Date.now() + 864e5).toISOString());
ok((await svc(`select public.consume_free_save($1, 'u7') r`, [D]))[0].r.allowed === true, "verified mode: D with Apple-verified sub saves");
// clear_legacy_entitlement only removes legacy flag
await svc(`select public.clear_legacy_entitlement($1)`, [D]); ok(await pro(D), "clear_legacy_entitlement leaves verified sub intact");
// Rollback
await svc(`select public.set_entitlement_mode('legacy')`);
await as(D, `select public.sync_entitlement(true)`);
ok((await svc(`select public._entitlement_mode() m`))[0].m === "legacy", "rollback to legacy works");
await svc(`select public.set_entitlement_mode('verified')`);
let bad = false; try { await svc(`select public.set_entitlement_mode('x')`); } catch { bad = true; } ok(bad, "bad mode rejected");
// Account deletion cascades
await svc(`delete from auth.users where id=$1`, [C]);
ok((await svc(`select count(*)::int n from public.app_store_subscriptions where user_id=$1`, [C]))[0].n === 0, "account delete removes subscriptions");
// Hard rollback script restores the old functions and keeps working.
await db.exec(fs.readFileSync(new URL("../../rollback/20261210134837_verified_subscriptions_down.sql", import.meta.url), "utf8"));
await as(B, `select public.sync_entitlement(true)`); ok(await pro(B), "after hard rollback: legacy sync(true) works");
await as(B, `select public.sync_entitlement(false)`); ok(!(await pro(B)), "after hard rollback: sync(false) works");
ok((await svc(`select public.consume_free_save($1, 'z1') r`, [B]))[0].r.allowed === true, "after hard rollback: consume_free_save works");
console.log(fails ? `${fails} FAILED` : "ALL PASS"); process.exit(fails ? 1 : 0);
