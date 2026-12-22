-- A backup of the home, for a parent to download. No PIN, codes, sync key, user ids or push data.

create function public.export_household() returns jsonb language plpgsql security definer set search_path = '' as $$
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
      -- Listed by name, so that a column added later is not exported by accident.
      -- Every column by name, so that one added later is not exported by accident.
      'members', coalesce((select jsonb_agg(jsonb_build_object(
          'id', x.id,
          'name', x.name,
          'role', x.role,
          'gender', x.gender,
          'status', x.status) order by x.created_at)
        from public.members x where x.household_id = home and x.status in ('active', 'removed')), '[]'::jsonb),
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

select app.expose('export_household');
