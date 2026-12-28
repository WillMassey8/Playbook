-- PLA-66 DRAFT — day-1 / day-3 / day-7 "new plays for you" return reminders.
-- NOT APPLIED. Do not run against production until Will approves.
-- Adds: activity tracking ("returned"), a send log (max 1 push/day, never repeat a day),
-- a kill switch (off by default), the candidate picker, and an hourly cron that is created PAUSED.

-- 1) Last time the coach opened the app (written by the web app on open / foreground).
alter table public.notification_prefs add column if not exists last_active_at timestamptz;
alter table public.notification_prefs add column if not exists last_any_push_at timestamptz;

create or replace function public.touch_last_active()
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return; end if;
  insert into public.notification_prefs(user_id, last_active_at) values (auth.uid(), now())
  on conflict (user_id) do update set last_active_at = now();
end $$;
revoke all on function public.touch_last_active() from public, anon;
grant execute on function public.touch_last_active() to authenticated;

-- 2) Every reminder we send (also the record for A/B evaluation).
create table if not exists public.push_reminder_log (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  day smallint not null check (day in (1, 3, 7)),
  variant text not null check (variant in ('R1', 'R2', 'R3')),
  title text not null,
  body text not null,
  sent_at timestamptz not null default now(),
  delivered integer not null default 0,
  failed integer not null default 0,
  unique (user_id, day)
);
-- v3: which copy the coach received (true = on a staff with at least one other coach).
alter table public.push_reminder_log add column if not exists has_staff boolean;
create index if not exists push_reminder_log_user_idx on public.push_reminder_log(user_id, sent_at desc);
alter table public.push_reminder_log enable row level security; -- service role only

-- 3) Kill switch: reminders stay OFF until Will turns them on.
create table if not exists public.push_reminder_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into public.push_reminder_settings(id, enabled) values (true, false) on conflict (id) do nothing;
alter table public.push_reminder_settings enable row level security;

-- 4) Who is due. Rules:
--   * has a device token
--   * notification_prefs.feed is not false ("New plays in feed" toggle) — reminders are about new plays
--   * signed up 1, 3 or 7 days ago (windows: day 1 = 20–48 h, day 3 = 68–96 h, day 7 = 164–192 h)
--   * has NOT returned since the first day (no app open and no save more than 24 h after signup)
--   * never got this day's reminder before
--   * got no push of any kind in the last 24 h (max 1 push a day)
--   * nothing after day 7 (no window matches)
create or replace function public.push_reminder_candidates()
returns table(user_id uuid, day smallint, coach_name text)
language sql security definer set search_path = public, auth as $$
  with tok as (select distinct d.user_id from public.device_tokens d),
  base as (
    select u.id as user_id, u.created_at,
           coalesce(u.raw_user_meta_data->>'coach_name', '') as coach_name,
           p.feed, p.last_active_at, p.last_feed_push_at, p.last_any_push_at,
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
    and coalesce(a.feed, true)
    and not (coalesce(a.last_active_at, a.created_at) > a.created_at + interval '24 hours')
    and not (coalesce(a.last_play_at, a.created_at) > a.created_at + interval '24 hours')
    and not exists (select 1 from public.push_reminder_log l where l.user_id = a.user_id and l.day = a.day)
    and (a.last_feed_push_at is null or a.last_feed_push_at < now() - interval '24 hours')
    and (a.last_any_push_at is null or a.last_any_push_at < now() - interval '24 hours')
    and not exists (select 1 from public.push_reminder_log l where l.user_id = a.user_id and l.sent_at > now() - interval '24 hours');
$$;
revoke all on function public.push_reminder_candidates() from public, anon, authenticated;
grant execute on function public.push_reminder_candidates() to service_role;

-- 5) Hourly cron → send-push { type: "return_reminders" }. Created, then PAUSED.
-- Uses the same cron secret pattern as x-feed-pull; send-push must check it before sending.
select cron.schedule(
  'push-return-reminders',
  '5 * * * *',
  $job$
  select net.http_post(
    url := 'https://riwjijzjqfdsfocnzria.supabase.co/functions/v1/send-push',
    body := '{"type":"return_reminders"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.x_feed_cron_secret()),
    timeout_milliseconds := 120000
  )
  where exists (select 1 from public.push_reminder_settings s where s.enabled);
  $job$
);
update cron.job set active = false where jobname = 'push-return-reminders';
