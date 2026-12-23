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

-- New users, by a hash of the network address they were asked for from.
create table public.create_attempts (
  address_hash text not null,
  at timestamptz not null default now()
);
create index create_attempts_by_address on public.create_attempts (address_hash);
create index create_attempts_by_time on public.create_attempts (at);

select app.close_table(t) from unnest(array['accounts', 'sign_in_attempts', 'create_attempts']) t;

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

-- Counts a new user. False when the address has made its twenty in the last hour.
create function public.begin_create(p_address_hash text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_address_hash, 3));
  delete from public.create_attempts where ctid in (
    select ctid from public.create_attempts where at <= now() - interval '1 hour' for update skip locked);
  if (select count(*) >= 20 from public.create_attempts x
      where x.address_hash = p_address_hash and x.at > now() - interval '1 hour') then
    return false;
  end if;
  insert into public.create_attempts (address_hash) values (p_address_hash);
  return true;
end $$;

revoke execute on function public.claim_username(uuid, text), public.username_free(text),
  public.begin_sign_in(text), public.sign_in_ok(text), public.begin_create(text)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_username(uuid, text), public.username_free(text),
  public.begin_sign_in(text), public.sign_in_ok(text), public.begin_create(text)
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
  -- and gender until the owner decides again.
  update public.members set status = 'pending', name = member_name
  where id = (select m.id from public.members m
              where m.household_id = h.id and m.user_id = auth.uid() and m.status in ('removed', 'rejected')
              order by (m.role is not null) desc, m.created_at desc limit 1);
  if not found then
    insert into public.members (household_id, user_id, name, status)
    values (h.id, auth.uid(), member_name, 'pending');
  end if;

  perform app.notify(array[h.owner_member_id], 'approval',
    'בקשת הצטרפות', member_name || ' מחכה לאישור כדי להצטרף לבית');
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
