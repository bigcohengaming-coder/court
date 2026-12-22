-- Paying a parent to do a task: the child asks, and the coins leave when a parent accepts.
--
-- A task that a parent did earns nothing. It never gets a counted_week, so it counts for no
-- ranking or title, and its approval cannot be undone because there was none.

-- Every spend of personal coins goes through here. The member row lock makes spends take turns.
-- The household comes first, as the lock order says: the ledger insert would lock it anyway.
create function app.spend_personal(m public.members, amount int, kind text, task_id uuid, purchase_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform from public.households h where h.id = m.household_id for update;
  perform from public.members x where x.id = m.id for update;
  if app.balance(m.household_id, 'personal', m.id) < spend_personal.amount then
    raise exception 'NOT_ENOUGH_COINS';
  end if;
  insert into public.ledger (household_id, wallet, member_id, amount, kind, task_id, purchase_id)
  values (m.household_id, 'personal', m.id, -spend_personal.amount,
    spend_personal.kind, spend_personal.task_id, spend_personal.purchase_id);
end $$;

---------------------------------------------------------------------------- the children's requests

create function public.request_buyout(p_task_id uuid) returns void language plpgsql security definer set search_path = '' as $$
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
  -- Only a check: nothing leaves until a parent accepts, and that checks again.
  if app.balance(m.household_id, 'personal', m.id) < t.buyout_price then
    raise exception 'NOT_ENOUGH_COINS';
  end if;

  update public.tasks set status = 'buyout_requested' where id = t.id;
  perform app.notify(
    array(select x.id from public.members x
          where x.household_id = m.household_id and x.role = 'parent' and x.status = 'active'),
    'approval', 'מחכה לאישור', format('%s: בקשה שהורה יעשה את "%s" תמורת %s 🪙', m.name, t.name, t.buyout_price));
  perform app.touch(m.household_id);
end $$;

create function public.cancel_buyout(p_task_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_child();
  t public.tasks := app.lock_task(m.household_id, p_task_id);
begin
  if t.assignee_id is distinct from m.id then
    raise exception 'NOT_ALLOWED';
  end if;
  if t.status <> 'buyout_requested' then
    raise exception 'BAD_STATE';
  end if;

  update public.tasks set status = 'claimed' where id = t.id;
  perform app.touch(m.household_id);
end $$;

---------------------------------------------------------------------------- the parents' answers

-- Accepting without enough coins raises and leaves the request waiting, so it can be declined.
create function public.decide_buyout(p_task_id uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  t public.tasks := app.lock_task(m.household_id, p_task_id);
  child public.members;
begin
  if p_accept is null then
    raise exception 'BAD_INPUT';
  end if;
  if t.status <> 'buyout_requested' then
    raise exception 'BAD_STATE';
  end if;

  if p_accept then
    select * into child from public.members where id = t.assignee_id;
    perform app.spend_personal(child, t.buyout_price, 'buyout', t.id, null);
    update public.tasks set status = 'with_parent' where id = t.id;
    perform app.notify(array[t.assignee_id], 'good_news', 'עסקה!',
      format('הורה יעשה את המטלה "%s"', t.name));
  else
    update public.tasks set status = 'claimed' where id = t.id;
    perform app.notify(array[t.assignee_id], 'rejected', 'הפעם זה אצלך',
      format('הבקשה לגבי המטלה "%s" נדחתה', t.name));
  end if;
  perform app.touch(m.household_id);
end $$;

-- The child may be gone by now: the task was paid for, and a parent still finishes it.
create function public.finish_parent_task(p_task_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  t public.tasks := app.lock_task(m.household_id, p_task_id);
begin
  if t.status <> 'with_parent' then
    raise exception 'BAD_STATE';
  end if;

  update public.tasks set status = 'done' where id = t.id;
  perform app.set_once_archived(t, true);
  perform app.touch(m.household_id);
end $$;

select app.expose(f) from unnest(array[
  'request_buyout', 'cancel_buyout', 'decide_buyout', 'finish_parent_task'
]) f;
