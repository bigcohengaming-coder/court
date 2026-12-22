-- Prizes. A child buys a personal prize alone, with personal coins. A family prize is paid from
-- the group wallet, once every active child has said yes to the same proposal.
--
-- A purchase copies its prize's details, so editing a prize never changes one already asked for.
-- Purchases and refunds belong to no week, so they count for no ranking or title.
--
-- A child's prize actions take the home's parent-action lock (002) before any row lock. That makes
-- them take turns with the parents, so a vote cannot miss a child who was just approved, and a
-- removal (household, then purchase rows) cannot deadlock with a vote (purchase, then household).

create table public.prizes (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households on delete cascade,
  name text not null,
  icon text not null,
  kind text not null check (kind in ('personal', 'family')),
  price int not null check (price between 1 and 100000),
  archived boolean not null default false,
  request_id uuid,  -- the phone's, so that a creation sent twice makes one prize
  unique (household_id, request_id)
);
create index prizes_by_household on public.prizes (household_id);

create table public.purchases (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households on delete cascade,
  prize_id uuid not null references public.prizes on delete cascade,
  name text not null,
  icon text not null,
  kind text not null check (kind in ('personal', 'family')),
  price int not null,
  requested_by uuid not null references public.members,
  status text not null check (status in ('proposed', 'to_give', 'given', 'cancelled')),
  created_at timestamptz not null default clock_timestamp(),
  given_at timestamptz,
  request_id uuid not null,  -- the phone's, so that a purchase sent twice is charged once
  unique (requested_by, request_id)
);
create index purchases_by_household on public.purchases (household_id, status);
create unique index purchases_one_proposal_per_prize on public.purchases (prize_id) where status = 'proposed';

-- Yes votes only: a no cancels the proposal.
create table public.purchase_votes (
  purchase_id uuid not null references public.purchases on delete cascade,
  member_id uuid not null references public.members on delete cascade,
  unique (purchase_id, member_id)
);

select app.close_table(t) from unnest(array['prizes', 'purchases', 'purchase_votes']) t;

---------------------------------------------------------------------------- helpers

create function app.active_ids(household_id uuid, role text) returns uuid[]
language sql stable set search_path = '' as $$
  select array(select m.id from public.members m
               where m.household_id = active_ids.household_id and m.role = active_ids.role and m.status = 'active')
$$;

-- The caller as an active child, holding the home's parent-action lock.
create function app.enter_prize_hall() returns public.members language plpgsql set search_path = '' as $$
declare
  m public.members := app.require_child();
begin
  perform pg_advisory_xact_lock(hashtextextended(m.household_id::text, 1));
  -- Read again: a parent may have changed us while we waited.
  return app.require_child();
end $$;

-- The prize, if a child of the household may ask for it now as this kind.
create function app.prize_on_sale(household_id uuid, prize_id uuid, kind text) returns public.prizes
language plpgsql set search_path = '' as $$
declare
  p public.prizes;
begin
  select * into p from public.prizes x
  where x.id = prize_on_sale.prize_id and x.household_id = prize_on_sale.household_id;
  if not found then
    raise exception 'NOT_ALLOWED';
  end if;
  if p.archived or p.kind <> prize_on_sale.kind then
    raise exception 'BAD_STATE';
  end if;
  return p;
end $$;

-- Whether this request was already carried out: its answer was lost, and the child tapped again.
-- The caller holds the home's lock, so of two at once the second finds what the first one did.
create function app.already_requested(m public.members, request_id uuid, prize_id uuid) returns boolean
language plpgsql set search_path = '' as $$
declare
  asked_for uuid;
begin
  if already_requested.request_id is null then
    raise exception 'BAD_INPUT';
  end if;
  select p.prize_id into asked_for from public.purchases p
  where p.requested_by = m.id and p.request_id = already_requested.request_id;
  if asked_for <> already_requested.prize_id then
    raise exception 'BAD_INPUT';
  end if;
  return asked_for is not null;
end $$;

-- Locks and returns a purchase of the given household.
create function app.lock_purchase(household_id uuid, purchase_id uuid) returns public.purchases
language plpgsql set search_path = '' as $$
declare
  p public.purchases;
begin
  select * into p from public.purchases x
  where x.id = lock_purchase.purchase_id and x.household_id = lock_purchase.household_id
  for update;
  if not found then
    raise exception 'NOT_ALLOWED';
  end if;
  return p;
end $$;

---------------------------------------------------------------------------- settling

-- Decides a proposal if it can be decided: when every child who is active right now has said yes,
-- it is paid for, or cancelled if the pot no longer covers it. With no children left it is cancelled.
create function app.settle_proposal(purchase_id uuid) returns void language plpgsql set search_path = '' as $$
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
    perform app.notify(children, 'good_news', 'קנינו!', format('כולם הסכימו: הפרס "%s" שלנו', p.name));
    perform app.notify(app.active_ids(p.household_id, 'parent'), 'approval',
      'פרס מחכה למסירה', format('הפרס המשפחתי "%s" נקנה ומחכה למסירה', p.name));
  else
    update public.purchases set status = 'cancelled' where id = p.id;
    perform app.notify(children, 'rejected', 'ההצעה בוטלה',
      format('אין מספיק 💎 בקופה בשביל "%s"', p.name));
  end if;
end $$;

-- A child who leaves no longer has a say, which may be all that an open proposal was waiting for.
create function app.settle_without_child() returns trigger language plpgsql set search_path = '' as $$
declare
  p uuid;
begin
  delete from public.purchase_votes v using public.purchases x
  where v.member_id = new.id and x.id = v.purchase_id and x.status = 'proposed';

  for p in select x.id from public.purchases x
           where x.household_id = new.household_id and x.status = 'proposed'
           order by x.created_at
  loop
    perform app.settle_proposal(p);
  end loop;
  return null;
end $$;

create trigger settle_without_child after update of role, status on public.members
for each row when (old.role = 'child' and old.status = 'active'
                   and (new.role is distinct from 'child' or new.status <> 'active'))
execute function app.settle_without_child();

---------------------------------------------------------------------------- the parents' prizes

-- Creates a prize, or replaces one when p has an id. A prize never changes kind.
-- A repeated creation is known by its requestId, as in save_chore.
create function public.save_prize(p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  z public.prizes;
  old public.prizes;
begin
  if jsonb_typeof(p) is distinct from 'object' then
    raise exception 'BAD_INPUT';
  end if;
  z.name := app.json_text(p -> 'name', 60);
  z.icon := app.json_text(p -> 'icon', 16);
  z.price := app.json_int(p -> 'price', 1, 100000);
  z.kind := p ->> 'kind';
  if coalesce(z.kind not in ('personal', 'family'), true) then
    raise exception 'BAD_INPUT';
  end if;

  z.id := app.json_uuid(p -> 'id');
  if z.id is null then
    z.request_id := app.json_uuid(p -> 'requestId');
    select * into old from public.prizes x
    where x.household_id = m.household_id and x.request_id = z.request_id;
    if old.archived then
      return old.id;
    end if;
    z.id := old.id;
  end if;

  if z.id is null then
    insert into public.prizes (household_id, name, icon, kind, price, request_id)
    values (m.household_id, z.name, z.icon, z.kind, z.price, z.request_id)
    returning id into z.id;
  else
    select * into old from public.prizes x
    where x.id = z.id and x.household_id = m.household_id
    for update;
    if not found then
      raise exception 'NOT_ALLOWED';
    end if;
    if old.archived or old.kind <> z.kind then
      raise exception 'BAD_STATE';
    end if;
    update public.prizes set name = z.name, icon = z.icon, price = z.price where id = z.id;
  end if;

  perform app.touch(m.household_id);
  return z.id;
end $$;

-- What was already bought is still owed. A proposal still being voted on is dropped.
create function public.archive_prize(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
begin
  update public.prizes set archived = true where id = p_id and household_id = m.household_id;
  if not found then
    raise exception 'NOT_ALLOWED';
  end if;
  update public.purchases set status = 'cancelled' where prize_id = p_id and status = 'proposed';
  perform app.touch(m.household_id);
end $$;

---------------------------------------------------------------------------- the parents' purchases

create function public.mark_given(p_purchase_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  p public.purchases := app.lock_purchase(m.household_id, p_purchase_id);
begin
  if p.status <> 'to_give' then
    raise exception 'BAD_STATE';
  end if;

  update public.purchases set status = 'given', given_at = now() where id = p.id;
  perform app.notify(
    case when p.kind = 'personal' then array[p.requested_by] else app.active_ids(m.household_id, 'child') end,
    'good_news', 'בכיף!', format('הפרס "%s" נמסר', p.name));
  perform app.touch(m.household_id);
end $$;

-- Puts the coins back in the wallet that paid, if any did.
create function public.cancel_purchase(p_purchase_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.require_parent();
  p public.purchases := app.lock_purchase(m.household_id, p_purchase_id);
begin
  if p.status not in ('proposed', 'to_give') then
    raise exception 'BAD_STATE';
  end if;

  perform from public.households where id = m.household_id for update;
  update public.purchases set status = 'cancelled' where id = p.id;
  insert into public.ledger (household_id, wallet, member_id, amount, kind, purchase_id)
  select l.household_id, l.wallet, l.member_id, -l.amount, 'refund', p.id
  from public.ledger l
  where l.household_id = m.household_id and l.purchase_id = p.id and l.kind = 'purchase';
  perform app.touch(m.household_id);
end $$;

---------------------------------------------------------------------------- the children's purchases

-- p_request_id is made by the phone, one for each wish: a repeat of it does nothing more.
create function public.buy_prize(p_prize_id uuid, p_request_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.enter_prize_hall();
  z public.prizes;
  purchase uuid;
begin
  if app.already_requested(m, p_request_id, p_prize_id) then
    return;
  end if;
  z := app.prize_on_sale(m.household_id, p_prize_id, 'personal');
  insert into public.purchases (household_id, prize_id, name, icon, kind, price, requested_by, status, request_id)
  values (m.household_id, z.id, z.name, z.icon, z.kind, z.price, m.id, 'to_give', p_request_id)
  returning id into purchase;
  -- Raises without enough coins, which takes the purchase back with it.
  perform app.spend_personal(m, z.price, 'purchase', null, purchase);

  perform app.notify(app.active_ids(m.household_id, 'parent'), 'approval',
    'פרס מחכה למסירה', format('%s: הפרס "%s" נקנה ומחכה למסירה', m.name, z.name));
  perform app.notify(array[m.id], 'good_news', 'תתחדשו!', format('הפרס "%s" נקנה ומחכה למסירה', z.name));
  perform app.touch(m.household_id);
end $$;

-- Proposing is also the proposer's yes, so an only child buys at once.
create function public.propose_prize(p_prize_id uuid, p_request_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.enter_prize_hall();
  z public.prizes;
  purchase uuid;
begin
  if app.already_requested(m, p_request_id, p_prize_id) then
    return;
  end if;
  z := app.prize_on_sale(m.household_id, p_prize_id, 'family');
  if exists (select from public.purchases where prize_id = z.id and status = 'proposed') then
    raise exception 'BAD_STATE';
  end if;
  if app.balance(m.household_id, 'group', null) < z.price then
    raise exception 'NOT_ENOUGH_COINS';
  end if;

  insert into public.purchases (household_id, prize_id, name, icon, kind, price, requested_by, status, request_id)
  values (m.household_id, z.id, z.name, z.icon, z.kind, z.price, m.id, 'proposed', p_request_id)
  returning id into purchase;
  insert into public.purchase_votes (purchase_id, member_id) values (purchase, m.id);
  perform app.notify(array_remove(app.active_ids(m.household_id, 'child'), m.id), 'approval',
    'הצבעה על פרס משפחתי', format('%s: הצעה לקנות את "%s" תמורת %s 💎', m.name, z.name, z.price));
  perform app.settle_proposal(purchase);
  perform app.touch(m.household_id);
end $$;

create function public.vote_prize(p_purchase_id uuid, p_yes boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.members := app.enter_prize_hall();
  p public.purchases := app.lock_purchase(m.household_id, p_purchase_id);
begin
  if p_yes is null then
    raise exception 'BAD_INPUT';
  end if;
  if p.status <> 'proposed' then
    raise exception 'BAD_STATE';
  end if;

  if p_yes then
    insert into public.purchase_votes (purchase_id, member_id) values (p.id, m.id) on conflict do nothing;
    perform app.settle_proposal(p.id);
  else
    update public.purchases set status = 'cancelled' where id = p.id;
    perform app.notify(array_remove(app.active_ids(m.household_id, 'child'), m.id), 'rejected',
      'ההצעה בוטלה', format('ההצעה לקנות את "%s" לא התקבלה', p.name));
  end if;
  perform app.touch(m.household_id);
end $$;

---------------------------------------------------------------------------- state

-- As in 003, plus the prizes on sale and the purchases that are open or recently given.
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
             or (p.status = 'given' and p.given_at > now() - interval '30 days'))), '[]'::jsonb)
  ) || case when m.role = 'parent' then jsonb_build_object('chores', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'icon', c.icon, 'category', c.category,
      'personalValue', c.personal_value, 'groupValue', c.group_value, 'buyoutPrice', c.buyout_price,
      'recurrence', c.recurrence, 'weekdays', c.weekdays) order by c.category, c.name, c.id)
    from public.chores c
    where c.household_id = m.household_id and not c.archived), '[]'::jsonb)) else '{}'::jsonb end
$$;

select app.expose(f) from unnest(array[
  'save_prize', 'archive_prize', 'mark_given', 'cancel_purchase', 'buy_prize', 'propose_prize', 'vote_prize'
]) f;
