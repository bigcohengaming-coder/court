-- The two scheduled jobs. Run once in the Supabase SQL editor, after the migrations and after
-- deploying the send-push function. Kept out of the migrations because a local Postgres has no
-- pg_cron. Safe to run again: a job with the same name is replaced.
--
-- First put the function's address and the shared secret in Vault, once. Fill in your own values
-- in the SQL editor and never commit them. The secret must equal the function's SEND_SECRET.
--
--   select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/send-push', 'send_push_url');
--   select vault.create_secret('<a long random string>', 'send_secret');

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- New tasks, weekly titles and daily reminders.
select cron.schedule('home-champions-schedule', '*/5 * * * *', 'select public.run_schedule()');

-- Sending what is waiting.
select cron.schedule('home-champions-send-push', '* * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'send_push_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-send-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'send_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000)
$job$);
