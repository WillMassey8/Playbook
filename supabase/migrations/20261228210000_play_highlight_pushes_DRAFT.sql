-- PLA-67 DRAFT: play highlight push notifications. NOT APPLIED.
-- Do not run against production until Will approves. Nothing here is live.
-- Requires the PLA-66 drafts 20261228150000 (push_reminder_settings, last_active_at, last_any_push_at)
-- and 20261228180000 (push_event_log, notification_prefs.staff).
--
-- Adds:
--   * push_highlight_lines   cached hype lines per feed clip (written by supabase/scripts/generate-highlight-lines.ts)
--   * push_highlight_log     one row per coach per highlight send (never the same clip twice; A/B evaluation)
--   * notification_prefs.highlights  the coach's own "Play highlights" toggle (Profile -> Notifications)
--   * notification_prefs.tz          the coach's IANA time zone, for local send slots and quiet hours
--   * push_reminder_settings.highlight_pushes_enabled  kill switch, OFF by default
--   * a cron every 15 minutes -> send-push { type: "play_highlights" }, created PAUSED

create table if not exists public.push_highlight_lines (
  clip_id uuid primary key references public.x_feed_clips(id) on delete cascade,
  source_url text not null,
  category_name text,
  post_text text,
  team text,                 -- only a team that appears in post_text
  play_name text,
  quality real not null default 0,
  model text not null default 'rules',
  w1_title text not null, w1_body text not null,   -- question hook
  w2_title text not null, w2_body text not null,   -- statement hook
  w3_title text not null, w3_body text not null,   -- coach angle, may contain {last_name}
  approved boolean not null default true,
  generated_at timestamptz not null default now()
);
alter table public.push_highlight_lines enable row level security; -- service role only

create table if not exists public.push_highlight_log (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  clip_id uuid not null,
  source_url text not null,
  freq_arm text not null check (freq_arm in ('F1', 'F2', 'F3')),
  copy_arm text not null check (copy_arm in ('W1', 'W2', 'W3')),
  local_day date not null,
  slot_min smallint not null,
  title text not null,
  body text not null,
  sent_at timestamptz not null default now(),
  delivered integer not null default 0,
  failed integer not null default 0,
  unique (user_id, clip_id),                          -- never the same clip twice to a coach
  unique (user_id, local_day, slot_min)               -- each slot fires at most once
);
create index if not exists push_highlight_log_user_idx on public.push_highlight_log(user_id, sent_at desc);
alter table public.push_highlight_log enable row level security; -- service role only

alter table public.notification_prefs add column if not exists highlights boolean not null default true;
alter table public.notification_prefs add column if not exists tz text;
-- Recorded only when the coach continues from the consent disclosure or turns Play highlights on.
-- Coaches who allowed notifications before this feature shipped get no highlights until they opt in.
alter table public.notification_prefs add column if not exists highlights_consent_at timestamptz;

create or replace function public.set_my_timezone(p_tz text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or p_tz is null or length(p_tz) > 64 then return; end if;
  if not exists (select 1 from pg_timezone_names where name = p_tz) then return; end if;
  insert into public.notification_prefs(user_id, tz) values (auth.uid(), p_tz)
  on conflict (user_id) do update set tz = excluded.tz;
end $$;
revoke all on function public.set_my_timezone(text) from public, anon;
grant execute on function public.set_my_timezone(text) to authenticated;

alter table public.push_reminder_settings add column if not exists highlight_pushes_enabled boolean not null default false;

-- Coaches who could get a highlight: have a device token, highlights toggle on.
create or replace function public.push_highlight_coaches()
returns table(user_id uuid, tz text, highlights boolean, last_active_at timestamptz, coach_name text)
language sql security definer set search_path = public, auth as $$
  select distinct on (d.user_id) d.user_id, p.tz, (coalesce(p.highlights, false) and p.highlights_consent_at is not null), p.last_active_at,
         coalesce(u.raw_user_meta_data->>'coach_name', '')
  from public.device_tokens d
  join auth.users u on u.id = d.user_id
  left join public.notification_prefs p on p.user_id = d.user_id
  order by d.user_id, d.updated_at desc;
$$;
revoke all on function public.push_highlight_coaches() from public, anon, authenticated;
grant execute on function public.push_highlight_coaches() to service_role;

select cron.schedule(
  'push-play-highlights',
  '2,17,32,47 * * * *',
  $job$
  select net.http_post(
    url := 'https://riwjijzjqfdsfocnzria.supabase.co/functions/v1/send-push',
    body := '{"type":"play_highlights"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.x_feed_cron_secret()),
    timeout_milliseconds := 120000
  )
  where exists (select 1 from public.push_reminder_settings s where s.highlight_pushes_enabled);
  $job$
);
update cron.job set active = false where jobname = 'push-play-highlights';
