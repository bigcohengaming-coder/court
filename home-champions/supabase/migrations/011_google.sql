-- A user is made with Google, and has an account from then on, before there is a home. The password
-- is set with Supabase itself, so the `account` function makes nobody any more.

-- The name that the person goes by, as they typed it.
alter table public.accounts add column name text;
-- Those from before: the name that a home knows them by, or for want of one the username.
update public.accounts a set name = coalesce(
  (select m.name from public.members m where m.user_id = a.user_id order by m.created_at desc limit 1), a.username);
alter table public.accounts alter column name set not null;

---------------------------------------------------------------------------- the account

-- Safe to repeat after a lost answer. Whoever has an account keeps its username.
--
-- That Google confirmed the user is read from auth.identities. Only Supabase Auth writes there, once
-- the provider has answered, and always as things stand now. The caller can edit user_metadata, and
-- a token, though its app_metadata cannot be edited, says how things stood when it was issued.
create function public.create_account(p_username text, p_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  chosen_username text;
  chosen_name text;
  kept text;
begin
  -- Two calls of one user wait for each other, so a clash below is always with somebody else.
  perform app.lock_caller();
  if not exists (select from auth.identities i where i.user_id = auth.uid() and i.provider = 'google') then
    raise exception 'NOT_ALLOWED';
  end if;
  chosen_username := app.clean_username(p_username);
  chosen_name := app.clean_name(p_name);

  insert into public.accounts (user_id, username, name) values (auth.uid(), chosen_username, chosen_name)
  on conflict (user_id) do update set name = excluded.name
  returning username into kept;
  if kept <> chosen_username then
    raise exception 'BAD_STATE';
  end if;
  return jsonb_build_object('ok', true);
exception when unique_violation then
  raise exception 'USERNAME_TAKEN';
end $$;

---------------------------------------------------------------------------- opening a home

drop function public.create_household(text, text, text, text);

-- As in 010, except that the account is there already. Google confirmed its email, so the home can
-- be recovered.
create function public.create_household(p_name text, p_owner_name text, p_pin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  household_name text;
  owner_name text;
  new_household uuid;
  new_owner uuid;
  code text := app.random_code();
begin
  perform app.require_newcomer();
  if not exists (select from public.accounts where user_id = auth.uid()) then
    raise exception 'NOT_ALLOWED';
  end if;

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

select app.expose(f) from unnest(array['create_account', 'create_household']) f;

---------------------------------------------------------------------------- what made users without Google

drop function public.claim_username(uuid, text), public.begin_create(text);
-- Only its own next call would have cleared these.
delete from public.address_attempts where action = 'create';

---------------------------------------------------------------------------- state

-- As in 010, plus the name of the caller's account.
create or replace function public.get_state() returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.me();
  h public.households;
  is_owner boolean;
  own jsonb := jsonb_build_object('username', null, 'name', null) || coalesce(
    (select jsonb_build_object('username', a.username, 'name', a.name) from public.accounts a where a.user_id = auth.uid()), '{}');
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
