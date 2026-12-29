-- PLA-66 v2 DRAFT: playbook + staff push notifications. NOT APPLIED.
-- Do not run against production until Will approves. Nothing here is live.
--
-- What the schema supports today (checked Dec 28):
--   * staff_plays            a coach adds a play to the staff Playbook (save_staff_play), or a
--                            personal save is copied in by plays_sync_staff once it is filed.
--                            => "Coach {last name} added a play to the {staff} Playbook"
--   * staff_join_requests    a coach asks to join a school staff that already exists (pending),
--                            and the staff owner approves it (approved).
--                            => owner: "Coach X wants to join ..."; requester: "You're on the ... staff"
--   * play_likes             saving a play from the feed also likes it (source_url). If the liker is
--                            on the same staff as a coach who has that clip saved, that coach hears
--                            "Coach X saved your play".
--   * There is NO coach-to-coach "send a play" feature or table. A play reaches another coach only
--     through the staff Playbook (or the phone's share sheet, which PlaySave can't see). So
--     "a coach sends you a play" is covered by the staff_plays notification.
--
-- Adds: idempotency markers, a staff toggle on notification_prefs, a send log used for the
-- A/B evaluation and the throttle, and three triggers that call send-push. The existing
-- plays insert trigger (plays_notify_saved) is unchanged.

-- 1) Markers so each event is announced at most once.
alter table public.staff_plays         add column if not exists push_sent_at timestamptz;
-- When the row landed in the staff Playbook. staff_plays.created_at keeps the personal save's
-- original time when a play is copied in later (after it is filed), so it can't be used here.
alter table public.staff_plays         add column if not exists staff_added_at timestamptz not null default now();
alter table public.staff_join_requests add column if not exists push_sent_at timestamptz;
alter table public.staff_join_requests add column if not exists push_resolved_sent_at timestamptz;
alter table public.play_likes          add column if not exists push_sent_at timestamptz;

-- 2) Staff / playbook alerts toggle (default on). Falls back to the old "feed" toggle if absent.
alter table public.notification_prefs add column if not exists staff boolean not null default true;

-- 3) Send log: one row per recipient per event. Used for the 1-per-hour staff-play throttle,
--    the max-1-push-a-day rule for reminders, and A/B evaluation (opens come from the app events).
create table if not exists public.push_event_log (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('staff_play', 'join_request', 'join_approved', 'staff_saved_yours')),
  variant text not null check (variant in ('N1', 'N2')),
  ref_id text,
  actor_id uuid,
  title text not null,
  body text not null,
  sent_at timestamptz not null default now(),
  delivered integer not null default 0,
  failed integer not null default 0
);
create index if not exists push_event_log_user_idx on public.push_event_log(user_id, sent_at desc);
alter table public.push_event_log enable row level security; -- service role only

-- 4) Kill switch for the new staff pushes (off by default), next to the reminders switch.
--    Requires 20261228150000_push_return_reminders_DRAFT.sql (creates push_reminder_settings).
alter table public.push_reminder_settings add column if not exists staff_pushes_enabled boolean not null default false;

create or replace function public._staff_pushes_on()
returns boolean language sql security definer set search_path = public as $$
  select coalesce((select s.staff_pushes_enabled from public.push_reminder_settings s where s.id), false);
$$;
revoke all on function public._staff_pushes_on() from public, anon, authenticated;

create or replace function public._notify_send_push(p_body jsonb)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if not public._staff_pushes_on() then return; end if;
  perform net.http_post(
    url := 'https://riwjijzjqfdsfocnzria.supabase.co/functions/v1/send-push',
    body := p_body,
    headers := '{"Content-Type":"application/json"}'::jsonb
  );
exception when others then
  null; -- never block a save because of notifications
end $$;
revoke all on function public._notify_send_push(jsonb) from public, anon, authenticated;

-- 5) A play lands in a staff Playbook.
create or replace function public.notify_staff_play()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Joining a staff copies the coach's older plays in (staff_members_backfill). Those keep their
  -- original created_at; skip copies of plays saved more than 10 minutes ago.
  if new.created_at < now() - interval '10 minutes' then return new; end if;
  -- Nobody else on the staff? Nothing to announce.
  if not exists (select 1 from public.staff_members m where m.staff_id = new.staff_id and m.user_id <> new.saved_by) then
    return new;
  end if;
  perform public._notify_send_push(jsonb_build_object('type', 'staff_play', 'staff_play_id', new.id));
  return new;
exception when others then
  return new;
end $$;

drop trigger if exists staff_plays_notify on public.staff_plays;
create trigger staff_plays_notify after insert on public.staff_plays
  for each row execute function public.notify_staff_play();

-- 6) Join requests: new pending request -> staff owner; approved -> the coach who asked.
create or replace function public.notify_staff_join_request()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and new.status = 'pending' then
    perform public._notify_send_push(jsonb_build_object('type', 'join_request', 'request_id', new.id));
  elsif tg_op = 'UPDATE' and new.status = 'approved' and old.status is distinct from 'approved' then
    perform public._notify_send_push(jsonb_build_object('type', 'join_approved', 'request_id', new.id));
  end if;
  return new;
exception when others then
  return new;
end $$;

drop trigger if exists staff_join_requests_notify on public.staff_join_requests;
create trigger staff_join_requests_notify after insert or update of status on public.staff_join_requests
  for each row execute function public.notify_staff_join_request();

-- 7) A coach saves (likes) a clip that a staffmate has in their Playbook.
create or replace function public.notify_play_liked()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public._notify_send_push(jsonb_build_object('type', 'staff_saved_yours', 'user_id', new.user_id, 'source_url', new.source_url));
  return new;
exception when others then
  return new;
end $$;

drop trigger if exists play_likes_notify_staff on public.play_likes;
create trigger play_likes_notify_staff after insert on public.play_likes
  for each row execute function public.notify_play_liked();

-- 8) Reminders: also count staff pushes toward "no push in the last 24 h", and skip coaches
--    who turned staff alerts off. Same windows and rules as the earlier draft otherwise.
create or replace function public.push_reminder_candidates()
returns table(user_id uuid, day smallint, coach_name text)
language sql security definer set search_path = public, auth as $$
  with tok as (select distinct d.user_id from public.device_tokens d),
  base as (
    select u.id as user_id, u.created_at,
           coalesce(u.raw_user_meta_data->>'coach_name', '') as coach_name,
           p.feed, p.staff, p.last_active_at, p.last_feed_push_at, p.last_any_push_at,
           (select max(pl.created_at) from public.plays pl where pl.user_id = u.id) as last_play_at
    from tok t join auth.users u on u.id = t.user_id
    left join public.notification_prefs p on p.user_id = u.id
  ),
  aged as (
    select b.*,
      case
        when now() - b.created_at >= interval '20 hours'  and now() - b.created_at < interval '48 hours'  then 1
        when now() - b.created_at >= interval '68 hours'  and now() - b.created_at < interval '96 hours'  then 3
        when now() - b.created_at >= interval '164 hours' and now() - b.created_at < interval '192 hours' then 7
      end::smallint as day
    from base b
  )
  select a.user_id, a.day, a.coach_name
  from aged a
  where a.day is not null
    and coalesce(a.staff, a.feed, true)
    and not (coalesce(a.last_active_at, a.created_at) > a.created_at + interval '24 hours')
    and not (coalesce(a.last_play_at, a.created_at) > a.created_at + interval '24 hours')
    and not exists (select 1 from public.push_reminder_log l where l.user_id = a.user_id and l.day = a.day)
    and (a.last_feed_push_at is null or a.last_feed_push_at < now() - interval '24 hours')
    and (a.last_any_push_at is null or a.last_any_push_at < now() - interval '24 hours')
    and not exists (select 1 from public.push_reminder_log l where l.user_id = a.user_id and l.sent_at > now() - interval '24 hours')
    and not exists (select 1 from public.push_event_log e where e.user_id = a.user_id and e.sent_at > now() - interval '24 hours');
$$;
revoke all on function public.push_reminder_candidates() from public, anon, authenticated;
grant execute on function public.push_reminder_candidates() to service_role;
