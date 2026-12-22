-- What push notifications need, kept by the database itself so that nobody types a secret:
-- the secret that cron shows the send-push function, the function's address, and the VAPID keys,
-- which the function makes on its first run.

-- One row. It is in `app`, which is granted to no one, so only the functions below, get_state
-- (for the public key alone) and cron can read it.
create table app.push_config (
  id boolean primary key default true check (id),
  send_secret text not null default encode(extensions.gen_random_bytes(32), 'hex'),
  function_url text,  -- set by supabase/cron.sql
  vapid_public text,
  vapid_private text,
  check ((vapid_public is null) = (vapid_private is null))
);
insert into app.push_config default values;
alter table app.push_config enable row level security;
revoke all on table app.push_config from public, anon, authenticated, service_role;

---------------------------------------------------------------------------- for the sender

create function public.check_send_secret(p_secret text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select c.send_secret = p_secret from app.push_config c), false)
$$;

create function public.get_vapid_keys() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('publicKey', c.vapid_public, 'privateKey', c.vapid_private)
  from app.push_config c where c.vapid_public is not null
$$;

-- Stores the pair only if none is stored, and returns the one that is: of two runs at once,
-- the first wins and both use its keys.
create function public.store_vapid_keys(p_public text, p_private text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(p_public, '') = '' or coalesce(p_private, '') = '' then
    raise exception 'BAD_INPUT';
  end if;
  update app.push_config set vapid_public = p_public, vapid_private = p_private where vapid_public is null;
  return public.get_vapid_keys();
end $$;

revoke execute on function public.check_send_secret(text), public.get_vapid_keys(),
  public.store_vapid_keys(text, text) from public, anon, authenticated, service_role;
grant execute on function public.check_send_secret(text), public.get_vapid_keys(),
  public.store_vapid_keys(text, text) to service_role;

---------------------------------------------------------------------------- state

-- As in 006, plus the public key that phones subscribe with (null until the sender's first run).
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
    'vapidPublicKey', (select c.vapid_public from app.push_config c)
  ) || case when m.role = 'parent' then jsonb_build_object('chores', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'icon', c.icon, 'category', c.category,
      'personalValue', c.personal_value, 'groupValue', c.group_value, 'buyoutPrice', c.buyout_price,
      'recurrence', c.recurrence, 'weekdays', c.weekdays) order by c.category, c.name, c.id)
    from public.chores c
    where c.household_id = m.household_id and not c.archived), '[]'::jsonb)) else '{}'::jsonb end
$$;
