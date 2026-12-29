
-- Service-account JSON for the Play Developer API, kept in Supabase Vault
-- (never in git). Used when the GOOGLE_PLAY_SERVICE_ACCOUNT_JSON function
-- secret is not set. Service role only.
create or replace function public.get_play_service_account()
returns text language sql security definer set search_path = '' as $$
  select decrypted_secret::text from vault.decrypted_secrets where name = 'google_play_service_account_json' limit 1;
$$;
revoke all on function public.get_play_service_account() from public, anon, authenticated;
grant execute on function public.get_play_service_account() to service_role;

create or replace function public.get_play_rtdn_token()
returns text language sql security definer set search_path = '' as $$
  select decrypted_secret::text from vault.decrypted_secrets where name = 'play_rtdn_token' limit 1;
$$;
revoke all on function public.get_play_rtdn_token() from public, anon, authenticated;
grant execute on function public.get_play_rtdn_token() to service_role;
