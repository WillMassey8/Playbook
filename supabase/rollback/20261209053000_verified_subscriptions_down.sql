-- ROLLBACK for 20261209053000_verified_subscriptions.sql (NOT a migration; run by hand
-- in the SQL editor only if the soft rollback is not enough).
--
-- Soft rollback first (no schema change, instant):
--   select public.set_entitlement_mode('legacy');
--
-- This hard rollback restores the three functions exactly as
-- 20261207010000_free_actions_limit.sql defined them and drops the new helpers.
-- Tables app_store_subscriptions / app_store_notifications / app_settings and the
-- user_entitlements.grandfathered column are KEPT (no data loss); drop them by hand
-- later if wanted. Also delete the two edge functions (verify-subscription,
-- app-store-notifications) — the web app falls back to sync_entitlement() when
-- verify-subscription errors.
begin;
-- Usage snapshot for one user (internal helper).
create or replace function public._free_usage_for(p_user uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'used',   (select count(*) from public.free_actions a where a.user_id = p_user),
    'saves',  (select count(*) from public.free_actions a where a.user_id = p_user and a.kind = 'save'),
    'shares', (select count(*) from public.free_actions a where a.user_id = p_user and a.kind = 'share'),
    'limit',  public.free_action_limit(),
    'is_pro', coalesce((select e.is_pro from public.user_entitlements e where e.user_id = p_user), false)
  );
$$;
revoke all on function public._free_usage_for(uuid) from public, anon, authenticated;
-- lets subscribers save without limit (and Restore lifts the block at once).
create or replace function public.sync_entitlement(p_is_pro boolean)
returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
  insert into public.user_entitlements (user_id, is_pro, source, updated_at)
  values (auth.uid(), coalesce(p_is_pro, false), 'storekit', now())
  on conflict (user_id) do update set is_pro = excluded.is_pro, source = excluded.source, updated_at = now();
  return public._free_usage_for(auth.uid());
end $$;
revoke all on function public.sync_entitlement(boolean) from public, anon;
grant execute on function public.sync_entitlement(boolean) to authenticated;
-- Server (ingest-shared-url, service role): may this user save p_item_key as a
-- NEW play? Atomic per user. Already-counted clips are always allowed.
create or replace function public.consume_free_save(p_user uuid, p_item_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_pro  boolean;
  v_used integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('free_actions:' || p_user::text, 0));
  if exists (select 1 from public.free_actions
             where user_id = p_user and kind = 'save' and item_key = p_item_key) then
    return public._free_usage_for(p_user) || jsonb_build_object('allowed', true, 'counted', false);
  end if;
  select coalesce((select is_pro from public.user_entitlements where user_id = p_user), false) into v_pro;
  select count(*) into v_used from public.free_actions where user_id = p_user;
  if not v_pro and v_used >= public.free_action_limit() then
    return public._free_usage_for(p_user) || jsonb_build_object('allowed', false, 'counted', false);
  end if;
  insert into public.free_actions (user_id, kind, item_key) values (p_user, 'save', p_item_key)
  on conflict (user_id, kind, item_key) do nothing;
  return public._free_usage_for(p_user) || jsonb_build_object('allowed', true, 'counted', true);
end $$;
revoke all on function public.consume_free_save(uuid, text) from public, anon, authenticated;
grant execute on function public.consume_free_save(uuid, text) to service_role;
grant execute on function public._free_usage_for(uuid) to service_role;
drop function if exists public.set_entitlement_mode(text);
drop function if exists public.record_verified_transaction(uuid, text, text, text, text, timestamptz, timestamptz, timestamptz, text);
drop function if exists public.clear_legacy_entitlement(uuid);
drop function if exists public._is_pro(uuid);
drop function if exists public._has_verified_sub(uuid);
drop function if exists public._entitlement_mode();
commit;
