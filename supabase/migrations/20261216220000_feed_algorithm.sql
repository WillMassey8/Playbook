-- PLA-37: real feed algorithm. Per-coach seen tracking + a full candidate pool.
create table if not exists public.feed_views (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  clip_key text not null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  views integer not null default 1,
  watched_ms bigint not null default 0,
  primary key (user_id, clip_key)
);
create index if not exists feed_views_user_last_idx on public.feed_views (user_id, last_seen_at desc);
alter table public.feed_views enable row level security;
drop policy if exists "feed_views own select" on public.feed_views;
create policy "feed_views own select" on public.feed_views for select to authenticated using (auth.uid() = user_id);
drop policy if exists "feed_views own delete" on public.feed_views;
create policy "feed_views own delete" on public.feed_views for delete to authenticated using (auth.uid() = user_id);
revoke all on public.feed_views from anon;
grant select, delete on public.feed_views to authenticated;

-- Batched "seen" upsert: items = [{"k": clip_key, "ms": watched_ms, "t": epoch_ms}]
create or replace function public.mark_feed_seen(items jsonb)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare uid uuid := auth.uid(); n integer;
begin
  if uid is null or items is null or jsonb_typeof(items) <> 'array' then return 0; end if;
  insert into public.feed_views as f (user_id, clip_key, first_seen_at, last_seen_at, views, watched_ms)
  select uid, left(e->>'k', 600),
         coalesce(to_timestamp((e->>'t')::double precision / 1000), now()),
         least(coalesce(to_timestamp((e->>'t')::double precision / 1000), now()), now()),
         1, greatest(coalesce((e->>'ms')::bigint, 0), 0)
  from (select distinct on (x->>'k') x as e from jsonb_array_elements(items) with ordinality a(x, o)
        where coalesce(x->>'k', '') <> '' order by x->>'k', o desc limit 200) s
  on conflict (user_id, clip_key) do update
    set last_seen_at = greatest(f.last_seen_at, excluded.last_seen_at),
        views = f.views + 1,
        watched_ms = f.watched_ms + excluded.watched_ms;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.mark_feed_seen(jsonb) from public, anon;
grant execute on function public.mark_feed_seen(jsonb) to authenticated;

create or replace function public.feed_seen(max_rows integer default 3000)
returns table(clip_key text, last_seen_at timestamptz, views integer)
language sql stable security definer set search_path to 'public'
as $$
  select f.clip_key, f.last_seen_at, f.views from public.feed_views f
  where f.user_id = auth.uid()
  order by f.last_seen_at desc
  limit least(greatest(coalesce(max_rows, 3000), 1), 5000);
$$;
revoke all on function public.feed_seen(integer) from public, anon;
grant execute on function public.feed_seen(integer) to authenticated;

-- Full candidate pool for the client-side ranker. Same visibility rules as feed_plays
-- (approved + active accounts, not hidden, auto-pull enabled), plus account + engagement.
create or replace function public.feed_pool(max_rows integer default 1000)
returns table(id uuid, source_url text, source_platform text, title text, thumbnail_url text,
              embed_url text, category_name text, created_at timestamptz, source_kind text,
              account_handle text, saves integer, likes integer)
language sql stable security definer set search_path to 'public'
as $$
  with u as (
    select p.id, p.source_url, p.source_platform::text as source_platform, p.title,
           p.thumbnail_url, p.embed_url, c.name as category_name, p.created_at,
           'share'::text as source_kind, null::text as account_handle, 0 as prio, (p.category_id is null) as uncategorized
    from public.plays p
    left join public.categories c on c.id = p.category_id
    where p.source_url is not null
    union all
    select x.id, x.source_url, 'twitter', 'X post', null, null, x.category_name, x.posted_at,
           'x_auto', x.account_handle, 1, (x.category_name is null)
    from public.x_feed_clips x
    join public.x_source_accounts a on a.handle = x.account_handle
    where not x.hidden and a.approved and a.active
      and exists (select 1 from public.x_feed_settings s where s.id = 1 and s.enabled)
  ),
  d as (
    select distinct on (u.source_url) u.* from u
    order by u.source_url, u.prio, u.uncategorized, u.created_at desc
  ),
  sv as (select source_url, count(*)::int as n from public.plays where source_url is not null group by 1)
  select d.id, d.source_url, d.source_platform, d.title, d.thumbnail_url, d.embed_url,
         d.category_name, d.created_at, d.source_kind, d.account_handle,
         coalesce(sv.n, 0), coalesce(lc.like_count, 0)::int
  from d
  left join sv on sv.source_url = d.source_url
  left join public.play_like_counts lc on lc.source_url = d.source_url
  order by d.created_at desc
  limit least(greatest(coalesce(max_rows, 1000), 1), 2000);
$$;
revoke all on function public.feed_pool(integer) from public, anon;
grant execute on function public.feed_pool(integer) to authenticated;
