-- 1 Dec 2026, morning health check across the Mad Monkey systems (Charlie: "make everyone's lives easier").
--
-- Several jobs only ever wrote their failures to a place nobody looks (a log line, a sync_config row, a column). The
-- `ops-health` Edge Function now asks every system "is anything stuck?" once a day and emails a person only when
-- something needs one, plus a short all-clear on Mondays so silence can be trusted:
--   * this database: ops_health_local() below (ALL IN sync, rate sync, scheduled jobs, Reden's alerts, Assistant
--     hand-offs, the Hostelworld digest);
--   * ALL IN: its own ops-health function, asked with the allin-sync signing key (no shared password);
--   * Revenue Hub: when the revenue sheet last synced.
-- Recipients, the send hour and the on switch live in sync_config, set outside this file so staff emails stay out of
-- the public repo. Off until ops_health_enabled = 'true'.

create table if not exists public.ops_health_runs (
  id bigint generated always as identity primary key,
  ran_at timestamptz not null default now(),
  problems int not null,
  emailed boolean not null default false,
  report jsonb not null
);
create index if not exists ops_health_runs_ran_at on public.ops_health_runs (ran_at desc);
alter table public.ops_health_runs enable row level security;
drop policy if exists "head office reads health runs" on public.ops_health_runs;
create policy "head office reads health runs" on public.ops_health_runs for select to authenticated
  using (has_role(auth.uid(), 'admin') or has_role(auth.uid(), 'head_office'));

create or replace function public.ops_health_local()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with cfg as (select key, value from sync_config),
  cron_failed as (
    select j.jobname, count(*) as n, max(left(r.return_message, 160)) as msg
    from cron.job_run_details r join cron.job j using (jobid)
    where r.status = 'failed' and r.start_time > now() - interval '2 days'
    group by 1
  ),
  rate_last as (select max(finished_at) as at from rate_sync_runs where status = 'success'),
  rate_latest as (select status, left(coalesce(error, ''), 160) as error from rate_sync_runs order by started_at desc limit 1)
  select jsonb_build_object(
    'system', 'Experience Dashboard',
    'checked_at', now(),
    'checks', jsonb_build_array(
      jsonb_build_object('id', 'allin_sync', 'level', 'alert',
        'label', 'ALL IN bookings stopped syncing into the dashboard (the app and loyalty feed go stale)',
        'count', case when (select value from cfg where key = 'allin_sync_last_error') is not null
                        or coalesce((select value from cfg where key = 'allin_synced_until')::timestamptz, 'epoch') < now() - interval '30 minutes'
                      then 1 else 0 end,
        'items', coalesce((select jsonb_build_array(left(value, 200)) from cfg where key = 'allin_sync_last_error'),
                          jsonb_build_array('last good sync ' || coalesce((select value from cfg where key = 'allin_synced_until'), 'never')))),
      jsonb_build_object('id', 'rate_sync', 'level', 'alert',
        'label', 'No good rate sheet sync for 2 days (prices in the dashboard and quotes may be stale)',
        'count', case when coalesce((select at from rate_last), 'epoch') < now() - interval '50 hours' then 1 else 0 end,
        'items', jsonb_build_array('last good sync ' || coalesce((select at::text from rate_last), 'never'))),
      jsonb_build_object('id', 'rate_sync_review', 'level', 'warn',
        'label', 'The latest rate sheet sync needs a look',
        'count', case when (select status from rate_latest) not in ('success') then 1 else 0 end,
        'items', coalesce((select jsonb_build_array(status || coalesce(': ' || nullif(error, ''), '')) from rate_latest), '[]'::jsonb)),
      jsonb_build_object('id', 'reden_alerts', 'level', 'alert',
        'label', 'Product changes waiting more than 2 hours for Reden''s alert email',
        'count', (select count(*) from notification_events where dispatched_at is null and changed_at < now() - interval '2 hours'),
        'items', '[]'::jsonb),
      jsonb_build_object('id', 'handoffs_unsent', 'level', 'warn',
        'label', 'Assistant hand-offs that reached nobody',
        'count', (select count(*) from kb_handoffs where status = 'open' and notify_error is not null),
        'items', '[]'::jsonb),
      jsonb_build_object('id', 'hostelworld_digest', 'level', 'warn',
        'label', 'The daily Hostelworld email has not gone out for 2 days',
        'count', case when (select value from cfg where key = 'hostelworld_alerts_enabled') = 'true'
                       and coalesce((select value from cfg where key = 'hostelworld_last_digest'), '1970-01-01')::date
                           < (now() at time zone 'Asia/Bangkok')::date - 1
                      then 1 else 0 end,
        'items', jsonb_build_array('last sent ' || coalesce((select value from cfg where key = 'hostelworld_last_digest'), 'never'))),
      jsonb_build_object('id', 'cron_failed', 'level', 'alert',
        'label', 'Scheduled jobs that failed in the last 2 days',
        'count', coalesce((select sum(n) from cron_failed), 0),
        'items', coalesce((select jsonb_agg(jobname || ' x' || n || coalesce(': ' || msg, '')) from cron_failed), '[]'::jsonb))
    )
  );
$$;
revoke all on function public.ops_health_local() from public, anon, authenticated;
grant execute on function public.ops_health_local() to service_role;

insert into public.sync_config (key, value) values
  ('ops_health_enabled', 'false'),
  ('ops_health_hour', '7'),
  ('ops_health_tz', 'Australia/Brisbane'),
  ('ops_health_allclear_dow', '1'),                    -- Monday: a short all-clear so silence can be trusted
  ('ops_health_recipients', ''),                       -- set outside the repo
  ('ops_health_rev_url', 'https://jtiawsakiidtfobophyv.supabase.co'),
  ('ops_health_secret', encode(extensions.gen_random_bytes(24), 'hex'))
on conflict (key) do nothing;

select cron.unschedule('ops-health-hourly') where exists (select 1 from cron.job where jobname = 'ops-health-hourly');
select cron.schedule('ops-health-hourly', '20 * * * *', $cron$
  select net.http_post(
    url := 'https://avftyexxqyykppzmrjxn.supabase.co/functions/v1/ops-health',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := jsonb_build_object('action', 'cron'),
    timeout_milliseconds := 30000)
$cron$);
