-- Real feed like counts. Individual likes stay owner-only; counts are
-- readable aggregates with no user ids. A trigger keeps the counts table
-- in sync so the client never has to scan play_likes.

create table if not exists public.play_likes (
  user_id uuid not null references auth.users(id) on delete cascade,
  source_url text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, source_url),
  constraint play_likes_source_url_nonempty check (length(trim(source_url)) > 0)
);

create index if not exists play_likes_source_url_idx on public.play_likes (source_url);

create table if not exists public.play_like_counts (
  source_url text primary key,
  like_count integer not null default 0 check (like_count >= 0)
);

alter table public.play_likes enable row level security;
alter table public.play_like_counts enable row level security;

drop policy if exists "own likes select" on public.play_likes;
create policy "own likes select" on public.play_likes
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "own likes insert" on public.play_likes;
create policy "own likes insert" on public.play_likes
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "own likes delete" on public.play_likes;
create policy "own likes delete" on public.play_likes
  for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "authenticated read like counts" on public.play_like_counts;
create policy "authenticated read like counts" on public.play_like_counts
  for select to authenticated
  using (true);

create or replace function public.play_likes_adjust_count()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.play_like_counts(source_url, like_count)
    values (new.source_url, 1)
    on conflict (source_url) do update
      set like_count = public.play_like_counts.like_count + 1;
    return new;
  elsif tg_op = 'DELETE' then
    update public.play_like_counts
      set like_count = greatest(like_count - 1, 0)
      where source_url = old.source_url;
    delete from public.play_like_counts
      where source_url = old.source_url and like_count <= 0;
    return old;
  end if;
  return null;
end;
$$;

revoke all on function public.play_likes_adjust_count() from public, anon, authenticated;

drop trigger if exists play_likes_adjust_count on public.play_likes;
create trigger play_likes_adjust_count
  after insert or delete on public.play_likes
  for each row execute function public.play_likes_adjust_count();

create or replace function public.feed_like_counts(p_urls text[])
returns table(source_url text, like_count integer)
language sql
stable
security invoker
set search_path = public
as $$
  select c.source_url, c.like_count
  from public.play_like_counts c
  where c.source_url = any(p_urls)
    and c.like_count > 0;
$$;

revoke all on function public.feed_like_counts(text[]) from public, anon;
grant execute on function public.feed_like_counts(text[]) to authenticated;

grant select, insert, delete on public.play_likes to authenticated;
grant select on public.play_like_counts to authenticated;

comment on table public.play_likes is 'One like per coach per canonical clip URL. RLS is owner-only.';
comment on table public.play_like_counts is 'Aggregate like counts with no user ids. Maintained by trigger.';
