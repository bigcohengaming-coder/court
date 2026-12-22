-- Children are boys or girls, so that the app can speak to them and of them correctly.
-- A parent has no gender. Also rewords the notifications that fitted only boys.

alter table public.members add column gender text check (gender in ('male', 'female'));
-- Children approved before this had none. The owner can correct them.
update public.members set gender = 'male' where role = 'child';
alter table public.members add constraint members_gender_of_children
  check ((role is not distinct from 'child') = (gender is not null));

---------------------------------------------------------------------------- the owner's controls

create function app.check_role(role text, gender text) returns void language plpgsql immutable set search_path = '' as $$
begin
  if coalesce(role not in ('child', 'parent'), true)
     or (role = 'child' and coalesce(gender not in ('male', 'female'), true)) then
    raise exception 'BAD_INPUT';
  end if;
end $$;

drop function public.decide_member(uuid, boolean, text);
drop function public.set_member_role(uuid, text);

-- As in 001, plus the gender.
create function public.decide_member(p_member_id uuid, p_approve boolean, p_role text, p_gender text default null)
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
    update public.members set status = 'rejected' where id = target.id;
  end if;
  perform app.touch(owner.household_id);
end $$;

create function public.set_member_role(p_member_id uuid, p_role text, p_gender text default null)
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
  perform app.check_role(p_role, p_gender);

  update public.members set role = p_role, gender = case when p_role = 'child' then p_gender end where id = target.id;
  perform app.touch(owner.household_id);
end $$;

select app.expose(f) from unnest(array['decide_member', 'set_member_role']) f;

---------------------------------------------------------------------------- state

-- As in 002, except that each member also has a gender, and `me` the seconds the parent area stays
-- open, and that the owner also sees who was removed, to be able to bring them back.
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
        'isOwner', x.id = h.owner_member_id) order by x.created_at)
      from public.members x
      where x.household_id = h.id and (x.status = 'active' or (is_owner
        -- Someone removed before being let in has no role, and is not one of these.
        and (x.status = 'pending' or (x.status = 'removed' and x.role is not null)))))
  ) || app.state_extra(m);
end $$;

---------------------------------------------------------------------------- titles

-- The gender a title was won with, for a winner who is no longer a child and so has none.
alter table public.titles add column gender text check (gender in ('male', 'female'));

-- As in 006, with the gender.
create or replace function app.latest_titles(household_id uuid) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'weekStart', r.week_start,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('category', t.category, 'memberId', t.member_id,
                                          'gender', coalesce(m.gender, t.gender))
                       order by t.category nulls first, m.name, m.id)
      from public.titles t join public.members m on m.id = t.member_id
      where t.household_id = r.household_id and t.week_start = r.week_start and m.status = 'active'), '[]'::jsonb))
  from public.week_results r
  where r.household_id = latest_titles.household_id
  order by r.week_start desc
  limit 1
$$;

---------------------------------------------------------------------------- notifications

-- As in 005, reworded.
create or replace function app.settle_proposal(purchase_id uuid) returns void language plpgsql set search_path = '' as $$
declare
  p public.purchases;
  children uuid[];
begin
  select * into p from public.purchases x where x.id = settle_proposal.purchase_id for update;
  if p.status is distinct from 'proposed' then
    return;
  end if;
  perform from public.households h where h.id = p.household_id for update;
  children := app.active_ids(p.household_id, 'child');

  if exists (select from unnest(children) c (id) where not exists (
    select from public.purchase_votes v where v.purchase_id = p.id and v.member_id = c.id)) then
    return;
  end if;

  if cardinality(children) > 0 and app.balance(p.household_id, 'group', null) >= p.price then
    insert into public.ledger (household_id, wallet, amount, kind, purchase_id)
    values (p.household_id, 'group', -p.price, 'purchase', p.id);
    update public.purchases set status = 'to_give' where id = p.id;
    perform app.notify(children, 'good_news', 'קנינו!', format('יש הסכמה מלאה: הפרס "%s" שלנו', p.name));
    perform app.notify(app.active_ids(p.household_id, 'parent'), 'approval',
      'פרס מחכה למסירה', format('הפרס המשפחתי "%s" נקנה ומחכה למסירה', p.name));
  else
    update public.purchases set status = 'cancelled' where id = p.id;
    perform app.notify(children, 'rejected', 'ההצעה בוטלה',
      format('אין מספיק 💎 בקופה בשביל "%s"', p.name));
  end if;
end $$;

-- As in 006, reworded, and keeping each winner's gender.
create or replace function app.announce_titles(h public.households, at_time timestamptz) returns boolean
language plpgsql set search_path = '' as $$
declare
  -- Taking 19 hours off the clock makes a week due at the midnight that starts its Sunday.
  due date := ((at_time at time zone 'Asia/Jerusalem') - interval '19 hours')::date;
  week date := due - extract(dow from due)::int - 7;
begin
  if (week + 7)::timestamp at time zone 'Asia/Jerusalem' <= h.created_at then
    return false;
  end if;
  insert into public.week_results (household_id, week_start) values (h.id, week) on conflict do nothing;
  if not found then
    return false;
  end if;

  insert into public.titles (household_id, week_start, category, member_id, gender)
  select h.id, week, r.category, r.assignee_id, (select m.gender from public.members m where m.id = r.assignee_id)
  from (
    select t.category, t.assignee_id,
      rank() over (partition by t.category order by count(*) desc) as place
    from public.tasks t join public.members m on m.id = t.assignee_id
    where t.household_id = h.id and t.status = 'done' and t.counted_week = week
      and m.status = 'active' and m.role = 'child'
    -- A task always has a category, so the null one is the count over all of them.
    group by grouping sets ((t.category, t.assignee_id), (t.assignee_id))
  ) r
  where r.place = 1;

  if found then
    perform app.notify(
      array(select m.id from public.members m where m.household_id = h.id and m.status = 'active'),
      'titles', 'תארי השבוע', 'התארים השבועיים חולקו, בואו לראות את התארים', 'titles:' || week);
  end if;
  return true;
end $$;

-- As in 006, reworded.
create or replace function app.send_reminders(h public.households, at_time timestamptz) returns void
language plpgsql set search_path = '' as $$
declare
  day date;
begin
  day := app.reminder_day(at_time, h.remind_mine_at);
  if day is not null then
    perform app.notify(
      array(select distinct t.assignee_id from public.tasks t
            join public.members m on m.id = t.assignee_id
            where t.household_id = h.id and t.status = 'claimed' and m.role = 'child'),
      'reminder', 'תזכורת', 'יש לך מטלה שמחכה לסיום', 'mine:' || day);
  end if;

  day := app.reminder_day(at_time, h.remind_open_at);
  if day is not null and exists (select from public.tasks t where t.household_id = h.id and t.status = 'open') then
    perform app.notify(app.active_ids(h.id, 'child'),
      'reminder', 'יש מטלות בלוח', 'יש מטלות פנויות, אפשר לבחור אחת', 'open:' || day);
  end if;
end $$;
