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
      'members', (
        select jsonb_agg(jsonb_build_object(
          'id', x.id, 'name', x.name, 'role', x.role, 'gender', x.gender, 'status', x.status) order by x.created_at)
        from public.members x where x.household_id = home),
      'chores', coalesce((select jsonb_agg(to_jsonb(c) - 'household_id' order by c.name, c.id)
        from public.chores c where c.household_id = home), '[]'::jsonb),
      'tasks', coalesce((select jsonb_agg(to_jsonb(t) - 'household_id' order by t.created_at)
        from public.tasks t where t.household_id = home), '[]'::jsonb),
      'ledger', coalesce((select jsonb_agg(to_jsonb(l) - 'household_id' order by l.created_at)
        from public.ledger l where l.household_id = home), '[]'::jsonb),
      'prizes', coalesce((select jsonb_agg(to_jsonb(z) - 'household_id' order by z.name, z.id)
        from public.prizes z where z.household_id = home), '[]'::jsonb),
      'purchases', coalesce((select jsonb_agg(to_jsonb(p) - 'household_id' order by p.created_at)
        from public.purchases p where p.household_id = home), '[]'::jsonb),
      'votes', coalesce((select jsonb_agg(to_jsonb(v))
        from public.purchase_votes v join public.purchases p on p.id = v.purchase_id
        where p.household_id = home), '[]'::jsonb),
      'titles', coalesce((select jsonb_agg(to_jsonb(t) - 'household_id' order by t.week_start, t.category)
        from public.titles t where t.household_id = home), '[]'::jsonb))
    from public.households h where h.id = home);
end $$;

select app.expose('export_household');
