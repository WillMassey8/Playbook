-- PLA-35: Sign in with Apple token revocation on account deletion (Guideline 5.1.1(v)).
-- apple_auth_tokens: the Apple refresh token captured at sign-in (service role only; no client access).
-- apple_auth_events: exchange / revoke outcomes (status codes only, never tokens).
-- siwa_config(): service-role-only read of the Sign in with Apple key from Vault.

create table if not exists public.apple_auth_tokens (
  user_id uuid primary key references auth.users(id) on delete cascade,
  refresh_token text not null,
  updated_at timestamptz not null default now()
);
alter table public.apple_auth_tokens enable row level security;
revoke all on public.apple_auth_tokens from anon, authenticated;

create table if not exists public.apple_auth_events (
  id bigserial primary key,
  user_id uuid not null,
  kind text not null,
  status int,
  detail text,
  at timestamptz not null default now()
);
alter table public.apple_auth_events enable row level security;
revoke all on public.apple_auth_events from anon, authenticated;

create or replace function public.siwa_config()
returns table (key_id text, team_id text, client_id text, private_key text)
language sql
security definer
set search_path = ''
as $$
  select
    coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'siwa_key_id'),
             (select decrypted_secret from vault.decrypted_secrets where name = 'apns_key_id')),
    coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'siwa_team_id'),
             (select decrypted_secret from vault.decrypted_secrets where name = 'apns_team_id')),
    coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'siwa_client_id'),
             (select decrypted_secret from vault.decrypted_secrets where name = 'apns_bundle_id'),
             'com.wymas.Playbook'),
    coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'siwa_private_key'),
             (select decrypted_secret from vault.decrypted_secrets where name = 'apns_private_key'));
$$;
revoke all on function public.siwa_config() from public, anon, authenticated;
grant execute on function public.siwa_config() to service_role;
