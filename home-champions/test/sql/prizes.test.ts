import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db, type Person, type User } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

const drink = { name: 'משקה ריבר', icon: '🥤', kind: 'personal', price: 10 }
const pizza = { name: 'ערב פיצה', icon: '🍕', kind: 'family', price: 30 }

const save = (u: User, p: object) => u.rpc('save_prize', { p }) as Promise<string>
const buy = (u: User, p_prize_id: string) => u.rpc('buy_prize', { p_prize_id, p_request_id: randomUUID() })
const propose = (u: User, p_prize_id: string) => u.rpc('propose_prize', { p_prize_id, p_request_id: randomUUID() })
const yes = (u: User, p_purchase_id: string) => u.rpc('vote_prize', { p_purchase_id, p_yes: true })
const no = (u: User, p_purchase_id: string) => u.rpc('vote_prize', { p_purchase_id, p_yes: false })
const state = (u: User) => u.rpc('get_state')

const purchases = () => db.sql('select * from public.purchases order by created_at')
const purchase = async () => (await purchases())[0]
const ledger = () => db.sql(
  `select wallet, member_id, amount, kind, week_start from public.ledger where kind <> 'earn' order by created_at`)
const notes = (u: Person) => db.sql(
  'select kind, body from public.notifications where member_id=$1 order by created_at', [u.memberId])
const lastNote = async (u: Person) => (await notes(u)).at(-1)

const coin = (u: Person, amount: number, wallet: 'personal' | 'group' = 'personal') => db.sql(
  `insert into public.ledger (household_id, wallet, member_id, amount, kind)
   select household_id, $3, id, $2, 'earn' from public.members where id=$1`, [u.memberId, amount, wallet])
const personal = async (u: Person) => (await state(u)).balances.personal[u.memberId] as number
const pot = async (u: Person) => (await state(u)).balances.group as number

/** A home with a prize of each kind. The pot holds `group` coins. */
async function setup(group = 40, children = ['נועה', 'איתי', 'מיה'], second = false) {
  const home = await makeHome(db, children, second)
  if (group) await coin(home.kids[0], group, 'group')
  return { ...home, drinkId: await save(home.owner, drink), pizzaId: await save(home.owner, pizza) }
}

/** The same, with a proposal by the first child. */
async function proposed(group = 40, children?: string[]) {
  const home = await setup(group, children)
  await propose(home.kids[0], home.pizzaId)
  return { ...home, id: (await purchase()).id as string }
}

/** Runs one call in a transaction left open, so that others can be made to meet it. */
async function held(u: User, sql: string, params: unknown[]) {
  const c = await db.connect()
  await c.query('begin')
  await c.query('set local role authenticated')
  await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: u.id })])
  await c.query(sql, params)
  return async () => { await c.query('commit'); c.release() }
}
const stillWaiting = (p: Promise<unknown>) =>
  Promise.race([p.then(() => false, () => false), new Promise(r => setTimeout(r, 300, true))])

test('parents manage prizes', async () => {
  const { owner, kids: [a], drinkId, pizzaId } = await setup()
  await save(owner, { ...drink, id: drinkId, name: '  גלידה  ', price: 12 })
  expect((await state(a)).prizes).toEqual(expect.arrayContaining([
    { id: drinkId, name: 'גלידה', icon: '🥤', kind: 'personal', price: 12 }, { id: pizzaId, ...pizza }]))

  await expect(save(owner, { ...drink, id: drinkId, kind: 'family' })).rejects.toThrow('BAD_STATE')
  for (const bad of [{ name: ' ' }, { name: 'א'.repeat(61) }, { icon: '' }, { icon: 'x'.repeat(17) },
    { kind: 'other' }, { kind: null }, { price: 0 }, { price: 100001 }, { price: 1.5 }, { price: '5' }, { id: 'x' }])
    await expect(save(owner, { ...drink, ...bad })).rejects.toThrow('BAD_INPUT')
  await expect(owner.rpc('save_prize', { p: null })).rejects.toThrow('BAD_INPUT')
  await expect(save(a, drink)).rejects.toThrow('NOT_ALLOWED')
  await expect(a.rpc('archive_prize', { p_id: drinkId })).rejects.toThrow('NOT_ALLOWED')

  const other = await makeHome(db, ['דן'])
  await expect(save(other.owner, { ...drink, id: drinkId })).rejects.toThrow('NOT_ALLOWED')
  await expect(other.owner.rpc('archive_prize', { p_id: drinkId })).rejects.toThrow('NOT_ALLOWED')
  await expect(buy(other.kids[0], drinkId)).rejects.toThrow('NOT_ALLOWED')
  await expect(propose(other.kids[0], pizzaId)).rejects.toThrow('NOT_ALLOWED')

  await owner.rpc('archive_prize', { p_id: drinkId })
  expect((await state(a)).prizes).toEqual([{ id: pizzaId, ...pizza }])
  await coin(a, 50)
  await expect(buy(a, drinkId)).rejects.toThrow('BAD_STATE')
  await expect(save(owner, { ...drink, id: drinkId })).rejects.toThrow('BAD_STATE')

  await owner.rpc('parent_lock')
  await expect(save(owner, drink)).rejects.toThrow('PARENT_LOCKED')
})

test('personal purchase deducts at once', async () => {
  const { owner, parent2, kids: [a], drinkId, pizzaId } = await setup(40, ['נועה', 'איתי'], true)
  await coin(a, 25)
  await expect(buy(owner, drinkId)).rejects.toThrow('NOT_ALLOWED')
  await expect(buy(a, pizzaId)).rejects.toThrow('BAD_STATE')
  await expect(propose(a, drinkId)).rejects.toThrow('BAD_STATE')
  await buy(a, drinkId)
  expect(await personal(a)).toBe(15)
  expect(await pot(a)).toBe(40)
  expect(await ledger()).toEqual(
    [{ wallet: 'personal', member_id: a.memberId, amount: -10, kind: 'purchase', week_start: null }])
  expect((await state(a)).purchases).toMatchObject([{ prizeId: drinkId, name: drink.name, icon: drink.icon,
    kind: 'personal', price: 10, requestedBy: a.memberId, status: 'to_give', votes: [] }])
  for (const p of [owner, parent2]) expect(await lastNote(p)).toMatchObject({ kind: 'approval' })
  expect(await lastNote(a)).toMatchObject({ kind: 'good_news', body: expect.stringContaining(drink.name) })
})

test('two parallel purchases cannot overspend', async () => {
  const { kids: [a], drinkId } = await setup()
  await coin(a, 10)
  const r = await Promise.allSettled([buy(a, drinkId), buy(a, drinkId)])
  expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(1)
  expect((r.find(x => x.status === 'rejected') as PromiseRejectedResult).reason.message).toBe('NOT_ENOUGH_COINS')
  expect(await personal(a)).toBe(0)
})

test('family prize needs every child', async () => {
  const { owner, kids: [a, b, c], pizzaId, id } = await proposed()
  for (const k of [b, c]) expect(await lastNote(k)).toMatchObject({ kind: 'approval' })
  expect((await notes(a)).filter(n => n.kind === 'approval')).toEqual([])
  await yes(b, id)
  await yes(b, id)  // saying yes twice changes nothing
  await yes(a, id)
  expect(await pot(a)).toBe(40)
  expect((await state(a)).purchases[0]).toMatchObject({ status: 'proposed', votes: [a.memberId, b.memberId] })

  await yes(c, id)
  expect((await purchase()).status).toBe('to_give')
  expect(await ledger()).toEqual(
    [{ wallet: 'group', member_id: null, amount: -30, kind: 'purchase', week_start: null }])
  expect(await pot(a)).toBe(10)
  expect(await personal(a)).toBe(0)
  for (const k of [a, b, c]) expect(await lastNote(k)).toMatchObject({ kind: 'good_news' })
  expect(await lastNote(owner)).toMatchObject({ kind: 'approval', body: expect.stringContaining(pizza.name) })
  await expect(yes(c, id)).rejects.toThrow('BAD_STATE')
  await expect(no(c, id)).rejects.toThrow('BAD_STATE')
  // the settled proposal no longer blocks another
  await coin(a, 30, 'group')
  await propose(a, pizzaId)
})

test('one no cancels', async () => {
  const { kids: [a, b, c], id } = await proposed()
  await yes(b, id)
  await no(c, id)
  expect((await purchase()).status).toBe('cancelled')
  expect(await pot(a)).toBe(40)
  for (const k of [a, b]) expect(await lastNote(k)).toMatchObject({ kind: 'rejected' })
  expect((await notes(c)).filter(n => n.kind === 'rejected')).toEqual([])
  expect((await state(a)).purchases).toEqual([])
  await expect(yes(a, id)).rejects.toThrow('BAD_STATE')
})

test('pot emptied before the last vote', async () => {
  const { kids: [a, b, c], id } = await proposed()
  await yes(b, id)
  await coin(a, -20, 'group')
  await yes(c, id)
  expect((await purchase()).status).toBe('cancelled')
  expect(await ledger()).toEqual([])
  for (const k of [a, b, c]) expect(await lastNote(k)).toMatchObject({ kind: 'rejected' })
})

test('proposing needs the pot, the right person and no open proposal', async () => {
  const { owner, kids: [a, b], pizzaId } = await setup(29)
  await expect(propose(a, pizzaId)).rejects.toThrow('NOT_ENOUGH_COINS')
  await expect(propose(owner, pizzaId)).rejects.toThrow('NOT_ALLOWED')
  await coin(a, 1, 'group')
  await propose(a, pizzaId)
  await expect(propose(b, pizzaId)).rejects.toThrow('BAD_STATE')
  const { id } = await purchase()
  await expect(yes(owner, id)).rejects.toThrow('NOT_ALLOWED')
  await expect(b.rpc('vote_prize', { p_purchase_id: id, p_yes: null })).rejects.toThrow('BAD_INPUT')
  const other = await makeHome(db, ['דן'])
  await expect(yes(other.kids[0], id)).rejects.toThrow('NOT_ALLOWED')
})

test('two proposals at once open only one', async () => {
  const { kids: [a, b], pizzaId } = await setup()
  const r = await Promise.allSettled([propose(a, pizzaId), propose(b, pizzaId)])
  expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(1)
  expect((r.find(x => x.status === 'rejected') as PromiseRejectedResult).reason.message).toBe('BAD_STATE')
})

test('an only child buys at once', async () => {
  const { kids: [a], pizzaId } = await setup(40, ['נועה'])
  await propose(a, pizzaId)
  expect((await purchase()).status).toBe('to_give')
  expect(await pot(a)).toBe(10)
})

test('removing the last undecided child settles the proposal', async () => {
  const { owner, kids: [a, b, c], id } = await proposed()
  await yes(b, id)
  await owner.rpc('remove_member', { p_member_id: c.memberId })
  expect((await purchase()).status).toBe('to_give')
  expect(await pot(a)).toBe(10)
})

test('the proposal goes on without a proposer who left', async () => {
  const { owner, kids: [a, b, c], id } = await proposed()
  await yes(b, id)
  await owner.rpc('remove_member', { p_member_id: a.memberId })
  expect((await purchase()).status).toBe('proposed')
  expect((await state(b)).purchases[0].votes).toEqual([b.memberId])
  await yes(c, id)
  expect((await purchase()).status).toBe('to_give')
  expect(await pot(b)).toBe(10)
})

test('a child made a parent stops voting, and must vote again on coming back', async () => {
  const { owner, kids: [a, b, c], id } = await proposed()
  await owner.rpc('set_member_role', { p_member_id: a.memberId, p_role: 'parent' })
  await owner.rpc('set_member_role', { p_member_id: a.memberId, p_role: 'child', p_gender: 'male' })
  await yes(b, id)
  await yes(c, id)
  expect((await purchase()).status).toBe('proposed')
  await owner.rpc('set_member_role', { p_member_id: a.memberId, p_role: 'parent' })
  expect((await purchase()).status).toBe('to_give')
})

test('no children left cancels', async () => {
  const { owner, kids: [a, b] } = await proposed(40, ['נועה', 'איתי'])
  await owner.rpc('remove_member', { p_member_id: b.memberId })
  expect((await purchase()).status).toBe('to_give')  // the only child left had said yes

  await coin(a, 40, 'group')
  const second = await save(owner, pizza)
  await db.sql(`insert into public.purchases (household_id, prize_id, name, icon, kind, price, requested_by, status, request_id)
    select household_id, id, name, icon, kind, price, $2, 'proposed', gen_random_uuid() from public.prizes where id=$1`,
    [second, a.memberId])
  await owner.rpc('remove_member', { p_member_id: a.memberId })
  expect((await purchases()).map(p => p.status)).toEqual(['to_give', 'cancelled'])
})

test('a child approved mid-vote must also vote', async () => {
  const { kids: [a, b, c], add, id } = await proposed()
  const late = await add('תום', 'child')
  await yes(b, id)
  await yes(c, id)
  expect((await purchase()).status).toBe('proposed')
  await yes(late, id)
  expect((await purchase()).status).toBe('to_give')
  expect(await pot(a)).toBe(10)
})

test('a final vote waits for an approval in progress', async () => {
  const { owner, kids: [, b, c], join_code, id } = await proposed()
  await yes(b, id)
  const late = await db.member()
  await late.rpc('join_household', { p_code: join_code, p_name: 'תום' })
  const [{ id: lateId }] = await db.sql('select id from public.members where user_id=$1', [late.id])
  const commit = await held(owner, `select public.decide_member($1, true, 'child', 'male')`, [lateId])
  const vote = yes(c, id)
  try { expect(await stillWaiting(vote)).toBe(true) } finally { await commit() }
  await vote
  expect((await purchase()).status).toBe('proposed')
  expect(await ledger()).toEqual([])
})

test('a removal and a vote at once do not deadlock', async () => {
  const { owner, kids: [a, b, c], id } = await proposed()
  const commit = await held(owner, 'select public.remove_member($1)', [c.memberId])
  const vote = yes(b, id)
  try { expect(await stillWaiting(vote)).toBe(true) } finally { await commit() }
  await vote
  expect((await purchase()).status).toBe('to_give')
  expect(await pot(a)).toBe(10)
})

test('mark given', async () => {
  const { owner, kids: [a, b], drinkId, id } = await proposed(40, ['נועה', 'איתי'])
  await expect(owner.rpc('mark_given', { p_purchase_id: id })).rejects.toThrow('BAD_STATE')
  await yes(b, id)
  await coin(a, 10)
  await buy(a, drinkId)
  const mine = (await purchases())[1].id
  await expect(a.rpc('mark_given', { p_purchase_id: id })).rejects.toThrow('NOT_ALLOWED')

  const before = (await notes(b)).length
  await owner.rpc('mark_given', { p_purchase_id: mine })
  expect(await lastNote(a)).toMatchObject({ kind: 'good_news', body: expect.stringContaining(drink.name) })
  expect(await notes(b)).toHaveLength(before)
  await owner.rpc('mark_given', { p_purchase_id: id })
  for (const k of [a, b])
    expect(await lastNote(k)).toMatchObject({ kind: 'good_news', body: expect.stringContaining(pizza.name) })
  await expect(owner.rpc('mark_given', { p_purchase_id: id })).rejects.toThrow('BAD_STATE')
  await expect(owner.rpc('cancel_purchase', { p_purchase_id: id })).rejects.toThrow('BAD_STATE')

  expect((await state(a)).purchases.map((p: any) => p.status)).toEqual(['given', 'given'])
  await db.sql(`update public.purchases set given_at = now() - interval '31 days' where id=$1`, [id])
  expect((await state(a)).purchases.map((p: any) => p.id)).toEqual([mine])
})

test('cancel refunds the wallet that paid', async () => {
  const { owner, kids: [a, b], drinkId, id } = await proposed(40, ['נועה', 'איתי'])
  await yes(b, id)
  await coin(a, 25)
  await buy(a, drinkId)
  const mine = (await purchases())[1].id
  await expect(a.rpc('cancel_purchase', { p_purchase_id: mine })).rejects.toThrow('NOT_ALLOWED')

  await owner.rpc('cancel_purchase', { p_purchase_id: id })
  await owner.rpc('cancel_purchase', { p_purchase_id: mine })
  expect(await pot(a)).toBe(40)
  expect(await personal(a)).toBe(25)
  expect((await ledger()).filter(r => r.kind === 'refund')).toEqual([
    { wallet: 'group', member_id: null, amount: 30, kind: 'refund', week_start: null },
    { wallet: 'personal', member_id: a.memberId, amount: 10, kind: 'refund', week_start: null }])
  for (const p_purchase_id of [id, mine]) {
    await expect(owner.rpc('mark_given', { p_purchase_id })).rejects.toThrow('BAD_STATE')
    await expect(owner.rpc('cancel_purchase', { p_purchase_id })).rejects.toThrow('BAD_STATE')
  }
})

test('a removed buyer is still refunded, and another home cannot touch the purchase', async () => {
  const { owner, kids: [a], drinkId } = await setup()
  await coin(a, 10)
  await buy(a, drinkId)
  const { id } = await purchase()
  const other = await makeHome(db, ['דן'])
  for (const fn of ['mark_given', 'cancel_purchase'])
    await expect(other.owner.rpc(fn, { p_purchase_id: id })).rejects.toThrow('NOT_ALLOWED')
  await owner.rpc('remove_member', { p_member_id: a.memberId })
  await owner.rpc('cancel_purchase', { p_purchase_id: id })
  expect((await ledger()).at(-1)).toMatchObject({ member_id: a.memberId, amount: 10, kind: 'refund' })
})

test('cancelling or archiving an open proposal costs nothing', async () => {
  const { owner, kids: [a], pizzaId, id } = await proposed()
  await owner.rpc('cancel_purchase', { p_purchase_id: id })
  expect((await purchase()).status).toBe('cancelled')
  await propose(a, pizzaId)
  await owner.rpc('archive_prize', { p_id: pizzaId })
  expect((await purchases()).map(p => p.status)).toEqual(['cancelled', 'cancelled'])
  expect(await ledger()).toEqual([])
  await expect(propose(a, pizzaId)).rejects.toThrow('BAD_STATE')
})

test('a purchase keeps the details it was made with', async () => {
  const { owner, kids: [a, b], pizzaId, id } = await proposed(40, ['נועה', 'איתי'])
  await save(owner, { ...pizza, id: pizzaId, name: 'סושי', price: 100 })
  await yes(b, id)
  expect((await state(a)).purchases[0]).toMatchObject({ name: pizza.name, price: 30, status: 'to_give' })
  expect(await pot(a)).toBe(10)
})

test('an undo waits for a spend in progress', async () => {
  const { owner, kids: [a] } = await setup()
  const chore = { name: 'כלים', icon: '🍽️', category: 'מטבח', personalValue: 10, groupValue: 0, recurrence: 'once' }
  const choreId = await owner.rpc('save_chore', { p: chore })
  const [{ id }] = await db.sql('select id from public.tasks where chore_id=$1', [choreId])
  await a.rpc('claim_task', { p_task_id: id })
  await a.rpc('submit_task', { p_task_id: id })
  await owner.rpc('approve_task', { p_task_id: id })

  const spend = await db.connect()
  await spend.query('begin')
  // Not `for update`: that would also stop the undo's ledger insert, through its foreign key, and the
  // test would pass without the explicit lock.
  await spend.query('select from public.members where id=$1 for no key update', [a.memberId])
  const undo = owner.rpc('undo_approval', { p_task_id: id })
  try { expect(await stillWaiting(undo)).toBe(true) }
  finally { await spend.query('commit'); spend.release() }
  await undo
  expect(await personal(a)).toBe(0)
})

test('two last votes at once pay once', async () => {
  const { kids: [a, b, c], id } = await proposed()
  await Promise.all([yes(b, id), yes(c, id)])
  expect((await purchase()).status).toBe('to_give')
  expect(await ledger()).toMatchObject([{ wallet: 'group', amount: -30, kind: 'purchase' }])
  expect(await pot(a)).toBe(10)
})

test('two cancels at once refund once', async () => {
  const { owner, parent2, kids: [a], drinkId } = await setup(40, ['נועה'], true)
  await coin(a, 10)
  await buy(a, drinkId)
  const p_purchase_id = (await purchase()).id
  const r = await Promise.allSettled([owner, parent2].map(p => p.rpc('cancel_purchase', { p_purchase_id })))
  expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(1)
  expect((r.find(x => x.status === 'rejected') as PromiseRejectedResult).reason.message).toBe('BAD_STATE')
  expect((await ledger()).map(l => l.kind)).toEqual(['purchase', 'refund'])
  expect(await personal(a)).toBe(10)
})

test('the new functions and tables are closed to anon', async () => {
  await expect(db.sqlAs('anon', 'select public.buy_prize(gen_random_uuid(), gen_random_uuid())')).rejects.toThrow('permission denied')
  for (const table of ['prizes', 'purchases', 'purchase_votes'])
    for (const role of ['anon', 'authenticated'])
      await expect(db.sqlAs(role, `select * from public.${table}`)).rejects.toThrow('permission denied')
})
