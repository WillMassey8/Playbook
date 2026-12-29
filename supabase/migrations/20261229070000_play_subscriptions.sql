-- Server-side verification of Google Play subscriptions (Android).
--
-- Until now the Android shell's Play Billing flag reached the server through
-- sync_entitlement(bool), which any signed-in client could call with true.
-- Now:
--   * play_subscriptions holds Google Play purchases checked by the
--     verify-play-subscription edge function against the Play Developer API
--     (purchases.subscriptionsv2.get), and kept current on app open (re-check)
--     and by play-rtdn (Real-time Developer Notifications), when configured.
--   * _has_verified_sub(user) is true for an active verified App Store
--     subscription OR an active verified Google Play subscription.
--   * The Android web path never calls sync_entitlement(true) any more.
-- The App Store tables and functions are unchanged.

create table if not exists public.play_subscriptions (
  purchase_token   text primary key,
  user_id          uuid not null references auth.users (id) on delete cascade,
  product_id       text not null,
  base_plan_id     text,
  state            text not null,
  latest_order_id  text,
  started_at       timestamptz,
  expires_at       timestamptz not null,
  entitled         boolean not null default false,
  acknowledged     boolean not null default false,
  is_test          boolean not null default false,
  linked_token     text,
  last_source      text not null default 'client' check (last_source in ('client', 'notification', 'recheck')),
  checked_at       timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists play_subscriptions_user_idx on public.play_subscriptions (user_id);
create index if not exists play_subscriptions_linked_idx on public.play_subscriptions (linked_token);
alter table public.play_subscriptions enable row level security;
drop policy if exists "Users read own Play subscriptions" on public.play_subscriptions;
create policy "Users read own Play subscriptions" on public.play_subscriptions
  for select to authenticated using ((select auth.uid()) = user_id);
revoke insert, update, delete on public.play_subscriptions from anon, authenticated;

create table if not exists public.play_notifications (
  message_id        text primary key,
  notification_type text,
  package_name      text,
  matched           boolean not null default false,
  event_at          timestamptz,
  received_at       timestamptz not null default now()
);
alter table public.play_notifications enable row level security;
revoke all on public.play_notifications from anon, authenticated;

create or replace function public._has_verified_sub(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.app_store_subscriptions s
                 where s.user_id = p_user and s.revoked_at is null and s.expires_at > now())
      or exists (select 1 from public.play_subscriptions p
                 where p.user_id = p_user and p.entitled and p.expires_at > now());
$$;
revoke all on function public._has_verified_sub(uuid) from public, anon, authenticated;

-- Server only. Records what Google said about one purchase token.
-- p_user set (from the app): bind the token to that user. A token already bound
--   to another account is NOT moved (returns 'owned_by_other') so one purchase
--   can't unlock several accounts. If p_linked_token is bound to p_user (plan
--   change / resubscribe), the new token inherits that owner.
-- p_user null (notification / recheck): update an existing row only.
-- When the new token replaces an older linked token, the older row stops
-- entitling (Google says the old token is no longer valid).
create or replace function public.record_play_subscription(
  p_user uuid, p_purchase_token text, p_product_id text, p_base_plan_id text,
  p_state text, p_latest_order_id text, p_started_at timestamptz, p_expires_at timestamptz,
  p_entitled boolean, p_acknowledged boolean, p_is_test boolean, p_linked_token text,
  p_source text)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid;
begin
  if p_purchase_token is null or length(p_purchase_token) < 8 then
    return 'bad_token';
  end if;
  select s.user_id into v_owner from public.play_subscriptions s where s.purchase_token = p_purchase_token;

  if p_user is not null then
    if v_owner is not null and v_owner <> p_user then
      return 'owned_by_other';
    end if;
    insert into public.play_subscriptions as s
      (purchase_token, user_id, product_id, base_plan_id, state, latest_order_id, started_at,
       expires_at, entitled, acknowledged, is_test, linked_token, last_source, checked_at)
    values (p_purchase_token, p_user, p_product_id, p_base_plan_id, p_state, p_latest_order_id, p_started_at,
            p_expires_at, p_entitled, p_acknowledged, p_is_test, p_linked_token, p_source, now())
    on conflict (purchase_token) do update set
      product_id      = excluded.product_id,
      base_plan_id    = excluded.base_plan_id,
      state           = excluded.state,
      latest_order_id = excluded.latest_order_id,
      started_at      = coalesce(excluded.started_at, s.started_at),
      expires_at      = excluded.expires_at,
      entitled        = excluded.entitled,
      acknowledged    = excluded.acknowledged,
      is_test         = excluded.is_test,
      linked_token    = coalesce(excluded.linked_token, s.linked_token),
      last_source     = excluded.last_source,
      checked_at      = now(),
      updated_at      = now();
  else
    if v_owner is null and p_linked_token is not null then
      -- Plan change: the replacement token is new; attach it to the owner of the old one.
      select s.user_id into v_owner from public.play_subscriptions s where s.purchase_token = p_linked_token;
      if v_owner is null then return 'unknown'; end if;
      insert into public.play_subscriptions
        (purchase_token, user_id, product_id, base_plan_id, state, latest_order_id, started_at,
         expires_at, entitled, acknowledged, is_test, linked_token, last_source, checked_at)
      values (p_purchase_token, v_owner, p_product_id, p_base_plan_id, p_state, p_latest_order_id, p_started_at,
              p_expires_at, p_entitled, p_acknowledged, p_is_test, p_linked_token, p_source, now());
    elsif v_owner is null then
      return 'unknown';
    else
      update public.play_subscriptions s set
        product_id      = p_product_id,
        base_plan_id    = coalesce(p_base_plan_id, s.base_plan_id),
        state           = p_state,
        latest_order_id = coalesce(p_latest_order_id, s.latest_order_id),
        expires_at      = p_expires_at,
        entitled        = p_entitled,
        acknowledged    = p_acknowledged,
        is_test         = p_is_test,
        linked_token    = coalesce(p_linked_token, s.linked_token),
        last_source     = p_source,
        checked_at      = now(),
        updated_at      = now()
      where s.purchase_token = p_purchase_token;
    end if;
  end if;

  if p_linked_token is not null and p_linked_token <> p_purchase_token then
    update public.play_subscriptions set entitled = false, state = 'REPLACED', updated_at = now()
    where purchase_token = p_linked_token;
  end if;
  return 'ok';
end $$;
revoke all on function public.record_play_subscription(uuid, text, text, text, text, text, timestamptz, timestamptz, boolean, boolean, boolean, text, text) from public, anon, authenticated;
grant execute on function public.record_play_subscription(uuid, text, text, text, text, text, timestamptz, timestamptz, boolean, boolean, boolean, text, text) to service_role;

-- Server only: Google no longer knows this token (invalid / purged). Stop entitling.
create or replace function public.invalidate_play_subscription(p_purchase_token text, p_state text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  update public.play_subscriptions set entitled = false, state = coalesce(p_state, 'INVALID'),
    checked_at = now(), updated_at = now()
  where purchase_token = p_purchase_token;
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;
revoke all on function public.invalidate_play_subscription(text, text) from public, anon, authenticated;
grant execute on function public.invalidate_play_subscription(text, text) to service_role;

-- Server only: tokens stored for a user, for re-checks on app open.
create or replace function public.play_tokens_for_user(p_user uuid)
returns table (purchase_token text, product_id text)
language sql stable security definer set search_path = '' as $$
  select s.purchase_token, s.product_id from public.play_subscriptions s
  where s.user_id = p_user
  order by s.updated_at desc limit 10;
$$;
revoke all on function public.play_tokens_for_user(uuid) from public, anon, authenticated;
grant execute on function public.play_tokens_for_user(uuid) to service_role;
