-- PLA-38: day-1 "Enjoying PlaySave?" review prompt outcomes + coach feedback.
-- outcome: yes (asked for Apple's review prompt) | no (sent feedback) | dismissed (closed without answering)
create table if not exists public.app_review_feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  outcome text not null check (outcome in ('yes', 'no', 'dismissed')),
  reasons text[] not null default '{}',
  comment text check (comment is null or char_length(comment) <= 1000),
  trigger_action text check (trigger_action is null or char_length(trigger_action) <= 40),
  created_at timestamptz not null default now()
);
create index if not exists app_review_feedback_user_created_idx on public.app_review_feedback (user_id, created_at desc);
create index if not exists app_review_feedback_created_idx on public.app_review_feedback (created_at desc);
alter table public.app_review_feedback enable row level security;
drop policy if exists "app_review_feedback own insert" on public.app_review_feedback;
create policy "app_review_feedback own insert" on public.app_review_feedback
  for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists "app_review_feedback own select" on public.app_review_feedback;
create policy "app_review_feedback own select" on public.app_review_feedback
  for select to authenticated using (auth.uid() = user_id);
revoke all on public.app_review_feedback from anon, authenticated;
grant select, insert on public.app_review_feedback to authenticated;
