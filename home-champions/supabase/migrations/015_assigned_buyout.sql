-- Only a task that a parent gave a child can be handed to a parent for coins.
-- What was asked for before this waits as it did: a parent can still answer it, and the child can
-- still take it back.

-- As in 004, but for that.
create or replace function public.request_buyout(p_task_id uuid) returns void language plpgsql security definer set search_path = '' as $$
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
  -- One that the child took is given back to the board, not handed to a parent.
  if not t.assigned_by_parent then
    raise exception 'NOT_ALLOWED';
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
