-- Shared Staff Playbook (additive only — no existing tables or policies altered)
-- Lets a coaching staff create one shared playbook alongside each coach's own playbook.

-- 1. Tables
create table if not exists public.staffs (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (char_length(trim(name)) between 1 and 80),
  owner_id     uuid not null references auth.users(id) on delete cascade,
  invite_token text not null unique default encode(extensions.gen_random_bytes(16), 'hex'),
  created_at   timestamptz not null default now()
);

create index if not exists idx_staffs_owner_id on public.staffs (owner_id);

create table if not exists public.staff_members (
  staff_id   uuid not null references public.staffs(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  role       text not null default 'coach' check (role in ('owner', 'coach')),
  coach_name text not null default 'Coach' check (char_length(trim(coach_name)) between 1 and 60),
  joined_at  timestamptz not null default now(),
  primary key (staff_id, user_id)
);

create index if not exists idx_staff_members_user_id on public.staff_members (user_id);

create table if not exists public.staff_plays (
  id              uuid primary key default gen_random_uuid(),
  staff_id        uuid not null references public.staffs(id) on delete cascade,
  saved_by        uuid not null references auth.users(id) on delete cascade,
  saved_by_name   text not null default 'Coach' check (char_length(trim(saved_by_name)) between 1 and 60),
  source_url      text not null check (char_length(trim(source_url)) > 0),
  title           text,
  category_id     text,
  category_name   text not null default 'Offense',
  source_platform text,
  embed_url       text,
  thumbnail_url   text,
  created_at      timestamptz not null default now(),
  unique (staff_id, source_url)
);

create index if not exists idx_staff_plays_staff_created on public.staff_plays (staff_id, created_at desc);
create index if not exists idx_staff_plays_saved_by on public.staff_plays (saved_by);

-- 2. Explicit grants & RLS
revoke all on table public.staffs from public, anon;
revoke all on table public.staff_members from public, anon;
revoke all on table public.staff_plays from public, anon;

grant select, insert, update, delete on table public.staffs to authenticated;
grant select, insert, delete on table public.staff_members to authenticated;
grant select, insert, update, delete on table public.staff_plays to authenticated;

alter table public.staffs enable row level security;
alter table public.staff_members enable row level security;
alter table public.staff_plays enable row level security;

-- 3. Membership helpers (avoid recursive RLS on staff_members)
create or replace function public._is_staff_member(p_staff_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user_id is not null
    and p_user_id = auth.uid()
    and exists (
      select 1
      from public.staff_members sm
      where sm.staff_id = p_staff_id
        and sm.user_id = p_user_id
    );
$$;
revoke all on function public._is_staff_member(uuid, uuid) from public, anon;
grant execute on function public._is_staff_member(uuid, uuid) to authenticated;

create or replace function public._is_staff_owner(p_staff_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user_id is not null
    and p_user_id = auth.uid()
    and exists (
      select 1
      from public.staffs s
      where s.id = p_staff_id
        and s.owner_id = p_user_id
    );
$$;
revoke all on function public._is_staff_owner(uuid, uuid) from public, anon;
grant execute on function public._is_staff_owner(uuid, uuid) to authenticated;

-- 4. RLS policies
create policy "staffs_select_member" on public.staffs
  for select to authenticated
  using (public._is_staff_member(id, (select auth.uid())));

create policy "staffs_insert_owner" on public.staffs
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy "staffs_update_owner" on public.staffs
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "staffs_delete_owner" on public.staffs
  for delete to authenticated
  using (owner_id = (select auth.uid()));

create policy "staff_members_select_member" on public.staff_members
  for select to authenticated
  using (public._is_staff_member(staff_id, (select auth.uid())));

create policy "staff_members_insert_owner" on public.staff_members
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and role = 'owner'
    and public._is_staff_owner(staff_id, (select auth.uid()))
  );

create policy "staff_members_delete_self_or_owner" on public.staff_members
  for delete to authenticated
  using (
    user_id = (select auth.uid())
    or public._is_staff_owner(staff_id, (select auth.uid()))
  );

create policy "staff_plays_select_member" on public.staff_plays
  for select to authenticated
  using (public._is_staff_member(staff_id, (select auth.uid())));

create policy "staff_plays_insert_member" on public.staff_plays
  for insert to authenticated
  with check (
    saved_by = (select auth.uid())
    and public._is_staff_member(staff_id, (select auth.uid()))
  );

create policy "staff_plays_update_member" on public.staff_plays
  for update to authenticated
  using (public._is_staff_member(staff_id, (select auth.uid())))
  with check (public._is_staff_member(staff_id, (select auth.uid())));

create policy "staff_plays_delete_saver_or_owner" on public.staff_plays
  for delete to authenticated
  using (
    saved_by = (select auth.uid())
    or public._is_staff_owner(staff_id, (select auth.uid()))
  );

-- 5. RPCs
create or replace function public.create_staff(p_name text, p_coach_name text default 'Coach')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_name  text := trim(coalesce(p_name, ''));
  v_coach text := coalesce(nullif(trim(coalesce(p_coach_name, '')), ''), 'Coach');
  v_staff public.staffs%rowtype;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  if char_length(v_name) < 1 or char_length(v_name) > 80 then
    raise exception 'Staff name must be 1 to 80 characters';
  end if;

  insert into public.staffs (name, owner_id)
  values (v_name, v_uid)
  returning * into v_staff;

  insert into public.staff_members (staff_id, user_id, role, coach_name)
  values (v_staff.id, v_uid, 'owner', left(v_coach, 60));

  return to_jsonb(v_staff);
end $$;
revoke all on function public.create_staff(text, text) from public, anon;
grant execute on function public.create_staff(text, text) to authenticated;

create or replace function public.preview_staff_invite(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_tok   text := trim(coalesce(p_token, ''));
  v_staff public.staffs%rowtype;
  v_owner text;
  v_count integer;
  v_in    boolean;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  select * into v_staff from public.staffs where invite_token = v_tok;
  if not found then
    return jsonb_build_object('found', false);
  end if;
  select coalesce(
    (select coach_name from public.staff_members where staff_id = v_staff.id and user_id = v_staff.owner_id limit 1),
    'Coach'
  ) into v_owner;
  select count(*) into v_count from public.staff_members where staff_id = v_staff.id;
  select exists(select 1 from public.staff_members where staff_id = v_staff.id and user_id = v_uid) into v_in;

  return jsonb_build_object(
    'found', true,
    'id', v_staff.id,
    'name', v_staff.name,
    'owner_name', v_owner,
    'member_count', v_count,
    'already_member', v_in
  );
end $$;
revoke all on function public.preview_staff_invite(text) from public, anon;
grant execute on function public.preview_staff_invite(text) to authenticated;

create or replace function public.join_staff_by_token(p_token text, p_coach_name text default 'Coach')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_tok   text := trim(coalesce(p_token, ''));
  v_coach text := coalesce(nullif(trim(coalesce(p_coach_name, '')), ''), 'Coach');
  v_staff public.staffs%rowtype;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  select * into v_staff from public.staffs where invite_token = v_tok;
  if not found then
    raise exception 'Invite link is invalid or expired';
  end if;

  insert into public.staff_members (staff_id, user_id, role, coach_name)
  values (v_staff.id, v_uid, 'coach', left(v_coach, 60))
  on conflict (staff_id, user_id) do update
    set coach_name = excluded.coach_name;

  return to_jsonb(v_staff);
end $$;
revoke all on function public.join_staff_by_token(text, text) from public, anon;
grant execute on function public.join_staff_by_token(text, text) to authenticated;

create or replace function public.remove_staff_member(p_staff_id uuid, p_target_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_staff public.staffs%rowtype;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  select * into v_staff from public.staffs where id = p_staff_id;
  if not found then
    raise exception 'Staff not found';
  end if;
  if p_target_user_id = v_staff.owner_id then
    raise exception 'Head Coach cannot be removed from their own staff';
  end if;
  if v_uid <> v_staff.owner_id and v_uid <> p_target_user_id then
    raise exception 'Only the Head Coach can remove other coaches';
  end if;

  delete from public.staff_members
  where staff_id = p_staff_id and user_id = p_target_user_id;

  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.remove_staff_member(uuid, uuid) from public, anon;
grant execute on function public.remove_staff_member(uuid, uuid) to authenticated;

create or replace function public.regenerate_staff_invite(p_staff_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_tok text;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  update public.staffs
  set invite_token = encode(extensions.gen_random_bytes(16), 'hex')
  where id = p_staff_id and owner_id = v_uid
  returning invite_token into v_tok;

  if v_tok is null then
    raise exception 'Only the Head Coach can reset the invite link';
  end if;
  return v_tok;
end $$;
revoke all on function public.regenerate_staff_invite(uuid) from public, anon;
grant execute on function public.regenerate_staff_invite(uuid) to authenticated;

create or replace function public.save_staff_play(
  p_staff_id        uuid,
  p_source_url      text,
  p_title           text default null,
  p_category_id     text default null,
  p_category_name   text default 'Offense',
  p_source_platform text default null,
  p_embed_url       text default null,
  p_thumbnail_url   text default null,
  p_saved_by_name   text default 'Coach'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_url   text := trim(coalesce(p_source_url, ''));
  v_coach text := coalesce(nullif(trim(coalesce(p_saved_by_name, '')), ''), 'Coach');
  v_cat   text := coalesce(nullif(trim(coalesce(p_category_name, '')), ''), 'Offense');
  v_usage jsonb;
  v_play  public.staff_plays%rowtype;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  if v_url = '' then
    raise exception 'Missing source URL';
  end if;
  if not exists (
    select 1 from public.staff_members where staff_id = p_staff_id and user_id = v_uid
  ) then
    raise exception 'Not a member of this staff';
  end if;

  -- Enforce the same 5-save/share free limit as personal saves.
  v_usage := public.consume_free_save(v_uid, v_url);
  if coalesce((v_usage->>'allowed')::boolean, false) = false then
    return jsonb_build_object(
      'ok', false,
      'code', 'free_limit_reached',
      'usage', v_usage
    );
  end if;

  -- Keep member display name fresh.
  update public.staff_members
  set coach_name = left(v_coach, 60)
  where staff_id = p_staff_id and user_id = v_uid;

  insert into public.staff_plays (
    staff_id, saved_by, saved_by_name, source_url, title,
    category_id, category_name, source_platform, embed_url, thumbnail_url
  ) values (
    p_staff_id, v_uid, left(v_coach, 60), v_url, nullif(trim(coalesce(p_title, '')), ''),
    nullif(trim(coalesce(p_category_id, '')), ''), v_cat,
    nullif(trim(coalesce(p_source_platform, '')), ''),
    nullif(trim(coalesce(p_embed_url, '')), ''),
    nullif(trim(coalesce(p_thumbnail_url, '')), '')
  )
  on conflict (staff_id, source_url) do update
    set title           = coalesce(excluded.title, public.staff_plays.title),
        category_id     = coalesce(excluded.category_id, public.staff_plays.category_id),
        category_name   = excluded.category_name,
        saved_by        = excluded.saved_by,
        saved_by_name   = excluded.saved_by_name,
        created_at      = now()
  returning * into v_play;

  return jsonb_build_object(
    'ok', true,
    'play', to_jsonb(v_play),
    'usage', v_usage
  );
end $$;
revoke all on function public.save_staff_play(uuid, text, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.save_staff_play(uuid, text, text, text, text, text, text, text, text) to authenticated;
