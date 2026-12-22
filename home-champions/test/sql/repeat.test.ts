// An answer can be lost on the way back to the phone, and the person then taps again.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db, type Person, type User } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

const drink = { name: 'משקה ריבר', icon: '🥤', kind: 'personal', price: 10 }
const pizza = { name: 'ערב פיצה', icon: '🍕', kind: 'family', price: 30 }
const chore = { name: 'כלים', icon: '🍽️', category: 'מטבח', personalValue: 10, groupValue: 5, recurrence: 'once' }

const buy = (u: User, p_prize_id: string, p_request_id: string | null) => u.rpc('buy_prize', { p_prize_id, p_request_id })
const propose = (u: User, p_prize_id: string, p_request_id: string | null) => u.rpc('propose_prize', { p_prize_id, p_request_id })
const count = async (table: string) => (await db.sql(`select count(*)::int n from public.${table}`))[0].n as number
const notes = () => count('notifications')
const balances = async (u: Person) => {
  const { balances: b } = await u.rpc('get_state')
  return [b.personal[u.memberId], b.group]
}

async function setup(children: string[]) {
  const home = await makeHome(db, children)
  const [a] = home.kids
  for (const wallet of ['personal', 'group'])
    await db.sql(`insert into public.ledger (household_id, wallet, member_id, amount, kind)
      select household_id, $2, id, 100, 'earn' from public.members where id = $1`, [a.memberId, wallet])
  return { ...home, a, drinkId: await home.owner.rpc('save_prize', { p: drink }),
    pizzaId: await home.owner.rpc('save_prize', { p: pizza }) }
}

test('a repeated purchase charges once and tells the parents once', async () => {
  const { a, drinkId } = await setup(['נועה', 'איתי'])
  const id = randomUUID()
  await buy(a, drinkId, id)
  const told = await notes()
  await buy(a, drinkId, id)
  expect(await balances(a)).toEqual([90, 100])
  expect(await count('purchases')).toBe(1)
  expect(await notes()).toBe(told)
  // Another wish for the same prize is another purchase.
  await buy(a, drinkId, randomUUID())
  expect(await balances(a)).toEqual([80, 100])
  expect(await count('purchases')).toBe(2)
})

test('the same purchase sent many times at once charges once', async () => {
  const { a, drinkId } = await setup(['נועה', 'איתי'])
  const id = randomUUID()
  await Promise.all(Array.from({ length: 6 }, () => buy(a, drinkId, id)))
  expect(await balances(a)).toEqual([90, 100])
  expect(await count('purchases')).toBe(1)
})

test('a repeat is answered as before even if the purchase could not be made now', async () => {
  const { owner, a, drinkId } = await setup(['נועה', 'איתי'])
  const id = randomUUID()
  await buy(a, drinkId, id)
  await owner.rpc('cancel_purchase', { p_purchase_id: (await db.sql('select id from public.purchases'))[0].id })
  await owner.rpc('archive_prize', { p_id: drinkId })
  await buy(a, drinkId, id)
  expect(await balances(a)).toEqual([100, 100])
  expect(await count('purchases')).toBe(1)
})

test('an only child who repeats a proposal pays for it once', async () => {
  const { a, pizzaId } = await setup(['נועה'])
  const id = randomUUID()
  await propose(a, pizzaId, id)
  await propose(a, pizzaId, id)
  expect(await balances(a)).toEqual([100, 70])
  expect(await count('purchases')).toBe(1)
})

test('a repeated proposal that is still open is not an error', async () => {
  const { a, kids: [, b], pizzaId } = await setup(['נועה', 'איתי'])
  const id = randomUUID()
  await propose(a, pizzaId, id)
  await propose(a, pizzaId, id)
  expect(await count('purchases')).toBe(1)
  await expect(propose(b, pizzaId, randomUUID())).rejects.toThrow('BAD_STATE')
})

test('an id belongs to its child and its prize, and is needed', async () => {
  const { a, kids: [, b], drinkId, pizzaId, owner } = await setup(['נועה', 'איתי'])
  await db.sql(`insert into public.ledger (household_id, wallet, member_id, amount, kind)
    select household_id, 'personal', id, 10, 'earn' from public.members where id = $1`, [b.memberId])
  const id = randomUUID()
  await buy(a, drinkId, id)
  await buy(b, drinkId, id)
  expect(await balances(b)).toEqual([0, 100])
  const other = await owner.rpc('save_prize', { p: { ...drink, name: 'גלידה' } })
  await expect(buy(a, other, id)).rejects.toThrow('BAD_INPUT')
  await expect(propose(a, pizzaId, id)).rejects.toThrow('BAD_INPUT')
  await expect(buy(a, drinkId, null)).rejects.toThrow('BAD_INPUT')
  await expect(propose(a, pizzaId, null)).rejects.toThrow('BAD_INPUT')
  expect(await balances(a)).toEqual([90, 100])
})

test('the forms without a request id are gone', async () => {
  expect(await db.sql(`select proname, pronargs from pg_proc
    where proname in ('buy_prize', 'propose_prize') order by proname`))
    .toEqual([{ proname: 'buy_prize', pronargs: 2 }, { proname: 'propose_prize', pronargs: 2 }])
})

for (const [fn, table, item] of [['save_chore', 'chores', chore], ['save_prize', 'prizes', drink]] as const) {
  test(`${fn}: a repeated creation makes one`, async () => {
    const { owner } = await makeHome(db, ['נועה'])
    const requestId = randomUUID()
    const ids = await Promise.all(Array.from({ length: 5 }, () => owner.rpc(fn, { p: { ...item, requestId } })))
    expect(new Set(ids).size).toBe(1)
    expect(await count(table)).toBe(1)
    if (table === 'chores') expect(await count('tasks')).toBe(1)
    // What was corrected in the form before trying again is kept.
    expect(await owner.rpc(fn, { p: { ...item, name: 'תוקן', requestId } })).toBe(ids[0])
    expect(await db.sql(`select name from public.${table}`)).toEqual([{ name: 'תוקן' }])

    await owner.rpc(fn, { p: { ...item, requestId: randomUUID() } })
    await owner.rpc(fn, { p: item })
    expect(await count(table)).toBe(3)
    for (const bad of ['x', 5, {}])
      await expect(owner.rpc(fn, { p: { ...item, requestId: bad } })).rejects.toThrow('BAD_INPUT')
  })

  test(`${fn}: a repeat does not bring back what was removed meanwhile, nor reach another home`, async () => {
    const { owner } = await makeHome(db, [])
    const requestId = randomUUID()
    const id = await owner.rpc(fn, { p: { ...item, requestId } })
    await owner.rpc(fn.replace('save', 'archive'), { p_id: id })
    expect(await owner.rpc(fn, { p: { ...item, requestId } })).toBe(id)
    expect(await db.sql(`select archived from public.${table}`)).toEqual([{ archived: true }])
    const other = await makeHome(db, [])
    expect(await other.owner.rpc(fn, { p: { ...item, requestId } })).not.toBe(id)
  })
}
