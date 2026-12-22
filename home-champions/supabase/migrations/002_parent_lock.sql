-- The parent area: a PIN opens it for ten minutes of inactivity.
--
-- Parent actions in one home run one at a time, behind an advisory lock that is taken before
-- any row lock. So a parent holding their own session row cannot deadlock with one who is
-- demoting them or ending their session.

create table public.parent_sessions (
  user_id uuid primary key,
  expires_at timestamptz not null
);
select app.close_table('parent_sessions');

-- Demoting, removing or moving a member to another user ends their session, so that
-- it cannot come back to life if they are later made a parent again.
create function app.end_parent_session() returns trigger language plpgsql set search_path = '' as $$
begin
  delete from public.parent_sessions where user_id = old.user_id;
  return null;
end $$;

create trigger end_parent_session after update of role, status, user_id on public.members
for each row when (new.role is distinct from 'parent' or new.status <> 'active' or new.user_id <> old.user_id)
execute function app.end_parent_session();

-- The caller as an active parent, holding the home's parent-action lock.
create function app.enter_parent_area() returns public.members language plpgsql set search_path = '' as $$
declare
  m public.members := app.require_active();
begin
  if m.role <> 'parent' then
    raise exception 'NOT_ALLOWED';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(m.household_id::text, 1));
  -- Read again: another parent may have changed us while we waited.
  m := app.require_active();
  if m.role <> 'parent' then
    raise exception 'NOT_ALLOWED';
  end if;
  return m;
end $$;

-- For every parent action: an active parent with a live session, which this extends.
create or replace function app.require_parent() returns public.members language plpgsql set search_path = '' as $$
declare
  m public.members := app.enter_parent_area();
begin
  update public.parent_sessions set expires_at = now() + interval '10 minutes'
  where user_id = auth.uid() and expires_at > now();
  if not found then
    raise exception 'PARENT_LOCKED';
  end if;
  return m;
end $$;

create or replace function app.require_owner() returns public.members language plpgsql set search_path = '' as $$
declare
  m public.members := app.require_active();
begin
  if not exists (select from public.households h where h.id = m.household_id and h.owner_member_id = m.id) then
    raise exception 'NOT_ALLOWED';
  end if;
  return app.require_parent();
end $$;

---------------------------------------------------------------------------- unlocking

-- Returns instead of raising on a wrong PIN, so that the count survives.
create function public.parent_unlock(p_pin text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.enter_parent_area();
  h public.households;
begin
  -- The row lock makes parallel guesses take turns.
  select * into h from public.households where id = m.household_id for update;
  if h.pin_blocked_until > now() then
    return jsonb_build_object('ok', false, 'reason', 'BLOCKED');
  end if;

  if extensions.crypt(p_pin, h.pin_hash) is distinct from h.pin_hash then
    update public.households set
      pin_failures = case when pin_failures >= 4 then 0 else pin_failures + 1 end,
      pin_blocked_until = case when pin_failures >= 4 then now() + interval '5 minutes' end
    where id = h.id;
    return jsonb_build_object('ok', false, 'reason', 'BAD_PIN');
  end if;

  update public.households set pin_failures = 0, pin_blocked_until = null where id = h.id;
  insert into public.parent_sessions (user_id, expires_at)
  values (auth.uid(), now() + interval '10 minutes')
  on conflict (user_id) do update set expires_at = excluded.expires_at;
  perform app.touch(h.id);
  return jsonb_build_object('ok', true);
end $$;

create function public.parent_lock() returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.enter_parent_area();
begin
  delete from public.parent_sessions where user_id = auth.uid();
  perform app.touch(m.household_id);
end $$;

---------------------------------------------------------------------------- settings

create function public.change_pin(p_new_pin text) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
begin
  if p_new_pin is null or p_new_pin !~ '^[0-9]{4,6}$' then
    raise exception 'BAD_INPUT';
  end if;

  update public.households set
    pin_hash = extensions.crypt(p_new_pin, extensions.gen_salt('bf')),
    pin_failures = 0, pin_blocked_until = null
  where id = m.household_id;
  -- Active members only: someone who left may by now have a session in another home.
  delete from public.parent_sessions where user_id <> auth.uid() and user_id in (
    select x.user_id from public.members x where x.household_id = m.household_id and x.status = 'active');
  perform app.touch(m.household_id);
end $$;

create function public.update_settings(p_name text, p_remind_open_at time, p_remind_mine_at time)
returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  household_name text := app.clean_name(p_name);
begin
  if p_remind_open_at is null or p_remind_mine_at is null then
    raise exception 'BAD_INPUT';
  end if;

  update public.households set
    name = household_name, remind_open_at = p_remind_open_at, remind_mine_at = p_remind_mine_at
  where id = m.household_id;
  perform app.touch(m.household_id);
end $$;

---------------------------------------------------------------------------- state

-- As in 001, except that `me.parentUntil` is now the live session's expiry. Reading does not extend it.
create or replace function public.get_state() returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.me();
  h public.households;
  is_owner boolean;
begin
  if m.id is null then
    return jsonb_build_object('me', null);
  end if;
  if m.status <> 'active' then
    return jsonb_build_object('me', jsonb_build_object('status', m.status));
  end if;

  select * into h from public.households where id = m.household_id;
  is_owner := h.owner_member_id = m.id;

  return jsonb_build_object(
    'me', jsonb_build_object(
      'id', m.id, 'name', m.name, 'role', m.role, 'status', m.status,
      'isOwner', is_owner, 'parentUntil', (
        select s.expires_at from public.parent_sessions s
        where s.user_id = m.user_id and s.expires_at > now() and m.role = 'parent')),
    'household', jsonb_build_object(
      'id', h.id, 'name', h.name, 'syncKey', h.sync_key,
      'remindOpenAt', to_char(h.remind_open_at, 'HH24:MI'),
      'remindMineAt', to_char(h.remind_mine_at, 'HH24:MI'))
      || case when is_owner then jsonb_build_object('joinCode', h.join_code) else '{}'::jsonb end,
    'members', (
      select jsonb_agg(jsonb_build_object(
        'id', x.id, 'name', x.name, 'role', x.role, 'status', x.status,
        'isOwner', x.id = h.owner_member_id) order by x.created_at)
      from public.members x
      where x.household_id = h.id and (x.status = 'active' or (is_owner and x.status = 'pending')))
  ) || app.state_extra(m);
end $$;

select app.expose(f) from unnest(array['parent_unlock', 'parent_lock', 'change_pin', 'update_settings']) f;
