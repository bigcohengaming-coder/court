-- Version 2: avatars, goals, each child's statistics, and approving or adding many at once.
--
-- Only adds. No row changes, and the functions there were take and do what they did, so the site
-- from before goes on working.

alter table public.members
  add column avatar text constraint members_avatar check (avatar in (
    '🦊', '🐼', '🦁', '🐯', '🐨', '🐸', '🐵', '🐧', '🦉', '🦅', '🐺', '🦄',
    '🐲', '🦖', '🐙', '🦈', '🐬', '🐢', '🦋', '🤖', '👽', '🚀', '🎧', '🎸')),
  -- What a child saves for. It may since have been removed: get_state looks.
  add column goal_prize_id uuid references public.prizes on delete set null;

---------------------------------------------------------------------------- one's own

-- Null goes back to the first letter of the name.
create function public.set_avatar(p_avatar text) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_active();
begin
  -- Checked again here, where a removal that is under way makes this wait.
  update public.members set avatar = p_avatar where id = m.id and status = 'active';
  if not found then
    raise exception 'NOT_ALLOWED';
  end if;
  perform app.touch(m.household_id);
exception when check_violation then
  raise exception 'BAD_INPUT';
end $$;

-- Null clears it.
create function public.set_goal(p_prize_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.enter_prize_hall();
  z public.prizes;
begin
  if p_prize_id is not null then
    select * into z from public.prizes where id = p_prize_id and household_id = m.household_id;
    if not found then
      raise exception 'BAD_INPUT';
    end if;
    if z.archived or z.kind <> 'personal' then
      raise exception 'BAD_STATE';
    end if;
  end if;
  update public.members set goal_prize_id = p_prize_id where id = m.id;
  perform app.touch(m.household_id);
end $$;

---------------------------------------------------------------------------- approving

-- What an approval does to a submitted task, which the caller has locked.
create function app.approve(t public.tasks) returns void language plpgsql set search_path = '' as $$
declare
  week date := app.credit_week(t.household_id, t.submitted_at);
begin
  update public.tasks set status = 'done', counted_week = week where id = t.id;
  insert into public.ledger (household_id, wallet, member_id, amount, kind, task_id, week_start)
  select t.household_id, v.wallet, t.assignee_id, v.amount, 'earn', t.id, week
  from (values ('personal', t.personal_value), ('group', t.group_value)) v (wallet, amount)
  where v.amount <> 0;
  perform app.set_once_archived(t, true);

  perform app.notify(array[t.assignee_id], 'good_news', 'כל הכבוד!',
    format('המטלה "%s" אושרה: %s 🪙 אישיים ו-%s 💎 לקופה', t.name, t.personal_value, t.group_value));
end $$;

-- As in 003, through app.approve.
create or replace function public.approve_task(p_task_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  t public.tasks := app.lock_task(m.household_id, p_task_id);
begin
  if t.status <> 'submitted' then
    raise exception 'BAD_STATE';
  end if;
  perform app.approve(t);
  perform app.touch(m.household_id);
end $$;

-- Approves those that are still waiting, and passes over the rest.
create function public.approve_tasks(p_task_ids uuid[]) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  t public.tasks;
  approved int := 0;
begin
  if p_task_ids is null or cardinality(p_task_ids) > 50 then
    raise exception 'BAD_INPUT';
  end if;
  -- All the tasks before anything else, as the lock order says: a child who gives a task back
  -- holds it while waiting for its chore, which an approval may lock.
  perform from public.tasks x
  where x.id = any (p_task_ids) and x.household_id = m.household_id
  order by x.id for update;

  for t in select * from public.tasks x
           where x.id = any (p_task_ids) and x.household_id = m.household_id and x.status = 'submitted'
           order by x.submitted_at, x.id
  loop
    perform app.approve(t);
    approved := approved + 1;
  end loop;
  if approved > 0 then
    perform app.touch(m.household_id);
  end if;
  return jsonb_build_object('approved', approved);
end $$;

---------------------------------------------------------------------------- adding chores and prizes

-- The items of a list to add. The callers check each, by the rules of the form.
create function app.list_to_add(items jsonb) returns setof jsonb language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) > 40 then
    raise exception 'BAD_INPUT';
  end if;
  return query select e.value from jsonb_array_elements(items) with ordinality e (value, place) order by e.place;
end $$;

-- The details of a chore as the form sends them.
create function app.read_chore(p jsonb) returns public.chores language plpgsql immutable set search_path = '' as $$
declare
  c public.chores;
  day jsonb;
begin
  if jsonb_typeof(p) is distinct from 'object' then
    raise exception 'BAD_INPUT';
  end if;
  c.name := app.json_text(p -> 'name', 60);
  c.icon := app.json_text(p -> 'icon', 16);
  c.category := app.json_text(p -> 'category', 30);
  c.personal_value := app.json_int(p -> 'personalValue', 0, 10000);
  c.group_value := app.json_int(p -> 'groupValue', 0, 10000);
  if coalesce(jsonb_typeof(p -> 'buyoutPrice'), 'null') = 'null' then
    c.buyout_price := least(10000, greatest(1, c.personal_value * 2));
  else
    c.buyout_price := app.json_int(p -> 'buyoutPrice', 1, 10000);
  end if;

  c.recurrence := p ->> 'recurrence';
  if coalesce(c.recurrence not in ('once', 'daily', 'weekdays'), true) then
    raise exception 'BAD_INPUT';
  end if;
  c.weekdays := '{}';
  if c.recurrence = 'weekdays' then
    if jsonb_typeof(p -> 'weekdays') is distinct from 'array' then
      raise exception 'BAD_INPUT';
    end if;
    for day in select value from jsonb_array_elements(p -> 'weekdays') loop
      c.weekdays := c.weekdays || app.json_int(day, 0, 6);
    end loop;
    c.weekdays := array(select distinct d from unnest(c.weekdays) d order by d);
    if cardinality(c.weekdays) = 0 then
      raise exception 'BAD_INPUT';
    end if;
  end if;
  return c;
end $$;

create function app.create_chore(household_id uuid, c public.chores) returns uuid language plpgsql set search_path = '' as $$
declare
  new_id uuid;
begin
  insert into public.chores (household_id, name, icon, category, personal_value, group_value,
    buyout_price, recurrence, weekdays, request_id)
  values (create_chore.household_id, c.name, c.icon, c.category, c.personal_value, c.group_value,
    c.buyout_price, c.recurrence, c.weekdays, c.request_id)
  returning id into new_id;
  return new_id;
end $$;

-- As in 003, through the two above.
create or replace function public.save_chore(p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  c public.chores := app.read_chore(p);
  was_archived boolean;
begin
  c.id := app.json_uuid(p -> 'id');
  if c.id is null then
    c.request_id := app.json_uuid(p -> 'requestId');
    -- Parent actions take turns, so a repeat finds what the first one made.
    select x.id, x.archived into c.id, was_archived from public.chores x
    where x.household_id = m.household_id and x.request_id = c.request_id;
    if was_archived then
      return c.id;
    end if;
  end if;

  if c.id is null then
    c.id := app.create_chore(m.household_id, c);
  else
    select x.archived into was_archived from public.chores x
    where x.id = c.id and x.household_id = m.household_id
    for update;
    if not found then
      raise exception 'NOT_ALLOWED';
    end if;
    if was_archived then
      raise exception 'BAD_STATE';
    end if;
    update public.chores x set
      name = c.name, icon = c.icon, category = c.category, personal_value = c.personal_value,
      group_value = c.group_value, buyout_price = c.buyout_price, recurrence = c.recurrence,
      weekdays = c.weekdays,
      once_since = case when c.recurrence = 'once' and x.recurrence <> 'once'
                        then clock_timestamp() else x.once_since end
    where x.id = c.id;
    -- One that a child has taken keeps what they took it for.
    update public.tasks t set
      name = c.name, icon = c.icon, category = c.category, personal_value = c.personal_value,
      group_value = c.group_value, buyout_price = c.buyout_price
    where t.chore_id = c.id and t.status = 'open';
  end if;

  perform app.spawn_tasks(m.household_id, (now() at time zone 'Asia/Jerusalem')::date);
  perform app.touch(m.household_id);
  return c.id;
end $$;

-- Those whose name is on a chore the home has are passed over, so that a second tap adds nothing.
create function public.add_chores(p_chores jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  item jsonb;
  c public.chores;
  added int := 0;
begin
  for item in select app.list_to_add(p_chores) loop
    c := app.read_chore(item);
    continue when exists (
      select from public.chores x where x.household_id = m.household_id and not x.archived and x.name = c.name);
    perform app.create_chore(m.household_id, c);
    added := added + 1;
  end loop;
  if added > 0 then
    perform app.spawn_tasks(m.household_id, (now() at time zone 'Asia/Jerusalem')::date);
    perform app.touch(m.household_id);
  end if;
  return jsonb_build_object('added', added);
end $$;

-- The details of a prize as the form sends them.
create function app.read_prize(p jsonb) returns public.prizes language plpgsql immutable set search_path = '' as $$
declare
  z public.prizes;
begin
  if jsonb_typeof(p) is distinct from 'object' then
    raise exception 'BAD_INPUT';
  end if;
  z.name := app.json_text(p -> 'name', 60);
  z.icon := app.json_text(p -> 'icon', 16);
  z.price := app.json_int(p -> 'price', 1, 100000);
  z.kind := p ->> 'kind';
  if coalesce(z.kind not in ('personal', 'family'), true) then
    raise exception 'BAD_INPUT';
  end if;
  return z;
end $$;

create function app.create_prize(household_id uuid, z public.prizes) returns uuid language plpgsql set search_path = '' as $$
declare
  new_id uuid;
begin
  insert into public.prizes (household_id, name, icon, kind, price, request_id)
  values (create_prize.household_id, z.name, z.icon, z.kind, z.price, z.request_id)
  returning id into new_id;
  return new_id;
end $$;

-- As in 005, through the two above.
create or replace function public.save_prize(p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  z public.prizes := app.read_prize(p);
  old public.prizes;
begin
  z.id := app.json_uuid(p -> 'id');
  if z.id is null then
    z.request_id := app.json_uuid(p -> 'requestId');
    select * into old from public.prizes x
    where x.household_id = m.household_id and x.request_id = z.request_id;
    if old.archived then
      return old.id;
    end if;
    z.id := old.id;
  end if;

  if z.id is null then
    z.id := app.create_prize(m.household_id, z);
  else
    select * into old from public.prizes x
    where x.id = z.id and x.household_id = m.household_id
    for update;
    if not found then
      raise exception 'NOT_ALLOWED';
    end if;
    if old.archived or old.kind <> z.kind then
      raise exception 'BAD_STATE';
    end if;
    update public.prizes set name = z.name, icon = z.icon, price = z.price where id = z.id;
  end if;

  perform app.touch(m.household_id);
  return z.id;
end $$;

-- As add_chores.
create function public.add_prizes(p_prizes jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  item jsonb;
  z public.prizes;
  added int := 0;
begin
  for item in select app.list_to_add(p_prizes) loop
    z := app.read_prize(item);
    continue when exists (
      select from public.prizes x where x.household_id = m.household_id and not x.archived and x.name = z.name);
    perform app.create_prize(m.household_id, z);
    added := added + 1;
  end loop;
  if added > 0 then
    perform app.touch(m.household_id);
  end if;
  return jsonb_build_object('added', added);
end $$;

select app.expose(f) from unnest(array['set_avatar', 'set_goal', 'approve_tasks', 'add_chores', 'add_prizes']) f;

---------------------------------------------------------------------------- statistics

-- Of each active child, by id. Only an approval sets counted_week, so a task that a parent did
-- counts for nothing here, and neither does one whose approval was undone.
--
-- A streak is a run of days, by the clock in Israel, on each of which a task was marked done.
-- Saturday without a task is stepped over. The last run goes on until a day passes without one.
create function app.child_stats(household_id uuid, at_time timestamptz) returns jsonb language sql stable set search_path = '' as $$
  with kids as (
    select m.id from public.members m
    where m.household_id = child_stats.household_id and m.role = 'child' and m.status = 'active'
  ), today as (
    select (child_stats.at_time at time zone 'Asia/Jerusalem')::date as day, app.week_of(child_stats.at_time) as week
  ), done as materialized (
    select t.assignee_id as id, t.category, t.counted_week, (t.submitted_at at time zone 'Asia/Jerusalem')::date as day
    from public.tasks t
    where t.household_id = child_stats.household_id and t.status = 'done' and t.counted_week is not null
  ), totals as (
    select d.id, count(*) as done, count(distinct d.category) as categories,
      count(*) filter (where d.counted_week = (select t.week from today t)) as done_week
    from done d group by d.id
  ), days as (
    select d.id, d.day, lag(d.day) over (partition by d.id order by d.day) as before
    from (select distinct x.id, x.day from done x) d
  ), numbered as (
    -- Two days on from a Friday is a Sunday, with nothing but Saturday between.
    select d.id, d.day, count(*) filter (where d.before is null or
      d.day - d.before > case when extract(dow from d.day) = 0 then 2 else 1 end)
      over (partition by d.id order by d.day) as run
    from days d
  ), runs as (
    select n.id, count(*) as length, max(n.day) as last from numbered n group by n.id, n.run
  ), streaks as (
    select r.id, max(r.length) as best, max(r.length) filter (
      where t.day - r.last <= case when extract(dow from t.day) = 0 then 2 else 1 end) as current
    from runs r cross join today t group by r.id
  )
  select coalesce(jsonb_object_agg(k.id, jsonb_build_object(
    'done', coalesce(t.done, 0), 'doneWeek', coalesce(t.done_week, 0),
    'streak', coalesce(s.current, 0), 'bestStreak', coalesce(s.best, 0),
    'categories', coalesce(t.categories, 0),
    -- Weeks, since one week can give several.
    'titles', (select count(distinct w.week_start) from public.titles w
               where w.household_id = child_stats.household_id and w.member_id = k.id))), '{}'::jsonb)
  from kids k left join totals t on t.id = k.id left join streaks s on s.id = k.id
$$;

---------------------------------------------------------------------------- state

-- As in 009, plus the statistics, and for a child the goal, while there is such a prize to buy.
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
    'titles', app.latest_titles(m.household_id),
    'vapidPublicKey', (select c.vapid_public from app.push_config c),
    'stats', app.child_stats(m.household_id, now())
  ) || case when m.role = 'child' then jsonb_build_object('goalPrizeId', (
    select z.id from public.prizes z
    where z.id = m.goal_prize_id and z.kind = 'personal' and not z.archived)) else '{}'::jsonb end
  || case when m.role = 'parent' then jsonb_build_object('chores', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'icon', c.icon, 'category', c.category,
      'personalValue', c.personal_value, 'groupValue', c.group_value, 'buyoutPrice', c.buyout_price,
      'recurrence', c.recurrence, 'weekdays', c.weekdays) order by c.category, c.name, c.id)
    from public.chores c
    where c.household_id = m.household_id and not c.archived), '[]'::jsonb)) else '{}'::jsonb end
$$;

-- As in 011, plus each member's avatar.
create or replace function public.get_state() returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.me();
  h public.households;
  is_owner boolean;
  own jsonb := jsonb_build_object('username', null, 'name', null) || coalesce(
    (select jsonb_build_object('username', a.username, 'name', a.name) from public.accounts a where a.user_id = auth.uid()), '{}');
begin
  if m.id is null then
    return jsonb_build_object('me', null) || own;
  end if;
  if m.status <> 'active' then
    return jsonb_build_object('me', jsonb_build_object('status', m.status)) || own;
  end if;

  select * into h from public.households where id = m.household_id;
  is_owner := h.owner_member_id = m.id;

  return jsonb_build_object(
    'me', jsonb_build_object(
      'id', m.id, 'name', m.name, 'role', m.role, 'status', m.status,
      'isOwner', is_owner, 'parentUntil', (
        select s.expires_at from public.parent_sessions s
        where s.user_id = m.user_id and s.expires_at > now() and m.role = 'parent'),
      -- The phone counts this down, whatever its own clock says.
      'parentSecondsLeft', (
        select floor(extract(epoch from s.expires_at - now()))::int from public.parent_sessions s
        where s.user_id = m.user_id and s.expires_at > now() and m.role = 'parent')),
    'household', jsonb_build_object(
      'id', h.id, 'name', h.name, 'syncKey', h.sync_key,
      'remindOpenAt', to_char(h.remind_open_at, 'HH24:MI'),
      'remindMineAt', to_char(h.remind_mine_at, 'HH24:MI'))
      || case when is_owner then jsonb_build_object('joinCode', h.join_code) else '{}'::jsonb end,
    'members', (
      select jsonb_agg(jsonb_build_object(
        'id', x.id, 'name', x.name, 'role', x.role, 'gender', x.gender, 'avatar', x.avatar, 'status', x.status,
        'isOwner', x.id = h.owner_member_id)
        || case when m.role = 'parent' then jsonb_build_object('username', a.username) else '{}'::jsonb end
        order by x.created_at)
      from public.members x left join public.accounts a on a.user_id = x.user_id
      where x.household_id = h.id and (x.status = 'active' or (is_owner
        -- Someone removed before being let in has no role, and is not one of these.
        and (x.status = 'pending' or (x.status = 'removed' and x.role is not null)))))
  ) || own || app.state_extra(m);
end $$;

---------------------------------------------------------------------------- backup

-- As in 010, plus each member's avatar and goal.
create or replace function public.export_household() returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  home uuid := m.household_id;
begin
  return (
    select jsonb_build_object(
      'exportedAt', now(),
      'household', jsonb_build_object('name', h.name,
        'remindOpenAt', to_char(h.remind_open_at, 'HH24:MI'),
        'remindMineAt', to_char(h.remind_mine_at, 'HH24:MI')),
      -- Every column by name, so that one added later is not exported by accident.
      'members', coalesce((select jsonb_agg(jsonb_build_object(
          'id', x.id,
          'name', x.name,
          'role', x.role,
          'gender', x.gender,
          'avatar', x.avatar,
          'goal_prize_id', x.goal_prize_id,
          'status', x.status) order by x.created_at)
        from public.members x where x.household_id = home and x.role is not null), '[]'::jsonb),
      'chores', coalesce((select jsonb_agg(jsonb_build_object(
          'id', x.id,
          'name', x.name,
          'icon', x.icon,
          'category', x.category,
          'personal_value', x.personal_value,
          'group_value', x.group_value,
          'buyout_price', x.buyout_price,
          'recurrence', x.recurrence,
          'weekdays', x.weekdays,
          'archived', x.archived,
          'once_since', x.once_since) order by x.name, x.id)
        from public.chores x where x.household_id = home), '[]'::jsonb),
      'tasks', coalesce((select jsonb_agg(jsonb_build_object(
          'id', x.id,
          'chore_id', x.chore_id,
          'name', x.name,
          'icon', x.icon,
          'category', x.category,
          'personal_value', x.personal_value,
          'group_value', x.group_value,
          'buyout_price', x.buyout_price,
          'status', x.status,
          'assignee_id', x.assignee_id,
          'assigned_by_parent', x.assigned_by_parent,
          'submitted_at', x.submitted_at,
          'note', x.note,
          'created_on', x.created_on,
          'created_at', x.created_at,
          'done_at', x.done_at,
          'counted_week', x.counted_week) order by x.created_at)
        from public.tasks x where x.household_id = home), '[]'::jsonb),
      'ledger', coalesce((select jsonb_agg(jsonb_build_object(
          'id', x.id,
          'wallet', x.wallet,
          'member_id', x.member_id,
          'amount', x.amount,
          'kind', x.kind,
          'task_id', x.task_id,
          'purchase_id', x.purchase_id,
          'week_start', x.week_start,
          'created_at', x.created_at) order by x.created_at)
        from public.ledger x where x.household_id = home), '[]'::jsonb),
      'prizes', coalesce((select jsonb_agg(jsonb_build_object(
          'id', x.id,
          'name', x.name,
          'icon', x.icon,
          'kind', x.kind,
          'price', x.price,
          'archived', x.archived) order by x.name, x.id)
        from public.prizes x where x.household_id = home), '[]'::jsonb),
      'purchases', coalesce((select jsonb_agg(jsonb_build_object(
          'id', x.id,
          'prize_id', x.prize_id,
          'name', x.name,
          'icon', x.icon,
          'kind', x.kind,
          'price', x.price,
          'requested_by', x.requested_by,
          'status', x.status,
          'created_at', x.created_at,
          'given_at', x.given_at) order by x.created_at)
        from public.purchases x where x.household_id = home), '[]'::jsonb),
      'votes', coalesce((select jsonb_agg(jsonb_build_object(
          'purchase_id', x.purchase_id,
          'member_id', x.member_id))
        from public.purchase_votes x join public.purchases p on p.id = x.purchase_id where p.household_id = home), '[]'::jsonb),
      'titles', coalesce((select jsonb_agg(jsonb_build_object(
          'week_start', x.week_start,
          'category', x.category,
          'member_id', x.member_id,
          'gender', x.gender) order by x.week_start, x.category)
        from public.titles x where x.household_id = home), '[]'::jsonb))
    from public.households h where h.id = home);
end $$;
