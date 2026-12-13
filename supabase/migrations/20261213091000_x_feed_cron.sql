-- PLA-36: run x-feed-pull every 3 hours. The function itself does nothing while
-- x_feed_settings.enabled is false, and only reads approved accounts.
create extension if not exists pg_cron;
select cron.unschedule('x-feed-pull') where exists (select 1 from cron.job where jobname = 'x-feed-pull');
select cron.schedule(
  'x-feed-pull',
  '17 */3 * * *',
  $job$
  select net.http_post(
    url := 'https://riwjijzjqfdsfocnzria.supabase.co/functions/v1/x-feed-pull',
    body := '{"dry_run": false}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.x_feed_cron_secret()),
    timeout_milliseconds := 120000
  );
  $job$
);
