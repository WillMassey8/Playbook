-- Free tier: 5 free actions total (saves into the playbook + shares of a clip),
-- whichever mix comes first. Stored server-side per user so reinstalling the
-- app (or clearing the WebView) never resets it.
--
-- free_actions      one row per counted action; (user, kind, item_key) is unique so
--                   re-saving / re-sharing the same clip, undo-restores and
--                   Share Extension + in-app double ingests count once.
-- user_entitlements subscription flag mirrored from StoreKit 2 by the iOS shell.
--
-- Writes only happen through SECURITY DEFINER functions; clients can read their
-- own rows (RLS) but cannot insert/update/delete them directly.

create table if not exists public.free_actions (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  kind        text not null check (kind in ('save', 'share')),
  item_key    text not null check (char_length(item_key) between 1 and 2048),
  created_at  timestamptz not null default now(),
  unique (user_id, kind, item_key)
);
create index if not exists free_actions_user_idx on public.free_actions (user_id);

create table if not exists public.user_entitlements (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  is_pro      boolean not null default false,
  source      text not null default 'storekit',
  updated_at  timestamptz not null default now()
);

alter table public.free_actions enable row level security;
alter table public.user_entitlements enable row level security;

drop policy if exists "Users read own free actions" on public.free_actions;
create policy "Users read own free actions" on public.free_actions
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Users read own entitlement" on public.user_entitlements;
create policy "Users read own entitlement" on public.user_entitlements
  for select to authenticated using ((select auth.uid()) = user_id);

revoke insert, update, delete on public.free_actions from anon, authenticated;
revoke insert, update, delete on public.user_entitlements from anon, authenticated;

create or replace function public.free_action_limit()
returns integer language sql immutable set search_path = '' as $$ select 5 $$;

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

-- Client: current usage for the signed-in coach.
create or replace function public.get_free_usage()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
  return public._free_usage_for(auth.uid());
end $$;
revoke all on function public.get_free_usage() from public, anon;
grant execute on function public.get_free_usage() to authenticated;

-- Client: a share of a clip completed (Share… row, Share as Card, Copy Link).
-- Sharing is always allowed; it just counts toward the free limit.
create or replace function public.record_free_share(p_item_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if p_item_key is null or char_length(p_item_key) not between 1 and 2048 then
    raise exception 'invalid item key' using errcode = '22023';
  end if;
  insert into public.free_actions (user_id, kind, item_key)
  values (auth.uid(), 'share', p_item_key)
  on conflict (user_id, kind, item_key) do nothing;
  return public._free_usage_for(auth.uid());
end $$;
revoke all on function public.record_free_share(text) from public, anon;
grant execute on function public.record_free_share(text) to authenticated;

-- Client (iOS shell only): mirror the StoreKit 2 entitlement so the server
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

-- Backfill: every clip already in a playbook counts as a save (matches the old
-- client-side "plays in your playbook" count, so nobody gains or loses saves).
insert into public.free_actions (user_id, kind, item_key, created_at)
select p.user_id, 'save', p.source_url, p.created_at
from public.plays p
where p.source_url is not null
on conflict (user_id, kind, item_key) do nothing;
