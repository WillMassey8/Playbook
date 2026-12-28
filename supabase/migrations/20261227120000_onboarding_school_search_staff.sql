-- Onboarding School Search + Auto-Created Staff + Join Requests
-- Additive migration: adds public.us_schools directory, school identity columns on public.staffs,
-- public.staff_join_requests for duplicate-school protection, and RPCs for fast type-ahead search,
-- staff creation / join request, and owner approval.

-- 1. Enable pg_trgm for fast <50ms fuzzy/prefix school autocomplete
create extension if not exists pg_trgm with schema extensions;

-- 2. Official US schools directory (NCES CCD 2023-24, NCES PSS 2023-24, NCES IPEDS HD2024)
create table if not exists public.us_schools (
  id              text primary key,
  source          text not null check (source in ('nces_ccd', 'nces_pss', 'nces_ipeds')),
  name            text not null,
  short_name      text,
  aliases         text,
  level           text not null check (level in ('middle', 'high', 'college')),
  levels          text[] not null,
  city            text not null default '',
  state           text not null check (char_length(state) = 2),
  mascot          text,
  logo_url        text,
  primary_color   text,
  secondary_color text,
  search_text     text not null
);

create index if not exists idx_us_schools_search_trgm
  on public.us_schools using gin (search_text extensions.gin_trgm_ops);
create index if not exists idx_us_schools_name_lower
  on public.us_schools (lower(name) text_pattern_ops);
create index if not exists idx_us_schools_short_name_lower
  on public.us_schools (lower(short_name) text_pattern_ops) where short_name is not null;
create index if not exists idx_us_schools_levels
  on public.us_schools using gin (levels);

revoke all on table public.us_schools from public, anon, authenticated;
grant select on table public.us_schools to anon, authenticated;
alter table public.us_schools enable row level security;

drop policy if exists "us_schools_select_all" on public.us_schools;
create policy "us_schools_select_all" on public.us_schools
  for select to anon, authenticated
  using (true);

-- 3. School identity columns on public.staffs (additive)
alter table public.staffs
  add column if not exists school_id     text references public.us_schools(id) on delete set null,
  add column if not exists school_name   text,
  add column if not exists school_city   text,
  add column if not exists school_state  text,
  add column if not exists school_level  text,
  add column if not exists school_mascot text;

create unique index if not exists idx_staffs_school_id_unique
  on public.staffs (school_id) where school_id is not null;

-- 4. Join requests for schools that already have a staff
create table if not exists public.staff_join_requests (
  id          uuid primary key default gen_random_uuid(),
  staff_id    uuid not null references public.staffs(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  coach_name  text not null default 'Coach' check (char_length(trim(coach_name)) between 1 and 60),
  status      text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  created_at  timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id) on delete set null,
  unique (staff_id, user_id)
);

create index if not exists idx_staff_join_requests_staff_status
  on public.staff_join_requests (staff_id, status, created_at desc);
create index if not exists idx_staff_join_requests_user
  on public.staff_join_requests (user_id, status);

revoke all on table public.staff_join_requests from public, anon, authenticated;
grant select, insert, update, delete on table public.staff_join_requests to authenticated;
alter table public.staff_join_requests enable row level security;

drop policy if exists "sjr_select_self_or_owner" on public.staff_join_requests;
create policy "sjr_select_self_or_owner" on public.staff_join_requests
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or public._is_staff_owner(staff_id, (select auth.uid()))
  );

drop policy if exists "sjr_insert_self" on public.staff_join_requests;
create policy "sjr_insert_self" on public.staff_join_requests
  for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "sjr_update_owner" on public.staff_join_requests;
create policy "sjr_update_owner" on public.staff_join_requests
  for update to authenticated
  using (public._is_staff_owner(staff_id, (select auth.uid())))
  with check (public._is_staff_owner(staff_id, (select auth.uid())));

drop policy if exists "sjr_delete_self_or_owner" on public.staff_join_requests;
create policy "sjr_delete_self_or_owner" on public.staff_join_requests
  for delete to authenticated
  using (
    user_id = (select auth.uid())
    or public._is_staff_owner(staff_id, (select auth.uid()))
  );

-- 5. Fast type-ahead search RPC (callable by anon during onboarding and authenticated users)
create or replace function public.search_us_schools(
  p_query text,
  p_level text default null,
  p_limit int default 12
)
returns table (
  id                  text,
  name                text,
  short_name          text,
  level               text,
  city                text,
  state               text,
  mascot              text,
  logo_url            text,
  primary_color       text,
  secondary_color     text,
  has_staff           boolean,
  existing_staff_name text
)
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_q text := lower(trim(regexp_replace(coalesce(p_query, ''), '[^a-zA-Z0-9 ]+', ' ', 'g')));
  v_lim int := greatest(1, least(coalesce(p_limit, 12), 25));
  v_lvl text := case when p_level in ('middle', 'high', 'college') then p_level else null end;
begin
  if char_length(v_q) < 2 then
    return;
  end if;

  return query
  with candidates as (
    select
      u.id,
      u.name,
      u.short_name,
      u.level,
      u.city,
      u.state,
      u.mascot,
      u.logo_url,
      u.primary_color,
      u.secondary_color,
      (st.id is not null) as has_staff,
      st.name as existing_staff_name,
      (
        case
          when lower(coalesce(u.short_name, u.name)) like v_q || '%' then 100
          when lower(u.name) like v_q || '%' then 95
          when lower(coalesce(u.short_name, u.name)) like '% ' || v_q || '%' then 85
          when lower(u.name) like '% ' || v_q || '%' then 80
          when lower(coalesce(u.aliases, '')) like '%' || v_q || '%' then 65
          else 0
        end
        + (case when st.id is not null then 8 else 0 end)
        + (case when u.logo_url is not null then 4 else 0 end)
        + (extensions.similarity(u.search_text, v_q) * 40.0)
      ) as score
    from public.us_schools u
    left join public.staffs st on st.school_id = u.id
    where (v_lvl is null or v_lvl = any(u.levels))
      and (
        u.search_text like '%' || v_q || '%'
        or (char_length(v_q) >= 3 and u.search_text % v_q)
      )
    order by score desc, char_length(coalesce(u.short_name, u.name)) asc, u.name asc
    limit v_lim
  )
  select
    c.id, c.name, c.short_name, c.level, c.city, c.state,
    c.mascot, c.logo_url, c.primary_color, c.secondary_color,
    c.has_staff, c.existing_staff_name
  from candidates c;
end;
$$;

revoke all on function public.search_us_schools(text, text, int) from public;
grant execute on function public.search_us_schools(text, text, int) to anon, authenticated;

-- 6. Create staff for school OR submit join request if school already has a staff
create or replace function public.create_or_request_school_staff(
  p_school_id       text,
  p_coach_name      text default null,
  p_mascot          text default null,
  p_logo_url        text default null,
  p_primary_color   text default null,
  p_secondary_color text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_uid        uuid := auth.uid();
  v_school     public.us_schools%rowtype;
  v_existing   public.staffs%rowtype;
  v_created    public.staffs%rowtype;
  v_req        public.staff_join_requests%rowtype;
  v_coach      text := left(coalesce(nullif(trim(p_coach_name), ''), 'Coach'), 60);
  v_mascot     text;
  v_logo       text;
  v_c1         text;
  v_c2         text;
  v_base_name  text;
  v_staff_name text;
  v_subtitle   text;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select * into v_school from public.us_schools where id = p_school_id;
  if not found then
    raise exception 'School not found';
  end if;

  v_mascot := nullif(trim(coalesce(p_mascot, v_school.mascot, '')), '');
  v_logo   := nullif(trim(coalesce(p_logo_url, v_school.logo_url, '')), '');
  v_c1     := nullif(trim(coalesce(p_primary_color, v_school.primary_color, '')), '');
  v_c2     := nullif(trim(coalesce(p_secondary_color, v_school.secondary_color, '')), '');

  -- Cache newly discovered branding back onto us_schools if missing
  if (v_school.mascot is null and v_mascot is not null)
     or (v_school.logo_url is null and v_logo is not null)
     or (v_school.primary_color is null and v_c1 is not null) then
    update public.us_schools
    set
      mascot          = coalesce(mascot, v_mascot),
      logo_url        = coalesce(logo_url, v_logo),
      primary_color   = coalesce(primary_color, v_c1),
      secondary_color = coalesce(secondary_color, v_c2)
    where id = v_school.id;
  end if;

  -- Check if a staff already exists for this school
  select * into v_existing from public.staffs where school_id = v_school.id limit 1;
  if found then
    if exists (select 1 from public.staff_members where staff_id = v_existing.id and user_id = v_uid) then
      return jsonb_build_object('outcome', 'already_member', 'staff', to_jsonb(v_existing));
    end if;

    insert into public.staff_join_requests (staff_id, user_id, coach_name, status, resolved_at, resolved_by)
    values (v_existing.id, v_uid, v_coach, 'pending', null, null)
    on conflict (staff_id, user_id) do update
      set coach_name = excluded.coach_name,
          status = case when public.staff_join_requests.status = 'approved' then 'approved' else 'pending' end,
          created_at = now(),
          resolved_at = null,
          resolved_by = null
    returning * into v_req;

    return jsonb_build_object(
      'outcome', 'requested',
      'staff_id', v_existing.id,
      'staff_name', v_existing.name,
      'request_id', v_req.id,
      'status', v_req.status
    );
  end if;

  -- Format staff name: "{School} {Mascot} Staff" (never "Coach X's")
  v_base_name := coalesce(nullif(trim(v_school.short_name), ''), trim(v_school.name));
  v_base_name := regexp_replace(v_base_name, '\s+(High School|Middle School|Junior High School|Senior High School|Senior High|Junior High|High|Middle|School)$', '', 'i');
  if v_mascot is not null and position(lower(v_mascot) in lower(v_base_name)) = 0 then
    v_staff_name := left(trim(v_base_name || ' ' || v_mascot) || ' Staff', 80);
    v_subtitle   := left(trim(v_base_name || ' ' || v_mascot) || case when v_school.city <> '' then ' · ' || v_school.city || ', ' || v_school.state else '' end, 120);
  else
    v_staff_name := left(trim(v_base_name) || ' Staff', 80);
    v_subtitle   := left(trim(v_school.name) || case when v_school.city <> '' then ' · ' || v_school.city || ', ' || v_school.state else '' end, 120);
  end if;

  begin
    insert into public.staffs (
      name, owner_id, logo_url, primary_color, secondary_color, subtitle,
      school_id, school_name, school_city, school_state, school_level, school_mascot
    )
    values (
      v_staff_name, v_uid, v_logo, v_c1, v_c2, v_subtitle,
      v_school.id, v_school.name, v_school.city, v_school.state, v_school.level, v_mascot
    )
    returning * into v_created;

    insert into public.staff_members (staff_id, user_id, role, coach_name)
    values (v_created.id, v_uid, 'owner', v_coach)
    on conflict (staff_id, user_id) do nothing;

    return jsonb_build_object('outcome', 'created', 'staff', to_jsonb(v_created));
  exception when unique_violation then
    -- Another coach created this school's staff at the exact same moment; submit join request instead
    select * into v_existing from public.staffs where school_id = v_school.id limit 1;
    insert into public.staff_join_requests (staff_id, user_id, coach_name, status)
    values (v_existing.id, v_uid, v_coach, 'pending')
    on conflict (staff_id, user_id) do update
      set coach_name = excluded.coach_name, status = 'pending', created_at = now()
    returning * into v_req;
    return jsonb_build_object(
      'outcome', 'requested',
      'staff_id', v_existing.id,
      'staff_name', v_existing.name,
      'request_id', v_req.id,
      'status', v_req.status
    );
  end;
end;
$$;

revoke all on function public.create_or_request_school_staff(text, text, text, text, text, text) from public, anon;
grant execute on function public.create_or_request_school_staff(text, text, text, text, text, text) to authenticated;

-- 7. Staff owner approves or declines a join request with one tap
create or replace function public.respond_staff_join_request(
  p_request_id uuid,
  p_approve    boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_req public.staff_join_requests%rowtype;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select * into v_req from public.staff_join_requests where id = p_request_id;
  if not found then
    raise exception 'Join request not found';
  end if;

  if not public._is_staff_owner(v_req.staff_id, v_uid) then
    raise exception 'Only the staff owner can respond to join requests';
  end if;

  if p_approve then
    update public.staff_join_requests
    set status = 'approved', resolved_at = now(), resolved_by = v_uid
    where id = p_request_id;

    insert into public.staff_members (staff_id, user_id, role, coach_name)
    values (v_req.staff_id, v_req.user_id, 'coach', v_req.coach_name)
    on conflict (staff_id, user_id) do nothing;

    return jsonb_build_object('ok', true, 'status', 'approved', 'staff_id', v_req.staff_id, 'user_id', v_req.user_id);
  else
    update public.staff_join_requests
    set status = 'declined', resolved_at = now(), resolved_by = v_uid
    where id = p_request_id;

    return jsonb_build_object('ok', true, 'status', 'declined', 'staff_id', v_req.staff_id, 'user_id', v_req.user_id);
  end if;
end;
$$;

revoke all on function public.respond_staff_join_request(uuid, boolean) from public, anon;
grant execute on function public.respond_staff_join_request(uuid, boolean) to authenticated;
