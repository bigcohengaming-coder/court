-- Rankings, weekly titles, reminders and the sending of push notifications.
--
-- run_schedule is called every few minutes by cron. It runs as nobody, so it takes each home's
-- parent-action lock (002) before any row lock: an announcement and an approval take turns.

-- Weeks that ended before a home was created are never announced for it.
alter table public.households add column created_at timestamptz not null default now();

-- A sender holds a row until this time, so that two senders do not send it twice.
alter table public.notifications add column leased_until timestamptz;

-- The weeks already announced, including those in which nobody won anything.
create table public.week_results (
  household_id uuid not null references public.households on delete cascade,
  week_start date not null,
  announced_at timestamptz not null default now(),
  primary key (household_id, week_start)
);

create table public.titles (
  household_id uuid not null,
  week_start date not null,
  category text,  -- null: most tasks of any category
  member_id uuid not null references public.members on delete cascade,
  unique nulls not distinct (household_id, week_start, category, member_id),
  foreign key (household_id, week_start) references public.week_results on delete cascade
);

select app.close_table(t) from unnest(array['week_results', 'titles']) t;

---------------------------------------------------------------------------- rankings

-- What the active children earned in personal coins, in one week or, with a null week, ever.
-- Spending does not count against it.
create function app.ranking(household_id uuid, week date) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('memberId', r.id, 'coins', r.coins)
                            order by r.coins desc, r.name, r.id), '[]'::jsonb)
  from (
    select m.id, m.name, coalesce(sum(l.amount), 0)::int as coins
    from public.members m
    left join public.ledger l
      on l.household_id = m.household_id and l.member_id = m.id and l.wallet = 'personal'
      and l.kind in ('earn', 'undo') and (ranking.week is null or l.week_start = ranking.week)
    where m.household_id = ranking.household_id and m.role = 'child' and m.status = 'active'
    group by m.id
  ) r
$$;

-- The titles of the latest announced week, or null before the first announcement.
-- Winners who have since left are not listed.
create function app.latest_titles(household_id uuid) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'weekStart', r.week_start,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('category', t.category, 'memberId', t.member_id)
                       order by t.category nulls first, m.name, m.id)
      from public.titles t join public.members m on m.id = t.member_id
      where t.household_id = r.household_id and t.week_start = r.week_start and m.status = 'active'), '[]'::jsonb))
  from public.week_results r
  where r.household_id = latest_titles.household_id
  order by r.week_start desc
  limit 1
$$;

---------------------------------------------------------------------------- titles

-- An approval counts for the week the task was submitted in, unless that week's titles,
-- or later ones, are already out.
create or replace function app.credit_week(household_id uuid, submitted_at timestamptz) returns date
language sql stable set search_path = '' as $$
  select case
    when exists (select from public.week_results r
                 where r.household_id = credit_week.household_id
                   and r.week_start >= app.week_of(credit_week.submitted_at))
    then app.week_of(now())
    else app.week_of(credit_week.submitted_at)
  end
$$;

-- Announces the latest week whose time has come, Sunday 19:00 after it ends, if that was not
-- done yet. Returns whether it did.
create function app.announce_titles(h public.households, at_time timestamptz) returns boolean
language plpgsql set search_path = '' as $$
declare
  -- Taking 19 hours off the clock makes a week due at the midnight that starts its Sunday.
  due date := ((at_time at time zone 'Asia/Jerusalem') - interval '19 hours')::date;
  week date := due - extract(dow from due)::int - 7;
begin
  if (week + 7)::timestamp at time zone 'Asia/Jerusalem' <= h.created_at then
    return false;
  end if;
  insert into public.week_results (household_id, week_start) values (h.id, week) on conflict do nothing;
  if not found then
    return false;
  end if;

  insert into public.titles (household_id, week_start, category, member_id)
  select h.id, week, r.category, r.assignee_id
  from (
    select t.category, t.assignee_id,
      rank() over (partition by t.category order by count(*) desc) as place
    from public.tasks t join public.members m on m.id = t.assignee_id
    where t.household_id = h.id and t.status = 'done' and t.counted_week = week
      and m.status = 'active' and m.role = 'child'
    -- A task always has a category, so the null one is the count over all of them.
    group by grouping sets ((t.category, t.assignee_id), (t.assignee_id))
  ) r
  where r.place = 1;

  if found then
    perform app.notify(
      array(select m.id from public.members m where m.household_id = h.id and m.status = 'active'),
      'titles', 'תארי השבוע', 'התארים השבועיים חולקו, בואו לראות מי האלופים', 'titles:' || week);
  end if;
  return true;
end $$;

---------------------------------------------------------------------------- reminders

-- The day a daily reminder set for `daily_at` is due for, if it is due now: from that time
-- until two hours later, which may be past midnight. Else null.
create function app.reminder_day(at_time timestamptz, daily_at time) returns date
language sql stable set search_path = '' as $$
  select s.slot::date
  from (select at_time at time zone 'Asia/Jerusalem' as local) n,
    -- Today's slot, or yesterday's while today's is still ahead.
    lateral (select n.local::date + daily_at
                    - case when n.local::date + daily_at > n.local then interval '1 day' else interval '0' end
             as slot) s
  where n.local - s.slot < interval '2 hours'
$$;

create function app.send_reminders(h public.households, at_time timestamptz) returns void
language plpgsql set search_path = '' as $$
declare
  day date;
begin
  day := app.reminder_day(at_time, h.remind_mine_at);
  if day is not null then
    perform app.notify(
      array(select distinct t.assignee_id from public.tasks t
            join public.members m on m.id = t.assignee_id
            where t.household_id = h.id and t.status = 'claimed' and m.role = 'child'),
      'reminder', 'תזכורת', 'יש לך מטלה שמחכה לסיום', 'mine:' || day);
  end if;

  day := app.reminder_day(at_time, h.remind_open_at);
  if day is not null and exists (select from public.tasks t where t.household_id = h.id and t.status = 'open') then
    perform app.notify(app.active_ids(h.id, 'child'),
      'reminder', 'יש מטלות בלוח', 'מטלות פנויות מחכות למי שייקח אותן', 'open:' || day);
  end if;
end $$;

---------------------------------------------------------------------------- the schedule

create function app.run_household(household_id uuid, at_time timestamptz) returns void
language plpgsql set search_path = '' as $$
declare
  h public.households;
  tasks_before bigint;
  changed boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(run_household.household_id::text, 1));
  select * into h from public.households x where x.id = run_household.household_id;

  select count(*) into tasks_before from public.tasks t where t.household_id = h.id;
  perform app.spawn_tasks(h.id, (at_time at time zone 'Asia/Jerusalem')::date);
  changed := (select count(*) from public.tasks t where t.household_id = h.id) > tasks_before;

  if app.announce_titles(h, at_time) then
    changed := true;
  end if;
  perform app.send_reminders(h, at_time);

  if changed then
    perform app.touch(h.id);
  end if;
end $$;

-- Safe to call at any time and any number of times. A home that fails is left for the next run.
create function public.run_schedule(p_now timestamptz default now())
returns void language plpgsql security definer set search_path = '' as $$
declare
  home uuid;
begin
  -- By the real clock, which stamped the rows, whatever time the run is for.
  delete from public.notifications where created_at < now() - interval '30 days';

  -- Always in the same order, so that two runs at once cannot deadlock on the homes' locks.
  for home in select id from public.households order by id loop
    begin
      perform app.run_household(home, p_now);
    exception when others then
      raise warning 'run_schedule failed for household %: %', home, sqlerrm;
    end;
  end loop;
end $$;

---------------------------------------------------------------------------- phones

create function public.save_push_subscription(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_active();
  endpoint text;
  p256dh text;
  auth_key text;
begin
  if jsonb_typeof(p) is distinct from 'object' then
    raise exception 'BAD_INPUT';
  end if;
  endpoint := app.json_text(p -> 'endpoint', 999);
  p256dh := app.json_text(p -> 'p256dh', 200);
  auth_key := app.json_text(p -> 'auth', 200);
  if endpoint !~ '^https://' then
    raise exception 'BAD_INPUT';
  end if;

  -- Holds off a removal or a move to another phone, which delete this member's subscriptions.
  perform from public.members x
  where x.id = m.id and x.status = 'active' and x.user_id = auth.uid()
  for share;
  if not found then
    raise exception 'NOT_ALLOWED';
  end if;

  insert into public.push_subscriptions as s (member_id, endpoint, p256dh, auth)
  values (m.id, endpoint, p256dh, auth_key)
  on conflict on constraint push_subscriptions_endpoint_key
  do update set member_id = excluded.member_id, p256dh = excluded.p256dh, auth = excluded.auth;
  perform app.touch(m.household_id);
end $$;

create function public.delete_push_subscription(p_endpoint text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_active();
begin
  delete from public.push_subscriptions s where s.endpoint = p_endpoint and s.member_id = m.id;
  perform app.touch(m.household_id);
end $$;

---------------------------------------------------------------------------- the sender

-- Leases for two minutes up to p_limit unsent notifications and returns them with their phones.
-- Given up on: those that failed five times and those older than twelve hours.
create function public.take_notifications(p_limit int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  taken jsonb;
begin
  -- A member with no phone has nothing to wait for.
  update public.notifications n set sent_at = now()
  where n.id in (
    select x.id from public.notifications x
    where x.sent_at is null
      and not exists (select from public.push_subscriptions s where s.member_id = x.member_id)
    for update skip locked);

  with picked as (
    select n.id from public.notifications n
    where n.sent_at is null and n.attempts < 5 and n.created_at > now() - interval '12 hours'
      and (n.leased_until is null or n.leased_until < now())
      and exists (select from public.push_subscriptions s where s.member_id = n.member_id)
    order by n.created_at
    limit p_limit
    for update skip locked
  ), leased as (
    update public.notifications n set leased_until = now() + interval '2 minutes'
    from picked where n.id = picked.id
    returning n.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', l.id, 'kind', l.kind, 'title', l.title, 'body', l.body, 'role', m.role,
    'subscriptions', (
      select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth))
      from public.push_subscriptions s where s.member_id = l.member_id)) order by l.created_at), '[]'::jsonb)
  into taken
  from leased l join public.members m on m.id = l.member_id;
  return taken;
end $$;

create function public.finish_notification(p_id uuid, p_ok boolean) returns void
language sql security definer set search_path = '' as $$
  update public.notifications n set
    sent_at = case when p_ok then now() end,
    attempts = n.attempts + case when p_ok then 0 else 1 end,
    leased_until = null
  where n.id = p_id and n.sent_at is null
$$;

-- For a phone that the push service says is gone.
create function public.delete_dead_subscription(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions s where s.endpoint = p_endpoint
$$;

---------------------------------------------------------------------------- state

-- As in 005, plus the rankings and the latest titles.
create or replace function app.state_extra(m public.members) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'tasks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'choreId', t.chore_id, 'name', t.name, 'icon', t.icon, 'category', t.category,
        'personalValue', t.personal_value, 'groupValue', t.group_value, 'buyoutPrice', t.buyout_price,
        'status', t.status, 'assigneeId', t.assignee_id, 'assignedByParent', t.assigned_by_parent,
        'note', t.note, 'submittedAt', t.submitted_at) order by t.created_on, t.name, t.id)
      from public.tasks t
      where t.household_id = m.household_id
        and (t.status not in ('done', 'cancelled')
             or (t.status = 'done' and t.done_at > now() - interval '7 days'))), '[]'::jsonb),
    'balances', jsonb_build_object(
      'personal', coalesce((
        select jsonb_object_agg(x.id, app.balance(m.household_id, 'personal', x.id))
        from public.members x
        where x.household_id = m.household_id and x.role = 'child' and x.status = 'active'), '{}'::jsonb),
      'group', app.balance(m.household_id, 'group', null)),
    'prizes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', z.id, 'name', z.name, 'icon', z.icon, 'kind', z.kind, 'price', z.price)
        order by z.kind, z.price, z.name, z.id)
      from public.prizes z
      where z.household_id = m.household_id and not z.archived), '[]'::jsonb),
    'purchases', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'prizeId', p.prize_id, 'name', p.name, 'icon', p.icon, 'kind', p.kind, 'price', p.price,
        'requestedBy', p.requested_by, 'status', p.status, 'createdAt', p.created_at,
        'votes', coalesce((
          select jsonb_agg(v.member_id order by x.created_at)
          from public.purchase_votes v join public.members x on x.id = v.member_id
          where v.purchase_id = p.id), '[]'::jsonb)) order by p.created_at)
      from public.purchases p
      where p.household_id = m.household_id
        and (p.status in ('proposed', 'to_give')
             or (p.status = 'given' and p.given_at > now() - interval '30 days'))), '[]'::jsonb),
    'rankings', jsonb_build_object(
      'week', app.ranking(m.household_id, app.week_of(now())),
      'total', app.ranking(m.household_id, null)),
    'titles', app.latest_titles(m.household_id)
  ) || case when m.role = 'parent' then jsonb_build_object('chores', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'icon', c.icon, 'category', c.category,
      'personalValue', c.personal_value, 'groupValue', c.group_value, 'buyoutPrice', c.buyout_price,
      'recurrence', c.recurrence, 'weekdays', c.weekdays) order by c.category, c.name, c.id)
    from public.chores c
    where c.household_id = m.household_id and not c.archived), '[]'::jsonb)) else '{}'::jsonb end
$$;

select app.expose(f) from unnest(array['save_push_subscription', 'delete_push_subscription']) f;

-- The server's own functions, for cron and the send-push function.
revoke execute on function public.run_schedule(timestamptz), public.take_notifications(int),
  public.finish_notification(uuid, boolean), public.delete_dead_subscription(text)
  from public, anon, authenticated, service_role;
grant execute on function public.run_schedule(timestamptz), public.take_notifications(int),
  public.finish_notification(uuid, boolean), public.delete_dead_subscription(text)
  to service_role;
