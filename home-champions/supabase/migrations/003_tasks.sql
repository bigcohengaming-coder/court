-- Chores, the tasks they spawn, and the coin ledger.
--
-- A task copies its chore's details. Editing a chore changes its task only while nobody has taken it.
-- A balance is always the sum of the ledger.

create table public.chores (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households on delete cascade,
  name text not null,
  icon text not null,
  category text not null,
  personal_value int not null check (personal_value between 0 and 10000),
  group_value int not null check (group_value between 0 and 10000),
  buyout_price int not null check (buyout_price between 1 and 10000),
  recurrence text not null check (recurrence in ('once', 'daily', 'weekdays')),
  weekdays int[] not null default '{}',  -- 0 is Sunday
  archived boolean not null default false,
  once_since timestamptz not null default '-infinity',  -- when a recurring chore last became 'once'
  request_id uuid,  -- the phone's, so that a creation sent twice makes one chore
  unique (household_id, request_id)
);
create index chores_by_household on public.chores (household_id);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households on delete cascade,
  chore_id uuid not null references public.chores on delete cascade,
  name text not null,
  icon text not null,
  category text not null,
  personal_value int not null,
  group_value int not null,
  buyout_price int not null,
  status text not null default 'open' check (status in
    ('open', 'claimed', 'submitted', 'buyout_requested', 'with_parent', 'done', 'cancelled')),
  assignee_id uuid references public.members,
  assigned_by_parent boolean not null default false,
  submitted_at timestamptz,
  note text,
  created_on date not null,
  created_at timestamptz not null default clock_timestamp(),
  done_at timestamptz,
  counted_week date,  -- set by approval: the week the coins and titles belong to
  unique (chore_id, created_on)  -- two spawns at once cannot both make the day's task
);
create index tasks_by_household on public.tasks (household_id, status);
create index tasks_by_assignee on public.tasks (assignee_id);

create table public.ledger (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households on delete cascade,
  wallet text not null check (wallet in ('personal', 'group')),
  member_id uuid references public.members,  -- in the group wallet: who earned it, if anyone
  amount int not null check (amount <> 0),
  kind text not null check (kind in ('earn', 'undo', 'purchase', 'refund', 'buyout')),
  task_id uuid references public.tasks,
  purchase_id uuid,
  week_start date,
  created_at timestamptz not null default clock_timestamp(),
  check (wallet = 'group' or member_id is not null)
);
create index ledger_by_wallet on public.ledger (household_id, wallet, member_id);

select app.close_table(t) from unnest(array['chores', 'tasks', 'ledger']) t;

---------------------------------------------------------------------------- triggers

create function app.stamp_done() returns trigger language plpgsql set search_path = '' as $$
begin
  new.done_at := now();
  return new;
end $$;

create trigger stamp_done before update of status on public.tasks
for each row when (new.status = 'done' and old.status <> 'done')
execute function app.stamp_done();

-- A member who is no longer an active child gives their unfinished tasks back to the board.
create function app.reopen_tasks() returns trigger language plpgsql set search_path = '' as $$
begin
  update public.tasks
  set status = 'open', assignee_id = null, assigned_by_parent = false, note = null, submitted_at = null
  where assignee_id = new.id and status in ('claimed', 'submitted', 'buyout_requested');
  return null;
end $$;

create trigger reopen_tasks after update of role, status on public.members
for each row when (new.role is distinct from 'child' or new.status <> 'active')
execute function app.reopen_tasks();

-- An archived chore leaves the board, so a task of one is cancelled instead of returning there.
create function app.cancel_if_archived() returns trigger language plpgsql set search_path = '' as $$
begin
  -- The lock makes a release and an archive take turns, so that neither misses the other.
  if (select c.archived from public.chores c where c.id = new.chore_id for share) then
    new.status := 'cancelled';
  end if;
  return new;
end $$;

create trigger cancel_if_archived before update of status on public.tasks
for each row when (new.status = 'open' and old.status <> 'open')
execute function app.cancel_if_archived();

---------------------------------------------------------------------------- weeks and balances

-- The Sunday that starts the week, by the clock in Israel.
create function app.week_of(ts timestamptz) returns date language sql stable set search_path = '' as $$
  select d - extract(dow from d)::int from (select (ts at time zone 'Asia/Jerusalem')::date as d) x
$$;

-- The week an approval counts for.
create function app.credit_week(household_id uuid, submitted_at timestamptz) returns date
language sql stable set search_path = '' as $$
  select app.week_of(submitted_at)
$$;

-- The group wallet belongs to the home, so member_id is ignored for it.
create function app.balance(household_id uuid, wallet text, member_id uuid) returns int
language sql stable set search_path = '' as $$
  select coalesce(sum(l.amount), 0)::int from public.ledger l
  where l.household_id = balance.household_id and l.wallet = balance.wallet
    and (balance.wallet = 'group' or l.member_id = balance.member_id)
$$;

---------------------------------------------------------------------------- spawning

-- Puts on the board a task for every chore that is due and has none waiting.
create function app.spawn_tasks(household_id uuid, on_date date) returns void
language plpgsql set search_path = '' as $$
declare
  c public.chores;
begin
  for c in select * from public.chores x
           where x.household_id = spawn_tasks.household_id and not x.archived
           order by x.id for update
  loop
    continue when c.recurrence = 'weekdays' and extract(dow from on_date)::int <> all (c.weekdays);
    -- A once chore gets one task ever, counting from when it became once.
    -- No chore gets a new task while its last one is unfinished.
    continue when exists (
      select from public.tasks t
      where t.chore_id = c.id
        and ((c.recurrence = 'once' and t.created_at >= c.once_since)
             or t.created_on = on_date or t.status not in ('done', 'cancelled')));

    insert into public.tasks (household_id, chore_id, name, icon, category,
      personal_value, group_value, buyout_price, created_on)
    values (c.household_id, c.id, c.name, c.icon, c.category,
      c.personal_value, c.group_value, c.buyout_price, on_date)
    on conflict (chore_id, created_on) do nothing;
  end loop;
end $$;

---------------------------------------------------------------------------- input

-- A trimmed string of 1 to max_length characters.
create function app.json_text(v jsonb, max_length int) returns text language plpgsql immutable set search_path = '' as $$
declare
  trimmed text := regexp_replace(v #>> '{}', '^\s+|\s+$', '', 'g');
begin
  if jsonb_typeof(v) is distinct from 'string' or char_length(trimmed) not between 1 and max_length then
    raise exception 'BAD_INPUT';
  end if;
  return trimmed;
end $$;

-- A whole number between lo and hi.
create function app.json_int(v jsonb, lo int, hi int) returns int language plpgsql immutable set search_path = '' as $$
declare
  n numeric;
begin
  if jsonb_typeof(v) is distinct from 'number' then
    raise exception 'BAD_INPUT';
  end if;
  n := (v #>> '{}')::numeric;
  if n <> trunc(n) or n not between lo and hi then
    raise exception 'BAD_INPUT';
  end if;
  return n::int;
end $$;

-- An id, or null if there is none.
create function app.json_uuid(v jsonb) returns uuid language plpgsql immutable set search_path = '' as $$
begin
  if coalesce(jsonb_typeof(v), 'null') = 'null' then
    return null;
  end if;
  if jsonb_typeof(v) <> 'string' or v #>> '{}' !~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$' then
    raise exception 'BAD_INPUT';
  end if;
  return (v #>> '{}')::uuid;
end $$;

---------------------------------------------------------------------------- the parents' chores

-- Creates a chore, or replaces one when p has an id. A creation whose answer was lost is sent
-- again with the same requestId. It then replaces the chore it made the first time.
create function public.save_chore(p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  c public.chores;
  was_archived boolean;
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
    insert into public.chores (household_id, name, icon, category, personal_value, group_value,
      buyout_price, recurrence, weekdays, request_id)
    values (m.household_id, c.name, c.icon, c.category, c.personal_value, c.group_value,
      c.buyout_price, c.recurrence, c.weekdays, c.request_id)
    returning id into c.id;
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

-- Tasks that a child already holds stay with them.
create function public.archive_chore(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
begin
  update public.chores set archived = true where id = p_id and household_id = m.household_id;
  if not found then
    raise exception 'NOT_ALLOWED';
  end if;
  update public.tasks set status = 'cancelled' where chore_id = p_id and status = 'open';
  perform app.touch(m.household_id);
end $$;

---------------------------------------------------------------------------- the parents' tasks

-- Locks and returns a task of the given household.
create function app.lock_task(household_id uuid, task_id uuid) returns public.tasks
language plpgsql set search_path = '' as $$
declare
  t public.tasks;
begin
  select * into t from public.tasks x
  where x.id = lock_task.task_id and x.household_id = lock_task.household_id
  for update;
  if not found then
    raise exception 'NOT_ALLOWED';
  end if;
  return t;
end $$;

-- Archives or brings back the chore whose one task this is. A task made before its chore
-- became once is not that task, and leaves the chore alone.
create function app.set_once_archived(t public.tasks, archived boolean) returns void
language sql set search_path = '' as $$
  update public.chores c set archived = set_once_archived.archived
  where c.id = t.chore_id and c.recurrence = 'once' and t.created_at >= c.once_since
$$;

create function public.assign_task(p_task_id uuid, p_member_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  t public.tasks := app.lock_task(m.household_id, p_task_id);
  child public.members;
begin
  if t.status not in ('open', 'claimed') then
    raise exception 'BAD_STATE';
  end if;
  select * into child from public.members
  where id = p_member_id and household_id = m.household_id
  for share;
  if not found then
    raise exception 'NOT_ALLOWED';
  end if;
  if child.status <> 'active' or child.role <> 'child' then
    raise exception 'BAD_STATE';
  end if;

  update public.tasks
  set status = 'claimed', assignee_id = child.id, assigned_by_parent = true, note = null
  where id = t.id;
  if t.assignee_id <> child.id then
    perform app.notify(array[t.assignee_id], 'returned', 'שינוי במטלות',
      format('ההורים העבירו את המטלה "%s", היא כבר לא אצלך', t.name));
  end if;
  perform app.notify(array[child.id], 'assigned', 'מטלה חדשה בשבילך', format('המטלה "%s" מחכה לך', t.name));
  perform app.touch(m.household_id);
end $$;

-- Takes a task back from a child who has not finished it. No coins were paid for it yet.
-- If its chore was archived meanwhile, the task is cancelled instead (cancel_if_archived).
create function public.return_task(p_task_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  t public.tasks := app.lock_task(m.household_id, p_task_id);
begin
  if t.status <> 'claimed' then
    raise exception 'BAD_STATE';
  end if;

  update public.tasks set status = 'open', assignee_id = null, assigned_by_parent = false, note = null
  where id = t.id;
  perform app.notify(array[t.assignee_id], 'returned', 'שינוי במטלות',
    format('ההורים החזירו ללוח את המטלה "%s"', t.name));
  perform app.touch(m.household_id);
end $$;

create function public.approve_task(p_task_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  t public.tasks := app.lock_task(m.household_id, p_task_id);
  week date;
begin
  if t.status <> 'submitted' then
    raise exception 'BAD_STATE';
  end if;
  week := app.credit_week(t.household_id, t.submitted_at);

  update public.tasks set status = 'done', counted_week = week where id = t.id;
  insert into public.ledger (household_id, wallet, member_id, amount, kind, task_id, week_start)
  select t.household_id, v.wallet, t.assignee_id, v.amount, 'earn', t.id, week
  from (values ('personal', t.personal_value), ('group', t.group_value)) v (wallet, amount)
  where v.amount <> 0;
  perform app.set_once_archived(t, true);

  perform app.notify(array[t.assignee_id], 'good_news', 'כל הכבוד!',
    format('המטלה "%s" אושרה: %s 🪙 אישיים ו-%s 💎 לקופה', t.name, t.personal_value, t.group_value));
  perform app.touch(m.household_id);
end $$;

create function public.reject_task(p_task_id uuid, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  t public.tasks := app.lock_task(m.household_id, p_task_id);
  reason text := nullif(regexp_replace(p_note, '^\s+|\s+$', '', 'g'), '');
begin
  if t.status <> 'submitted' then
    raise exception 'BAD_STATE';
  end if;
  if char_length(reason) > 200 then
    raise exception 'BAD_INPUT';
  end if;

  update public.tasks set status = 'claimed', note = reason, submitted_at = null where id = t.id;
  perform app.notify(array[t.assignee_id], 'rejected', 'עוד רגע וזה שם',
    format('המטלה "%s" חזרה אליך', t.name) || coalesce(': ' || reason, ''));
  perform app.touch(m.household_id);
end $$;

-- Takes the coins back, even below zero, and returns the task to the child.
create function public.undo_approval(p_task_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  t public.tasks := app.lock_task(m.household_id, p_task_id);
begin
  -- Only an approval sets counted_week, so a task that a parent did cannot be undone.
  if t.status <> 'done' or t.counted_week is null then
    raise exception 'BAD_STATE';
  end if;
  -- The member lock makes this take turns with a spend, between its balance check and its insert.
  perform from public.households h where h.id = m.household_id for update;
  perform from public.members x
  where x.id = t.assignee_id and x.status = 'active' and x.role = 'child'
  for update;
  if not found then
    raise exception 'BAD_STATE';
  end if;

  insert into public.ledger (household_id, wallet, member_id, amount, kind, task_id, week_start)
  select t.household_id, v.wallet, t.assignee_id, -v.amount, 'undo', t.id, t.counted_week
  from (values ('personal', t.personal_value), ('group', t.group_value)) v (wallet, amount)
  where v.amount <> 0;
  update public.tasks set status = 'claimed', counted_week = null, submitted_at = null, note = null
  where id = t.id;
  perform app.set_once_archived(t, false);
  perform app.touch(m.household_id);
end $$;

---------------------------------------------------------------------------- the children's tasks

create function public.claim_task(p_task_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_child();
  t public.tasks := app.lock_task(m.household_id, p_task_id);
begin
  -- Before the member lock: a removal holds that row while it waits for the member's tasks.
  if t.status <> 'open' then
    raise exception 'TASK_TAKEN';
  end if;
  -- Holds off a removal until this commits, so that it sees the claim and reopens the task.
  perform from public.members
  where id = m.id and status = 'active' and role = 'child'
  for share;
  if not found then
    raise exception 'NOT_ALLOWED';
  end if;

  update public.tasks set status = 'claimed', assignee_id = m.id, assigned_by_parent = false where id = t.id;
  perform app.touch(m.household_id);
end $$;

create function public.release_task(p_task_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_child();
  t public.tasks := app.lock_task(m.household_id, p_task_id);
begin
  if t.assignee_id is distinct from m.id then
    raise exception 'NOT_ALLOWED';
  end if;
  if t.status <> 'claimed' then
    raise exception 'BAD_STATE';
  end if;
  if t.assigned_by_parent then
    raise exception 'NOT_ALLOWED';
  end if;

  update public.tasks set status = 'open', assignee_id = null, note = null where id = t.id;
  perform app.touch(m.household_id);
end $$;

create function public.submit_task(p_task_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_child();
  t public.tasks := app.lock_task(m.household_id, p_task_id);
begin
  if t.assignee_id is distinct from m.id then
    raise exception 'NOT_ALLOWED';
  end if;
  if t.status <> 'claimed' then
    raise exception 'BAD_STATE';
  end if;

  update public.tasks set status = 'submitted', submitted_at = now(), note = null where id = t.id;
  perform app.notify(
    array(select x.id from public.members x
          where x.household_id = m.household_id and x.role = 'parent' and x.status = 'active'),
    'approval', 'מחכה לאישור', format('%s: המטלה "%s" מחכה לאישור', m.name, t.name));
  perform app.touch(m.household_id);
end $$;

---------------------------------------------------------------------------- state

-- The board: every live task and a week of finished ones, the balances, and for parents the chores.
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
      'group', app.balance(m.household_id, 'group', null))
  ) || case when m.role = 'parent' then jsonb_build_object('chores', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'icon', c.icon, 'category', c.category,
      'personalValue', c.personal_value, 'groupValue', c.group_value, 'buyoutPrice', c.buyout_price,
      'recurrence', c.recurrence, 'weekdays', c.weekdays) order by c.category, c.name, c.id)
    from public.chores c
    where c.household_id = m.household_id and not c.archived), '[]'::jsonb)) else '{}'::jsonb end
$$;

select app.expose(f) from unnest(array[
  'save_chore', 'archive_chore', 'assign_task', 'return_task', 'approve_task', 'reject_task', 'undo_approval',
  'claim_task', 'release_task', 'submit_task'
]) f;
