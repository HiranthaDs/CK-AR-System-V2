-- Run once on the production Supabase project only. Re-running updates the named job.
begin;
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

select cron.schedule(
  'ck-render-health',
  '*/10 * * * *',
  $job$
    select net.http_get(
      url := 'https://ck-ar-system-v2-api.onrender.com/api/v1/health/live',
      timeout_milliseconds := 90000
    );
  $job$
);
commit;

-- Submit one immediate check. Look up this ID after the request completes.
select net.http_get(
  url := 'https://ck-ar-system-v2-api.onrender.com/api/v1/health/live',
  timeout_milliseconds := 90000
) as request_id;
