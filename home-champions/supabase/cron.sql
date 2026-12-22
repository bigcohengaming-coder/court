-- The two scheduled jobs. Run in the Supabase SQL editor, after the migrations and after
-- deploying the send-push function. Kept out of the migrations because a local Postgres has no
-- pg_cron. Safe to run again: a job with the same name is replaced.
-- There is no secret to fill in: the database made its own (migration 009).

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- >>> THE ONE LINE TO CHANGE FOR ANOTHER PROJECT: the address of its send-push function. <<<
update app.push_config set function_url = 'https://slmgmtuvmrevxeeoskac.supabase.co/functions/v1/send-push';

-- New tasks, weekly titles and daily reminders.
select cron.schedule('home-champions-schedule', '*/5 * * * *', 'select public.run_schedule()');

-- Sending what is waiting. With nothing waiting the function is not called, except until its
-- first run has made the VAPID keys, which phones need in order to subscribe.
select cron.schedule('home-champions-send-push', '* * * * *', $job$
  select net.http_post(
    url := c.function_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-send-secret', c.send_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000)
  from app.push_config c
  where c.function_url is not null
    and (c.vapid_public is null or exists (
      select from public.notifications n
      where n.sent_at is null and n.attempts < 5 and n.created_at > now() - interval '12 hours'))
$job$);
