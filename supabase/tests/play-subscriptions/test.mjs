import { setup } from "../verified-subscriptions/apply.mjs";
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const db = await setup({ verbose: false });
const mig = (await import("node:fs")).readFileSync(new URL("../../migrations/20261229070000_play_subscriptions.sql", import.meta.url), "utf8");
await db.exec(mig); await db.exec(mig); ok(true, "migration applies twice (idempotent)");
const A = "00000000-0000-0000-0000-00000000000a", B = "00000000-0000-0000-0000-00000000000b";
for (const u of [A, B]) await db.query(`insert into auth.users (id, email) values ($1, $2)`, [u, u + "@t"]);
const svc = async (sql, p = []) => (await db.query(sql, p)).rows;
const pro = async u => (await svc(`select public._free_usage_for($1) as u`, [u]))[0].u.is_pro;
const rec = async (user, tok, entitled, exp, linked = null, state = "SUBSCRIPTION_STATE_ACTIVE") =>
  (await svc(`select public.record_play_subscription($1,$2,'com.wymas.playbook.sub.individual.weekly','weekly',$3,null,now(),$4,$5,true,false,$6,'client') r`, [user, tok, state, exp, entitled, linked]))[0].r;
const fut = new Date(Date.now() + 86400e3 * 5).toISOString(), past = new Date(Date.now() - 86400e3).toISOString();
ok(await rec(A, "token_active_A", true, fut) === "ok", "record active token for A");
ok(await pro(A), "A active Play sub → pro");
ok(!(await pro(B)), "B no sub → not pro");
ok(await rec(A, "token_active_A", false, past, null, "SUBSCRIPTION_STATE_EXPIRED") === "ok", "expiry update");
ok(!(await pro(A)), "A expired → not pro");
await rec(A, "token_active_A", true, fut);
ok(await rec(B, "token_active_A", true, fut) === "owned_by_other", "B presenting A's token → owned_by_other");
ok(!(await pro(B)), "B not pro from A's token");
// plan change via notification: new token linked to A's old token inherits A
ok(await rec(null, "token_new_annual", true, fut, "token_active_A") === "ok", "notification: replacement token attached to linked owner");
ok(!(await svc(`select entitled from public.play_subscriptions where purchase_token='token_active_A'`))[0].entitled, "old linked token stops entitling");
ok(await pro(A), "A still pro via replacement token");
ok(await rec(null, "token_unknown_x", true, fut) === "unknown", "notification for unknown token → unknown");
await svc(`select public.invalidate_play_subscription('token_new_annual','VOIDED')`);
ok(!(await pro(A)), "voided → not pro");
// iOS verified sub still works
await svc(`select public.record_verified_transaction($1,'orig1','t1','p','Sandbox',now(),$2,null,'client')`, [B, fut]);
ok(await pro(B), "App Store verified sub still grants pro");
// grants
await db.exec(`set role authenticated`);
let denied = false;
try { await db.query(`select public.record_play_subscription($1,'tokentok','x',null,'s',null,now(),now(),true,true,false,null,'client')`, [A]); } catch { denied = true; }
await db.exec(`reset role`);
ok(denied, "authenticated cannot call record_play_subscription");
await db.exec(`set role authenticated`);
denied = false;
try { await db.query(`insert into public.play_subscriptions (purchase_token,user_id,product_id,state,expires_at,entitled) values ('forgedtoken',$1,'x','s',now()+interval '1 day',true)`, [A]); } catch { denied = true; }
await db.exec(`reset role`);
ok(denied, "authenticated cannot insert play_subscriptions");
console.log(fails ? `${fails} FAILED` : "ALL PASS");
process.exit(fails ? 1 : 0);
