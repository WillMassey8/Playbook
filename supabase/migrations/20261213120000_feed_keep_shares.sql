-- PLA-36 follow-up: coach shares are never pushed out of the feed window by auto clips.
-- Keep every coach share (up to max_rows), fill the rest of the window with the newest auto clips,
-- then order everything newest first.
create or replace function public.feed_plays(max_rows integer default 100)
returns table (
  id uuid,
  source_url text,
  source_platform text,
  title text,
  thumbnail_url text,
  embed_url text,
  category_name text,
  created_at timestamptz,
  source_kind text
)
language sql
stable
security definer
set search_path = public
as $$
  with lim as (select least(greatest(coalesce(max_rows, 100), 1), 200) as n),
  u as (
    select p.id, p.source_url, p.source_platform::text as source_platform, p.title,
           p.thumbnail_url, p.embed_url, c.name as category_name, p.created_at,
           'share'::text as source_kind, 0 as prio, (p.category_id is null) as uncategorized
    from public.plays p
    left join public.categories c on c.id = p.category_id
    where p.source_url is not null
    union all
    select x.id, x.source_url, 'twitter', 'X post', null, null, x.category_name, x.posted_at,
           'x_auto', 1, (x.category_name is null)
    from public.x_feed_clips x
    join public.x_source_accounts a on a.handle = x.account_handle
    where not x.hidden and a.approved and a.active
      and exists (select 1 from public.x_feed_settings s where s.id = 1 and s.enabled)
  ),
  d as (
    select distinct on (u.source_url) u.*
    from u
    order by u.source_url, u.prio, u.uncategorized, u.created_at desc
  ),
  r as (
    select d.*,
           row_number() over (partition by d.source_kind order by d.created_at desc) as rn
    from d
  ),
  shares as (select count(*) as c from (select 1 from r where source_kind = 'share' limit 200) s)
  select r.id, r.source_url, r.source_platform, r.title, r.thumbnail_url, r.embed_url,
         r.category_name, r.created_at, r.source_kind
  from r, lim, shares
  where (r.source_kind = 'share' and r.rn <= lim.n)
     or (r.source_kind <> 'share' and r.rn <= greatest(lim.n - shares.c, lim.n / 2))
  order by r.created_at desc
  limit (select n from lim);
$$;
revoke all on function public.feed_plays(integer) from public, anon;
grant execute on function public.feed_plays(integer) to authenticated;
