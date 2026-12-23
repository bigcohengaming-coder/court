-- Everyone has a username and a password. The `account` function (supabase/functions/account)
-- makes the users, signs them in and sets new passwords; what it may do is decided here.
--
-- A member's user is made with a random address at user.invalid, a domain that cannot exist.
-- The parent who opens a home has a confirmed email of their own.

create table public.accounts (
  -- Deleting the user frees the username.
  user_id uuid primary key references auth.users on delete cascade,
  username text not null unique,
  created_at timestamptz not null default now()
);

-- Sign-ins that are under way or failed, by username, whether there is one like it or not.
create table public.sign_in_attempts (
  username text not null,
  at timestamptz not null default now()
);
create index sign_in_attempts_by_username on public.sign_in_attempts (username);
create index sign_in_attempts_by_time on public.sign_in_attempts (at);

-- Calls to the function, by what they ask for and a hash of the network address they come from.
create table public.address_attempts (
  action text not null,
  address_hash text not null,
  at timestamptz not null default now()
);
create index address_attempts_by_address on public.address_attempts (action, address_hash);
create index address_attempts_by_time on public.address_attempts (action, at);

select app.close_table(t) from unnest(array['accounts', 'sign_in_attempts', 'address_attempts']) t;

---------------------------------------------------------------------------- usernames

create function app.clean_username(username text) returns text language plpgsql immutable set search_path = '' as $$
declare
  cleaned text := regexp_replace(lower(normalize(username, NFKC)), '^\s+|\s+$', '', 'g');
begin
  if cleaned is null or cleaned !~ '^[a-z0-9א-ת._-]{2,20}$' then
    raise exception 'BAD_USERNAME';
  end if;
  return cleaned;
end $$;

-- False when another user has it. True again for the user who has it already.
create function public.claim_username(p_user_id uuid, p_username text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  cleaned text := app.clean_username(p_username);
begin
  insert into public.accounts (user_id, username) values (p_user_id, cleaned)
  on conflict (user_id) do update set username = excluded.username;
  return true;
exception when unique_violation then
  -- Two claims by one user at once can end up here too.
  return exists (select from public.accounts a where a.user_id = p_user_id and a.username = cleaned);
end $$;

create function public.username_free(p_username text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  cleaned text := app.clean_username(p_username);
begin
  return not exists (select from public.accounts a where a.username = cleaned);
end $$;

---------------------------------------------------------------------------- limits

-- Counts a sign-in as failed before the password is tried, so that parallel guesses cannot outrun
-- the limit; sign_in_ok takes it back. Says who the username belongs to, if to anyone.
create function public.begin_sign_in(p_username text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cleaned text := app.clean_username(p_username);
begin
  perform pg_advisory_xact_lock(hashtextextended(cleaned, 2));
  -- Everyone's old ones: a username that nobody has is never cleared by a sign-in.
  delete from public.sign_in_attempts where ctid in (
    select ctid from public.sign_in_attempts where at <= now() - interval '15 minutes' for update skip locked);
  if (select count(*) >= 10 from public.sign_in_attempts x
      where x.username = cleaned and x.at > now() - interval '15 minutes') then
    return jsonb_build_object('allowed', false, 'userId', null);
  end if;
  insert into public.sign_in_attempts (username) values (cleaned);
  return jsonb_build_object('allowed', true,
    'userId', (select a.user_id from public.accounts a where a.username = cleaned));
end $$;

create function public.sign_in_ok(p_username text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.sign_in_attempts where username = app.clean_username(p_username);
end $$;

-- Counts a call. False when the address has made its share of them within the time.
create function app.count_call(action text, address_hash text, most int, within interval)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(count_call.action || ' ' || count_call.address_hash, 3));
  delete from public.address_attempts where ctid in (
    select x.ctid from public.address_attempts x
    where x.action = count_call.action and x.at <= now() - count_call.within for update skip locked);
  if (select count(*) >= count_call.most from public.address_attempts x
      where x.action = count_call.action and x.address_hash = count_call.address_hash
        and x.at > now() - count_call.within) then
    return false;
  end if;
  insert into public.address_attempts (action, address_hash) values (count_call.action, count_call.address_hash);
  return true;
end $$;

-- A new user.
create function public.begin_create(p_address_hash text)
returns boolean language sql security definer set search_path = '' as $$
  select app.count_call('create', p_address_hash, 20, interval '1 hour')
$$;

-- A sign-in, whether it works or not: all of them reach Supabase from the function, and share one
-- limit there. A family behind one router fits.
create function public.begin_sign_in_from(p_address_hash text)
returns boolean language sql security definer set search_path = '' as $$
  select app.count_call('sign_in', p_address_hash, 30, interval '15 minutes')
$$;

-- A question whether a username is free.
create function public.begin_check(p_address_hash text)
returns boolean language sql security definer set search_path = '' as $$
  select app.count_call('check', p_address_hash, 60, interval '15 minutes')
$$;

revoke execute on function public.claim_username(uuid, text), public.username_free(text),
  public.begin_sign_in(text), public.sign_in_ok(text), public.begin_create(text),
  public.begin_sign_in_from(text), public.begin_check(text)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_username(uuid, text), public.username_free(text),
  public.begin_sign_in(text), public.sign_in_ok(text), public.begin_create(text),
  public.begin_sign_in_from(text), public.begin_check(text)
  to service_role;

---------------------------------------------------------------------------- opening and joining

drop function public.create_household(text, text, text);

-- As in 001, plus the username, which the opening parent claims together with the home.
create function public.create_household(p_name text, p_owner_name text, p_pin text, p_username text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  household_name text;
  owner_name text;
  new_household uuid;
  new_owner uuid;
  code text := app.random_code();
  email text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  -- The owner must have an email of their own, so the home can be recovered.
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) or email = '' or email like '%@user.invalid' then
    raise exception 'NOT_ALLOWED';
  end if;
  perform app.require_newcomer();

  household_name := app.clean_name(p_name);
  owner_name := app.clean_name(p_owner_name);
  if p_pin is null or p_pin !~ '^[0-9]{4,6}$' then
    raise exception 'BAD_INPUT';
  end if;
  if not public.claim_username(auth.uid(), p_username) then
    raise exception 'USERNAME_TAKEN';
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

-- As in 001, except that it takes a username, and that whoever was in this home, or asked to be,
-- waits in the row they had. So someone who left comes back with their coins and history.
create or replace function public.join_household(p_code text, p_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  member_name text;
  known_as text;
  h public.households;
begin
  perform app.require_newcomer();
  if not exists (select from public.accounts where user_id = auth.uid()) then
    raise exception 'NOT_ALLOWED';
  end if;
  -- Checked before the code, so that a bad name cannot probe codes without being counted.
  member_name := app.clean_name(p_name);
  if app.too_many_attempts() then
    return jsonb_build_object('ok', false, 'reason', 'TOO_MANY');
  end if;

  select * into h from public.households where join_code = app.normalize_code(p_code) for update;
  if not found then
    return app.bad_code();
  end if;

  -- Of several old rows, one that was let in, which is the one with a history. It keeps its role
  -- and gender until the owner decides again, and the name that the home knows.
  update public.members set status = 'pending', name = case when role is null then member_name else name end
  where id = (select m.id from public.members m
              where m.household_id = h.id and m.user_id = auth.uid() and m.status in ('removed', 'rejected')
              order by (m.role is not null) desc, m.created_at desc limit 1)
  returning name into known_as;
  if not found then
    insert into public.members (household_id, user_id, name, status)
    values (h.id, auth.uid(), member_name, 'pending')
    returning name into known_as;
  end if;

  perform app.notify(array[h.owner_member_id], 'approval',
    'בקשת הצטרפות', known_as || ' מחכה לאישור כדי להצטרף לבית');
  perform app.touch(h.id);
  return jsonb_build_object('ok', true);
end $$;

-- As in 007, except that a former member who is turned down is a former member again: 'rejected'
-- is for those who never got in, whom neither the owner's list nor the backup shows.
create or replace function public.decide_member(p_member_id uuid, p_approve boolean, p_role text, p_gender text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  owner public.members := app.require_owner();
  target public.members := app.lock_member(owner.household_id, p_member_id);
begin
  if target.status <> 'pending' then
    raise exception 'BAD_STATE';
  end if;
  if p_approve is null then
    raise exception 'BAD_INPUT';
  end if;
  if p_approve then
    perform app.check_role(p_role, p_gender);
  end if;

  if p_approve then
    update public.members set status = 'active', role = p_role,
      gender = case when p_role = 'child' then p_gender end where id = target.id;
    perform app.notify(array[target.id], 'good_news', 'ברוכים הבאים', 'הבקשה אושרה, אפשר להתחיל');
  else
    update public.members set status = case when role is null then 'rejected' else 'removed' end where id = target.id;
  end if;
  perform app.touch(owner.household_id);
end $$;

---------------------------------------------------------------------------- login codes, which end here

-- Whoever changes phones signs in, and whoever was removed joins again.
drop function public.create_login_code(uuid), public.redeem_login_code(text), app.hash_code(text);

-- As in 001, without the login codes.
create or replace function public.remove_member(p_member_id uuid)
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
  delete from public.push_subscriptions where member_id = target.id;
  perform app.touch(owner.household_id);
end $$;

drop table public.login_codes;

---------------------------------------------------------------------------- a new password

-- Whether the caller may set a new password for that member, and for which user.
create function public.check_password_reset(p_member_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  parent public.members := app.require_parent();
  target uuid;
begin
  select m.user_id into target from public.members m
  where m.id = p_member_id and m.household_id = parent.household_id and m.status = 'active';
  if not found then
    raise exception 'NOT_ALLOWED';
  end if;
  -- Whoever forgot has been guessing, and the new password should work at once.
  delete from public.sign_in_attempts
  where username = (select a.username from public.accounts a where a.user_id = target);
  return target;
end $$;

select app.expose(f) from unnest(array['create_household', 'check_password_reset']) f;

-- Supabase signs the user out everywhere at a new password. A phone that is signed out would go on
-- getting the notifications, and it may be a lost one. Whoever signs in again is saved again.
create function public.password_was_reset(p_user_id uuid)
returns void language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions s using public.members m
  where m.id = s.member_id and m.user_id = p_user_id
$$;
revoke execute on function public.password_was_reset(uuid) from public, anon, authenticated, service_role;
grant execute on function public.password_was_reset(uuid) to service_role;

---------------------------------------------------------------------------- state

-- As in 007, plus usernames: the caller's own, and to a parent every member's.
create or replace function public.get_state() returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.me();
  h public.households;
  is_owner boolean;
  own jsonb := jsonb_build_object('username', (select a.username from public.accounts a where a.user_id = auth.uid()));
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
        'id', x.id, 'name', x.name, 'role', x.role, 'gender', x.gender, 'status', x.status,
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

-- As in 008, except that a former member who waits to come back stays in it, as their coins do.
-- Only those who were never let in have no role.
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
