-- PLA-36: auto-fill the global feed with play clips from curated X accounts.
-- Everything is gated: an account must be approved AND x_feed_settings.enabled must be true
-- before a single clip reaches feed_plays(). Both start OFF. Videos are never stored:
-- rows hold only the post URL; the app streams the MP4 from X's CDN like coach shares.

create table if not exists public.x_source_accounts (
  handle            text primary key,
  x_user_id         text unique,
  display_name      text,
  followers         integer,
  video_posts_30d   integer,
  focus             text,           -- offense / defense / both / special teams
  level             text,           -- NFL / college / HS / mixed
  sample_url        text,
  approved          boolean not null default false,
  active            boolean not null default true,
  last_seen_id      text,
  last_pulled_at    timestamptz,
  notes             text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table if not exists public.x_feed_settings (
  id                      integer primary key default 1 check (id = 1),
  enabled                 boolean not null default false,
  max_new_per_account     integer not null default 6,
  max_age_days            integer not null default 21,
  updated_at              timestamptz not null default now()
);
insert into public.x_feed_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.x_feed_clips (
  id              uuid primary key default gen_random_uuid(),
  tweet_id        text not null unique,
  source_url      text not null unique,
  account_handle  text not null references public.x_source_accounts(handle) on update cascade on delete cascade,
  category_name   text,
  post_text       text,             -- kept for re-categorizing; never shown in the app
  posted_at       timestamptz not null,
  hidden          boolean not null default false,
  created_at      timestamptz not null default now()
);
create index if not exists x_feed_clips_posted_idx on public.x_feed_clips (posted_at desc);

create table if not exists public.x_feed_runs (
  id          bigserial primary key,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  source      text,
  dry_run     boolean not null,
  accounts    integer,
  fetched     integer,
  kept        integer,
  inserted    integer,
  details     jsonb
);

alter table public.x_source_accounts enable row level security;
alter table public.x_feed_settings  enable row level security;
alter table public.x_feed_clips     enable row level security;
alter table public.x_feed_runs      enable row level security;
revoke all on public.x_source_accounts, public.x_feed_settings, public.x_feed_clips, public.x_feed_runs from anon, authenticated;

-- Cron shared secret (generated here, never leaves the database except to the edge function).
create extension if not exists pgcrypto;
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'x_feed_cron_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'x_feed_cron_secret', 'PLA-36 x-feed-pull cron auth');
  end if;
end $$;

create or replace function public.x_feed_cron_secret()
returns text language sql stable security definer set search_path = public, vault as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'x_feed_cron_secret' limit 1;
$$;
revoke all on function public.x_feed_cron_secret() from public, anon, authenticated;
grant execute on function public.x_feed_cron_secret() to service_role;

-- feed_plays: coach-shared clips plus (only when enabled) auto-pulled clips from approved accounts.
-- source_kind lets the app show an auto clip with no category as General instead of Pass Plays.
drop function if exists public.feed_plays(integer);
create function public.feed_plays(max_rows integer default 100)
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
  select t.id, t.source_url, t.source_platform, t.title, t.thumbnail_url, t.embed_url,
         t.category_name, t.created_at, t.source_kind
  from (
    select distinct on (u.source_url) u.*
    from (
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
    ) u
    order by u.source_url, u.prio, u.uncategorized, u.created_at desc
  ) t
  order by t.created_at desc
  limit least(greatest(coalesce(max_rows, 100), 1), 200);
$$;

revoke all on function public.feed_plays(integer) from public, anon;
grant execute on function public.feed_plays(integer) to authenticated;
