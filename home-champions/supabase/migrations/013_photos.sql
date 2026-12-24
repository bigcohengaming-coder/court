-- Finishing a chore with a photo, which a parent sees before approving.
--
-- No row changes, and the functions there were take and do what they did, so the site
-- from before goes on working.
--
-- These are photos of children at home. One is kept only while its task waits for an answer, comes
-- out through get_photo alone, and is mentioned nowhere else but as a yes or a no. Its table has
-- no check constraints: Postgres writes a row that fails one to the log, photo and all.

alter table public.chores add column needs_photo boolean not null default false;

create table public.task_photos (
  task_id uuid primary key references public.tasks on delete cascade,
  image bytea not null,
  created_at timestamptz not null default now()
);
select app.close_table('task_photos');
-- Nor for the server's own functions, which have nothing to do with it.
revoke all on table public.task_photos from service_role;

---------------------------------------------------------------------------- deleting

-- However the task stops waiting: approved, sent back, or given up with its child.
create function app.drop_photo() returns trigger language plpgsql set search_path = '' as $$
begin
  delete from public.task_photos where task_id = new.id;
  return null;
end $$;

create trigger drop_photo after update on public.tasks
for each row when (old.status = 'submitted' and new.status <> 'submitted')
execute function app.drop_photo();

-- Those that nobody answered. Takes the home's parent-action lock first, as an answer does before it
-- deletes a photo, so that the two cannot deadlock.
create function app.forget_photos(household_id uuid) returns void language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(forget_photos.household_id::text, 1));
  -- By the real clock, which stamped the rows, whatever time the run is for.
  delete from public.task_photos f using public.tasks t
  where t.id = f.task_id and t.household_id = forget_photos.household_id and f.created_at < now() - interval '14 days';
  if found then
    perform app.touch(forget_photos.household_id);
  end if;
end $$;

-- As in 006, plus the photos.
create or replace function public.run_schedule(p_now timestamptz default now())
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
    -- Apart, so that a home whose schedule fails is still rid of its old photos.
    begin
      perform app.forget_photos(home);
    exception when others then
      raise warning 'forget_photos failed for household %: %', home, sqlerrm;
    end;
  end loop;
end $$;

---------------------------------------------------------------------------- finishing

-- What finishing does, with a photo or without.
create function app.submit(m public.members, task_id uuid, with_photo boolean) returns void
language plpgsql set search_path = '' as $$
declare
  t public.tasks := app.lock_task(m.household_id, submit.task_id);
begin
  if t.assignee_id is distinct from m.id then
    raise exception 'NOT_ALLOWED';
  end if;
  if t.status <> 'claimed' then
    raise exception 'BAD_STATE';
  end if;
  -- As the chore is now, not as it was when the child took it.
  if not with_photo and (select c.needs_photo from public.chores c where c.id = t.chore_id) then
    raise exception 'PHOTO_NEEDED';
  end if;

  update public.tasks set status = 'submitted', submitted_at = now(), note = null where id = t.id;
  perform app.notify(
    array(select x.id from public.members x
          where x.household_id = m.household_id and x.role = 'parent' and x.status = 'active'),
    'approval', 'מחכה לאישור', format('%s: המטלה "%s" מחכה לאישור', m.name, t.name));
  perform app.touch(m.household_id);
end $$;

-- As in 003, through app.submit.
create or replace function public.submit_task(p_task_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_child();
begin
  perform app.submit(m, p_task_id, false);
end $$;

-- The bytes of a JPEG of up to 400,000 bytes, sent as base64.
create function app.read_photo(photo text) returns bytea language plpgsql immutable set search_path = '' as $$
declare
  image bytea;
begin
  -- The length first, so that nothing huge is decoded.
  if photo is null or length(photo) > 533336 then
    raise exception 'BAD_INPUT';
  end if;
  begin
    image := decode(photo, 'base64');
  exception when invalid_parameter_value then
    raise exception 'BAD_INPUT';
  end;
  if length(image) > 400000 or substring(image from 1 for 3) <> '\xffd8ff'::bytea then
    raise exception 'BAD_INPUT';
  end if;
  return image;
end $$;

create function public.submit_with_photo(p_task_id uuid, p_photo text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_child();
  image bytea := app.read_photo(p_photo);
begin
  perform app.submit(m, p_task_id, true);
  insert into public.task_photos (task_id, image) values (p_task_id, image);
end $$;

-- As base64. Null where there is none to see: no such task in the home, or none that waits with a photo.
create function public.get_photo(p_task_id uuid) returns text language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
begin
  return (
    -- encode breaks it into lines.
    select translate(encode(f.image, 'base64'), E'\n', '')
    from public.task_photos f join public.tasks t on t.id = f.task_id
    where t.id = p_task_id and t.household_id = m.household_id and t.status = 'submitted');
end $$;

-- As in 012, plus `p_submitted_at`: which finishing of the task the parent saw. One that was sent back
-- and finished again since then has another photo, and is not approved for the first.
drop function public.approve_task(uuid);
create function public.approve_task(p_task_id uuid, p_submitted_at timestamptz default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  t public.tasks := app.lock_task(m.household_id, p_task_id);
begin
  if t.status <> 'submitted' or t.submitted_at <> p_submitted_at then
    raise exception 'BAD_STATE';
  end if;
  perform app.approve(t);
  perform app.touch(m.household_id);
end $$;

select app.expose(f) from unnest(array['submit_with_photo', 'get_photo', 'approve_task']) f;

---------------------------------------------------------------------------- asking for one

-- As in 012, plus whether the chore needs a photo.
create or replace function app.read_chore(p jsonb) returns public.chores language plpgsql immutable set search_path = '' as $$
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
  -- Null when it is not said, as by the site from before: a chore that is there keeps what it has.
  if p ? 'needsPhoto' then
    if jsonb_typeof(p -> 'needsPhoto') <> 'boolean' then
      raise exception 'BAD_INPUT';
    end if;
    c.needs_photo := p -> 'needsPhoto';
  end if;
  return c;
end $$;

-- As in 012, plus the same.
create or replace function app.create_chore(household_id uuid, c public.chores) returns uuid language plpgsql set search_path = '' as $$
declare
  new_id uuid;
begin
  insert into public.chores (household_id, name, icon, category, personal_value, group_value,
    buyout_price, recurrence, weekdays, request_id, needs_photo)
  values (create_chore.household_id, c.name, c.icon, c.category, c.personal_value, c.group_value,
    c.buyout_price, c.recurrence, c.weekdays, c.request_id, coalesce(c.needs_photo, false))
  returning id into new_id;
  return new_id;
end $$;

-- As in 012, plus the same.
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
      weekdays = c.weekdays, needs_photo = coalesce(c.needs_photo, x.needs_photo),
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

---------------------------------------------------------------------------- state

-- As in 012, plus of each task whether it needs a photo and has one, and of each chore the first.
create or replace function app.state_extra(m public.members) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'tasks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'choreId', t.chore_id, 'name', t.name, 'icon', t.icon, 'category', t.category,
        'personalValue', t.personal_value, 'groupValue', t.group_value, 'buyoutPrice', t.buyout_price,
        'status', t.status, 'assigneeId', t.assignee_id, 'assignedByParent', t.assigned_by_parent,
        'note', t.note, 'submittedAt', t.submitted_at, 'needsPhoto', c.needs_photo,
        'hasPhoto', exists (select from public.task_photos f where f.task_id = t.id)) order by t.created_on, t.name, t.id)
      from public.tasks t join public.chores c on c.id = t.chore_id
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
      'recurrence', c.recurrence, 'weekdays', c.weekdays, 'needsPhoto', c.needs_photo) order by c.category, c.name, c.id)
    from public.chores c
    where c.household_id = m.household_id and not c.archived), '[]'::jsonb)) else '{}'::jsonb end
$$;
