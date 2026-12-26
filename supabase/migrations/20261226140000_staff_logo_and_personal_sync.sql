-- Staff branding (logo + colors) and automatic flow of staff members' personal saves into their staff playbooks.

alter table public.staffs add column if not exists logo_url text;
alter table public.staffs add column if not exists primary_color text;
alter table public.staffs add column if not exists secondary_color text;
alter table public.staffs add column if not exists subtitle text;

-- Map a coach's category name to the app's built-in category id (same ids the save picker stores).
create or replace function public._staff_category_client_id(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case lower(trim(coalesce(p_name, '')))
    when 'pass plays' then '1'
    when 'quick game' then '2'
    when 'rub routes' then '3'
    when 'screen game' then '4'
    when 'screen passes' then '4'
    when 'play action' then '5'
    when 'shot plays' then '6'
    when 'deep shots' then '6'
    when 'run plays' then '7'
    when 'inside zone' then '8'
    when 'outside zone' then '9'
    when 'gap schemes' then '10'
    when 'trap & iso' then '11'
    when 'jet & sweep' then '12'
    when 'qb runs' then '13'
    when 'option' then '14'
    when 'rpos' then '15'
    when 'bubble rpo' then '16'
    when 'glance rpo' then '17'
    when 'peek rpo' then '18'
    when 'seam rpo' then '19'
    when 'trick plays' then '20'
    when 'defense' then '21'
    when 'pass coverage' then '22'
    when 'pressure & blitz' then '23'
    when 'run defense' then '24'
    when 'fronts & technique' then '25'
    when 'special teams' then '26'
    when 'punt & kick' then '27'
    when 'returns' then '28'
    when 'field goals' then '29'
    else null
  end
$$;

-- Copy one personal play into every staff the coach belongs to. Never touches the personal row.
-- Does not count against the free-save limit (the personal save already counted).
create or replace function public._sync_personal_play_to_staffs(p_play_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_play public.plays%rowtype;
  v_cat  text;
begin
  select * into v_play from public.plays where id = p_play_id;
  if not found or v_play.user_id is null or coalesce(trim(v_play.source_url), '') = '' then
    return;
  end if;
  select c.name into v_cat from public.categories c where c.id = v_play.category_id;
  if v_cat is null or lower(v_cat) = 'inbox' then
    return; -- not filed yet
  end if;

  insert into public.staff_plays (
    staff_id, saved_by, saved_by_name, source_url, title,
    category_id, category_name, source_platform, embed_url, thumbnail_url, created_at
  )
  select m.staff_id, v_play.user_id, coalesce(nullif(trim(m.coach_name), ''), 'Coach'),
         v_play.source_url, v_play.title,
         public._staff_category_client_id(v_cat), v_cat,
         v_play.source_platform::text, v_play.embed_url, v_play.thumbnail_url,
         coalesce(v_play.created_at, now())
  from public.staff_members m
  where m.user_id = v_play.user_id
  on conflict (staff_id, source_url) do nothing;
end $$;

create or replace function public._plays_sync_staff()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform public._sync_personal_play_to_staffs(new.id);
  exception when others then
    null; -- never block a personal save
  end;
  return new;
end $$;

drop trigger if exists plays_sync_staff on public.plays;
create trigger plays_sync_staff
  after insert or update of category_id on public.plays
  for each row execute function public._plays_sync_staff();

-- When a coach joins or is added to a staff, bring their existing personal plays in.
create or replace function public._staff_member_backfill()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  begin
    for r in select id from public.plays where user_id = new.user_id loop
      perform public._sync_personal_play_to_staffs(r.id);
    end loop;
  exception when others then
    null;
  end;
  return new;
end $$;

drop trigger if exists staff_members_backfill on public.staff_members;
create trigger staff_members_backfill
  after insert on public.staff_members
  for each row execute function public._staff_member_backfill();

revoke all on function public._sync_personal_play_to_staffs(uuid) from public, anon, authenticated;
revoke all on function public._staff_category_client_id(text) from public, anon;
