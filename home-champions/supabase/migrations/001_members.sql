-- Households, members, join approval and login codes.
--
-- Clients never touch tables. They call the functions in `public`, which are the only
-- things opened to `authenticated`. Helpers live in `app`, which is granted to no one.
--
-- Lock order, to prevent deadlocks: task or purchase row, then household row, then member row.

create schema app;
revoke all on schema app from public;

-- Every migration closes its tables and opens its RPCs through these two, because
-- Supabase's default privileges open new objects in `public` to anon and authenticated.
create function app.close_table(name text) returns void language plpgsql set search_path = '' as $$
begin
  execute format('alter table public.%I enable row level security', name);
  execute format('revoke all on table public.%I from public, anon, authenticated', name);
end $$;

create function app.expose(fn_name text) returns void language plpgsql set search_path = '' as $$
declare
  f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_catalog.pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname = fn_name
  loop
    execute format('revoke execute on function %s from public, anon, authenticated, service_role', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  if not found then
    raise exception 'no function public.%', fn_name;
  end if;
end $$;

---------------------------------------------------------------------------- tables

create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  join_code text not null unique,
  owner_member_id uuid,  -- set right after the owner's member row is created
  pin_hash text not null,
  pin_failures int not null default 0,
  pin_blocked_until timestamptz,
  sync_key uuid not null default gen_random_uuid(),
  remind_open_at time not null default '16:00',
  remind_mine_at time not null default '18:00'
);

create table public.members (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households on delete cascade,
  user_id uuid not null,
  name text not null,
  role text check (role in ('child', 'parent')),
  status text not null check (status in ('pending', 'active', 'rejected', 'removed')),
  created_at timestamptz not null default clock_timestamp(),
  check (status <> 'active' or role is not null)
);
create unique index members_one_live_per_user on public.members (user_id) where status in ('pending', 'active');
create index members_by_user on public.members (user_id);
create index members_by_household on public.members (household_id);

alter table public.households
  add foreign key (owner_member_id) references public.members;

create table public.login_codes (
  code_hash text primary key,
  member_id uuid not null references public.members on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz
);

-- Failed join and login codes, for the shared rate limit.
create table public.code_attempts (
  user_id uuid not null,
  at timestamptz not null default now()
);
create index code_attempts_by_user on public.code_attempts (user_id, at);

-- Outbox of push notifications.
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members on delete cascade,
  kind text not null,
  title text not null,
  body text not null,
  dedupe_key text unique,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  attempts int not null default 0
);

create table public.push_subscriptions (
  member_id uuid not null references public.members on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null
);

select app.close_table(t) from unnest(array[
  'households', 'members', 'login_codes', 'code_attempts', 'notifications', 'push_subscriptions'
]) t;

---------------------------------------------------------------------------- who is calling

-- The caller's membership: the live one if there is one, else the latest.
-- All fields are null when the caller has none.
create function app.me() returns public.members language plpgsql stable set search_path = '' as $$
declare
  m public.members;
begin
  select * into m from public.members
  where user_id = auth.uid()
  order by (status in ('pending', 'active')) desc, created_at desc
  limit 1;
  return m;
end $$;

create function app.require_active() returns public.members language plpgsql stable set search_path = '' as $$
declare
  m public.members := app.me();
begin
  if m.status is distinct from 'active' then
    raise exception 'NOT_ALLOWED';
  end if;
  return m;
end $$;

create function app.require_child() returns public.members language plpgsql stable set search_path = '' as $$
declare
  m public.members := app.require_active();
begin
  if m.role <> 'child' then
    raise exception 'NOT_ALLOWED';
  end if;
  return m;
end $$;

create function app.require_parent() returns public.members language plpgsql set search_path = '' as $$
declare
  m public.members := app.require_active();
begin
  if m.role <> 'parent' then
    raise exception 'NOT_ALLOWED';
  end if;
  return m;
end $$;

create function app.require_owner() returns public.members language plpgsql set search_path = '' as $$
declare
  m public.members := app.require_active();
begin
  if not exists (select from public.households h where h.id = m.household_id and h.owner_member_id = m.id) then
    raise exception 'NOT_ALLOWED';
  end if;
  return m;
end $$;

-- Holds a per-user lock to the end of the transaction, so that parallel calls can neither
-- open two memberships nor outrun the attempt limit.
create function app.lock_caller() returns void language plpgsql set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'NOT_ALLOWED';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 0));
end $$;

-- For create and join.
create function app.require_newcomer() returns void language plpgsql set search_path = '' as $$
begin
  perform app.lock_caller();
  if exists (select from public.members where user_id = auth.uid() and status in ('pending', 'active')) then
    raise exception 'BAD_STATE';
  end if;
end $$;

-- Locks and returns a member of the given household, for the owner to act on.
create function app.lock_member(household_id uuid, member_id uuid) returns public.members
language plpgsql set search_path = '' as $$
declare
  m public.members;
begin
  perform from public.households h where h.id = lock_member.household_id for update;
  select * into m from public.members x
  where x.id = lock_member.member_id and x.household_id = lock_member.household_id
  for update;
  if not found then
    raise exception 'NOT_ALLOWED';
  end if;
  return m;
end $$;

---------------------------------------------------------------------------- helpers

-- Tells the household's phones to refetch. The broadcast carries no content.
create function app.touch(household_id uuid) returns void language plpgsql set search_path = '' as $$
begin
  perform realtime.send('{}'::jsonb, 'changed', 'house:' || h.sync_key, false)
  from public.households h where h.id = touch.household_id;
end $$;

-- Queues a notification for each active member listed. With a dedupe key,
-- each member gets it once.
create function app.notify(member_ids uuid[], kind text, title text, body text, dedupe_key text default null)
returns void language sql set search_path = '' as $$
  insert into public.notifications (member_id, kind, title, body, dedupe_key)
  select m.id, notify.kind, notify.title, notify.body, notify.dedupe_key || ':' || m.id
  from public.members m
  where m.id = any (notify.member_ids) and m.status = 'active'
  on conflict do nothing
$$;

create function app.clean_name(name text) returns text language plpgsql immutable set search_path = '' as $$
declare
  trimmed text := regexp_replace(name, '^\s+|\s+$', '', 'g');
begin
  if trimmed is null or char_length(trimmed) not between 1 and 30 then
    raise exception 'BAD_INPUT';
  end if;
  return trimmed;
end $$;

-- Eight characters with no look-alikes. The alphabet has 32, so a random byte maps evenly.
create function app.random_code() returns text language sql volatile set search_path = '' as $$
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', get_byte(r.bytes, i) % 32 + 1, 1), '' order by i)
  from (select extensions.gen_random_bytes(8) as bytes) r, generate_series(0, 7) i
$$;

create function app.normalize_code(code text) returns text language sql immutable set search_path = '' as $$
  select upper(regexp_replace(coalesce(code, ''), '\s', '', 'g'))
$$;

create function app.hash_code(code text) returns text language sql immutable set search_path = '' as $$
  select encode(extensions.digest(code, 'sha256'), 'hex')
$$;

create function app.too_many_attempts() returns boolean language sql volatile set search_path = '' as $$
  select count(*) >= 10 from public.code_attempts
  where user_id = auth.uid() and at > now() - interval '1 hour'
$$;

-- Records a bad code. The caller must then return, not raise, or the record is rolled back.
create function app.bad_code() returns jsonb language plpgsql set search_path = '' as $$
begin
  delete from public.code_attempts where user_id = auth.uid() and at <= now() - interval '1 hour';
  insert into public.code_attempts (user_id) values (auth.uid());
  return jsonb_build_object('ok', false, 'reason', 'BAD_CODE');
end $$;

---------------------------------------------------------------------------- state

-- Later migrations replace this to add their own keys to an active member's state.
create function app.state_extra(m public.members) returns jsonb language sql stable set search_path = '' as $$
  select '{}'::jsonb
$$;

create function public.get_state() returns jsonb language plpgsql security definer set search_path = '' as $$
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
      'isOwner', is_owner, 'parentUntil', null),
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

---------------------------------------------------------------------------- opening and joining

create function public.create_household(p_name text, p_owner_name text, p_pin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  household_name text;
  owner_name text;
  new_household uuid;
  new_owner uuid;
  code text := app.random_code();
begin
  -- The owner must have a real account, so the home can be recovered.
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'NOT_ALLOWED';
  end if;
  perform app.require_newcomer();

  household_name := app.clean_name(p_name);
  owner_name := app.clean_name(p_owner_name);
  if p_pin is null or p_pin !~ '^[0-9]{4,6}$' then
    raise exception 'BAD_INPUT';
  end if;

  insert into public.households (name, join_code, pin_hash)
  values (household_name, code, extensions.crypt(p_pin, extensions.gen_salt('bf')))
  returning id into new_household;

  insert into public.members (household_id, user_id, name, role, status)
  values (new_household, auth.uid(), owner_name, 'parent', 'active')
  returning id into new_owner;

  update public.households set owner_member_id = new_owner where id = new_household;

  perform app.touch(new_household);
  return jsonb_build_object('household_id', new_household, 'join_code', code);
end $$;

create function public.join_household(p_code text, p_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  member_name text;
  h public.households;
begin
  perform app.require_newcomer();
  -- Checked before the code, so that a bad name cannot probe codes without being counted.
  member_name := app.clean_name(p_name);
  if app.too_many_attempts() then
    return jsonb_build_object('ok', false, 'reason', 'TOO_MANY');
  end if;

  select * into h from public.households where join_code = app.normalize_code(p_code) for update;
  if not found then
    return app.bad_code();
  end if;

  insert into public.members (household_id, user_id, name, status)
  values (h.id, auth.uid(), member_name, 'pending');

  perform app.notify(array[h.owner_member_id], 'approval',
    'בקשת הצטרפות', member_name || ' מחכה לאישור כדי להצטרף לבית');
  perform app.touch(h.id);
  return jsonb_build_object('ok', true);
end $$;

---------------------------------------------------------------------------- the owner's controls

create function public.decide_member(p_member_id uuid, p_approve boolean, p_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  owner public.members := app.require_owner();
  target public.members := app.lock_member(owner.household_id, p_member_id);
begin
  if target.status <> 'pending' then
    raise exception 'BAD_STATE';
  end if;
  if p_approve is null or (p_approve and coalesce(p_role not in ('child', 'parent'), true)) then
    raise exception 'BAD_INPUT';
  end if;

  if p_approve then
    update public.members set status = 'active', role = p_role where id = target.id;
    perform app.notify(array[target.id], 'good_news', 'ברוכים הבאים', 'הבקשה אושרה, אפשר להתחיל');
  else
    update public.members set status = 'rejected' where id = target.id;
  end if;
  perform app.touch(owner.household_id);
end $$;

create function public.set_member_role(p_member_id uuid, p_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  owner public.members := app.require_owner();
  target public.members := app.lock_member(owner.household_id, p_member_id);
begin
  if target.id = owner.id then
    raise exception 'NOT_ALLOWED';
  end if;
  if target.status <> 'active' then
    raise exception 'BAD_STATE';
  end if;
  if coalesce(p_role not in ('child', 'parent'), true) then
    raise exception 'BAD_INPUT';
  end if;

  update public.members set role = p_role where id = target.id;
  perform app.touch(owner.household_id);
end $$;

create function public.remove_member(p_member_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  owner public.members := app.require_owner();
  target public.members := app.lock_member(owner.household_id, p_member_id);
begin
  if target.id = owner.id then
    raise exception 'NOT_ALLOWED';
  end if;
  if target.status not in ('pending', 'active') then
    raise exception 'BAD_STATE';
  end if;

  -- The row stays, so that history keeps its names.
  update public.members set status = 'removed' where id = target.id;
  delete from public.login_codes where member_id = target.id;
  delete from public.push_subscriptions where member_id = target.id;
  perform app.touch(owner.household_id);
end $$;

create function public.rotate_join_code()
returns text language plpgsql security definer set search_path = '' as $$
declare
  owner public.members := app.require_owner();
  code text := app.random_code();
begin
  update public.households set join_code = code where id = owner.household_id;
  perform app.touch(owner.household_id);
  return code;
end $$;

---------------------------------------------------------------------------- changing phones

-- A one-time code, good for an hour, that moves a member to whoever redeems it. For a member who
-- was removed it is also the way back: they stay removed until it is redeemed.
create function public.create_login_code(p_member_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  owner public.members := app.require_owner();
  target public.members := app.lock_member(owner.household_id, p_member_id);
  code text := app.random_code();
begin
  -- The owner signs in with their own account. A code would let someone else become the owner.
  if target.id = owner.id then
    raise exception 'NOT_ALLOWED';
  end if;
  -- Someone removed before being let in has no role, and nothing to come back to.
  if target.status not in ('active', 'removed') or target.role is null then
    raise exception 'BAD_STATE';
  end if;

  delete from public.login_codes where member_id = target.id;
  insert into public.login_codes (code_hash, member_id, expires_at)
  values (app.hash_code(code), target.id, now() + interval '1 hour');
  perform app.touch(owner.household_id);
  return code;
end $$;

-- The member arrives as they were: same coins, history, role and gender. A join request that was
-- waiting on this phone is closed, since the person is in.
create function public.redeem_login_code(p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  hash text := app.hash_code(app.normalize_code(p_code));
  target public.members;
  request public.members;
  home uuid;
begin
  perform app.lock_caller();
  request := app.me();
  if request.status = 'active' then
    raise exception 'BAD_STATE';
  end if;
  if app.too_many_attempts() then
    return jsonb_build_object('ok', false, 'reason', 'TOO_MANY');
  end if;

  select m.* into target
  from public.login_codes c join public.members m on m.id = c.member_id
  where c.code_hash = hash;
  if not found then
    return app.bad_code();
  end if;

  -- The homes' parent-action locks (002), before any row: a child who comes back has a say in an
  -- open family vote, which the last vote must not miss. In order, as run_schedule takes them.
  for home in
    select x.id from public.households x
    where x.id = target.household_id or (request.status = 'pending' and x.id = request.household_id)
    order by x.id
  loop
    perform pg_advisory_xact_lock(hashtextextended(home::text, 1));
  end loop;
  if request.status = 'pending' then
    request := app.lock_member(request.household_id, request.id);
    -- Approved while we waited.
    if request.status = 'active' then
      raise exception 'BAD_STATE';
    end if;
  end if;
  target := app.lock_member(target.household_id, target.id);

  -- Spent only now that the locks are held, so two redeemers cannot both win.
  update public.login_codes set used_at = now()
  where code_hash = hash and used_at is null and expires_at > now();
  if not found or target.status not in ('active', 'removed') then
    return app.bad_code();
  end if;

  if request.status = 'pending' then
    update public.members set status = 'removed' where id = request.id;
    perform app.touch(request.household_id);
  end if;
  update public.members set user_id = auth.uid(), status = 'active' where id = target.id;
  -- The old phone stops getting this member's notifications.
  delete from public.push_subscriptions where member_id = target.id;
  perform app.touch(target.household_id);
  return jsonb_build_object('ok', true);
end $$;

select app.expose(f) from unnest(array[
  'get_state', 'create_household', 'join_household', 'decide_member', 'set_member_role',
  'remove_member', 'rotate_join_code', 'create_login_code', 'redeem_login_code'
]) f;
