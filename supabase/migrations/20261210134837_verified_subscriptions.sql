-- Server-side verification of App Store subscriptions.
--
-- Until now the iOS shell's StoreKit flag reached the server through
-- sync_entitlement(bool), which any signed-in client could call with true.
-- Now:
--   * app_store_subscriptions holds Apple-signed transactions verified by the
--     verify-subscription edge function (from the app) and kept current by
--     app-store-notifications (App Store Server Notifications V2).
--   * _is_pro(user) = an active verified subscription, OR the legacy flag while
--     entitlement_mode = 'legacy', OR the legacy flag of a grandfathered user.
--   * entitlement_mode starts as 'legacy', so the App Store build that only
--     knows sync_entitlement(bool) keeps working unchanged. Switch to
--     'verified' with set_entitlement_mode('verified') once the shell build
--     that sends JWS is what most coaches run; that also grandfathers every
--     user whose legacy flag is on at that moment. Roll back with
--     set_entitlement_mode('legacy').
--   * Everyone with is_pro today is grandfathered now: existing paid users keep
--     access in either mode until their own device reports no subscription.

create table if not exists public.app_settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;
insert into public.app_settings (key, value) values ('entitlement_mode', '"legacy"')
on conflict (key) do nothing;

alter table public.user_entitlements
  add column if not exists grandfathered boolean not null default false;
update public.user_entitlements set grandfathered = true where is_pro;

create table if not exists public.app_store_subscriptions (
  original_transaction_id text primary key,
  user_id                 uuid not null references auth.users (id) on delete cascade,
  product_id              text not null,
  last_transaction_id     text not null,
  environment             text not null check (environment in ('Production', 'Sandbox')),
  purchased_at            timestamptz,
  expires_at              timestamptz not null,
  revoked_at              timestamptz,
  last_source             text not null default 'client' check (last_source in ('client', 'notification')),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
create index if not exists app_store_subscriptions_user_idx on public.app_store_subscriptions (user_id);
alter table public.app_store_subscriptions enable row level security;
drop policy if exists "Users read own subscriptions" on public.app_store_subscriptions;
create policy "Users read own subscriptions" on public.app_store_subscriptions
  for select to authenticated using ((select auth.uid()) = user_id);
revoke insert, update, delete on public.app_store_subscriptions from anon, authenticated;

create table if not exists public.app_store_notifications (
  notification_uuid       text primary key,
  notification_type       text not null,
  subtype                 text,
  environment             text,
  original_transaction_id text,
  matched                 boolean not null default false,
  signed_date             timestamptz,
  received_at             timestamptz not null default now()
);
alter table public.app_store_notifications enable row level security;
revoke all on public.app_store_notifications from anon, authenticated;

create or replace function public._entitlement_mode()
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((select s.value #>> '{}' from public.app_settings s where s.key = 'entitlement_mode'), 'legacy');
$$;
revoke all on function public._entitlement_mode() from public, anon, authenticated;

create or replace function public._has_verified_sub(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.app_store_subscriptions s
                 where s.user_id = p_user and s.revoked_at is null and s.expires_at > now());
$$;
revoke all on function public._has_verified_sub(uuid) from public, anon, authenticated;

create or replace function public._is_pro(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public._has_verified_sub(p_user)
      or exists (select 1 from public.user_entitlements e
                 where e.user_id = p_user and e.is_pro
                   and (e.grandfathered or public._entitlement_mode() = 'legacy'));
$$;
revoke all on function public._is_pro(uuid) from public, anon, authenticated;

-- Usage snapshot: same shape as before plus 'verified'.
create or replace function public._free_usage_for(p_user uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'used',     (select count(*) from public.free_actions a where a.user_id = p_user),
    'saves',    (select count(*) from public.free_actions a where a.user_id = p_user and a.kind = 'save'),
    'shares',   (select count(*) from public.free_actions a where a.user_id = p_user and a.kind = 'share'),
    'limit',    public.free_action_limit(),
    'is_pro',   public._is_pro(p_user),
    'verified', public._has_verified_sub(p_user)
  );
$$;
revoke all on function public._free_usage_for(uuid) from public, anon, authenticated;
grant execute on function public._free_usage_for(uuid) to service_role;

-- Legacy client mirror (current App Store build). false always applies (it can
-- only remove access); true applies in 'legacy' mode or for grandfathered users.
create or replace function public.sync_entitlement(p_is_pro boolean)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if coalesce(p_is_pro, false) = false then
    insert into public.user_entitlements (user_id, is_pro, source, updated_at)
    values (v_uid, false, 'storekit', now())
    on conflict (user_id) do update set is_pro = false, source = 'storekit', updated_at = now();
  elsif public._entitlement_mode() = 'legacy' then
    insert into public.user_entitlements (user_id, is_pro, source, updated_at)
    values (v_uid, true, 'storekit', now())
    on conflict (user_id) do update set is_pro = true, source = 'storekit', updated_at = now();
  else
    update public.user_entitlements set is_pro = true, updated_at = now()
    where user_id = v_uid and grandfathered;
  end if;
  return public._free_usage_for(v_uid);
end $$;
revoke all on function public.sync_entitlement(boolean) from public, anon;
grant execute on function public.sync_entitlement(boolean) to authenticated;

-- Server only (verify-subscription): the device's StoreKit reported no subscription.
create or replace function public.clear_legacy_entitlement(p_user uuid)
returns void language sql security definer set search_path = '' as $$
  update public.user_entitlements set is_pro = false, updated_at = now() where user_id = p_user and is_pro;
$$;
revoke all on function public.clear_legacy_entitlement(uuid) from public, anon, authenticated;
grant execute on function public.clear_legacy_entitlement(uuid) to service_role;

-- Server only (edge functions, after Apple-signature verification).
-- p_user set (from the app): upsert and bind the subscription to that user (the
-- latest PlaySave account to present a transaction owns it).
-- p_user null (from a notification): update an existing row only.
-- An older transaction never shortens expiry or clears a newer revocation.
create or replace function public.record_verified_transaction(
  p_user uuid, p_original_transaction_id text, p_transaction_id text, p_product_id text,
  p_environment text, p_purchased_at timestamptz, p_expires_at timestamptz,
  p_revoked_at timestamptz, p_source text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_found boolean;
begin
  if p_user is not null then
    insert into public.app_store_subscriptions as s
      (original_transaction_id, user_id, product_id, last_transaction_id, environment,
       purchased_at, expires_at, revoked_at, last_source)
    values (p_original_transaction_id, p_user, p_product_id, p_transaction_id, p_environment,
            p_purchased_at, p_expires_at, p_revoked_at, p_source)
    on conflict (original_transaction_id) do update set
      user_id             = excluded.user_id,
      product_id          = case when excluded.expires_at >= s.expires_at then excluded.product_id else s.product_id end,
      last_transaction_id = case when excluded.expires_at >= s.expires_at then excluded.last_transaction_id else s.last_transaction_id end,
      purchased_at        = case when excluded.expires_at >= s.expires_at then excluded.purchased_at else s.purchased_at end,
      revoked_at          = case when excluded.expires_at >= s.expires_at
                                   or excluded.last_transaction_id = s.last_transaction_id
                                 then excluded.revoked_at else s.revoked_at end,
      expires_at          = greatest(s.expires_at, excluded.expires_at),
      environment         = excluded.environment,
      last_source         = excluded.last_source,
      updated_at          = now();
    return true;
  end if;
  update public.app_store_subscriptions s set
    product_id          = case when p_expires_at >= s.expires_at then p_product_id else s.product_id end,
    last_transaction_id = case when p_expires_at >= s.expires_at then p_transaction_id else s.last_transaction_id end,
    purchased_at        = case when p_expires_at >= s.expires_at then p_purchased_at else s.purchased_at end,
    revoked_at          = case when p_expires_at >= s.expires_at or p_transaction_id = s.last_transaction_id
                               then p_revoked_at else s.revoked_at end,
    expires_at          = greatest(s.expires_at, p_expires_at),
    last_source         = p_source,
    updated_at          = now()
  where s.original_transaction_id = p_original_transaction_id;
  get diagnostics v_found = row_count;
  return v_found;
end $$;
revoke all on function public.record_verified_transaction(uuid, text, text, text, text, timestamptz, timestamptz, timestamptz, text) from public, anon, authenticated;
grant execute on function public.record_verified_transaction(uuid, text, text, text, text, timestamptz, timestamptz, timestamptz, text) to service_role;

-- Free-save gate (ingest-shared-url): unchanged except it asks _is_pro().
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
  v_pro := public._is_pro(p_user);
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

-- Owner switch (SQL editor / service role only).
--   select public.set_entitlement_mode('verified');  -- enforce; grandfathers current legacy subscribers
--   select public.set_entitlement_mode('legacy');    -- roll back
create or replace function public.set_entitlement_mode(p_mode text)
returns text language plpgsql security definer set search_path = '' as $$
begin
  if p_mode not in ('legacy', 'verified') then raise exception 'mode must be legacy or verified'; end if;
  if p_mode = 'verified' then
    update public.user_entitlements set grandfathered = true where is_pro and not grandfathered;
  end if;
  insert into public.app_settings (key, value, updated_at) values ('entitlement_mode', to_jsonb(p_mode), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  return p_mode;
end $$;
revoke all on function public.set_entitlement_mode(text) from public, anon, authenticated;
