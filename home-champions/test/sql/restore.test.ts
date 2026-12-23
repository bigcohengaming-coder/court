// Bringing back someone who was removed: joining again, and being approved, makes the same member
// active again. Who comes back, and with what, is in usernames.test.ts.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db, type Person, type User } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

const state = (u: User) => u.rpc('get_state')
type Home = Awaited<ReturnType<typeof makeHome>>
const ask = (who: Person, { join_code }: Home) => who.rpc('join_household', { p_code: join_code, p_name: 'מי שחוזר' })
const YES = 'select public.decide_member($1, true, $2, $3)'
const remove = (owner: User, who: Person) => owner.rpc('remove_member', { p_member_id: who.memberId })
const approve = ({ owner }: Home, who: Person, p_role = 'child', p_gender: string | null = 'female') =>
  owner.rpc('decide_member', { p_member_id: who.memberId, p_approve: true, p_role, p_gender })
const give = (who: Person, wallet: string, amount: number) => db.sql(`insert into public.ledger
  (household_id, wallet, member_id, amount, kind, week_start)
  select household_id, $2, id, $3, 'earn', app.week_of(now()) from public.members where id = $1`, [who.memberId, wallet, amount])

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

test('coming back works more than once', async () => {
  const home = await makeHome(db, ['נועה'])
  const { owner, kids: [noa] } = home
  await give(noa, 'personal', 7)
  for (let i = 0; i < 2; i++) {
    await remove(owner, noa)
    await ask(noa, home)
    await approve(home, noa)
    expect((await state(noa)).balances.personal[noa.memberId]).toBe(7)
  }
  expect((await db.sql('select count(*)::int n from public.ledger'))[0].n).toBe(1)
})

test('a removed parent comes back as a parent, locked out until the PIN', async () => {
  const home = await makeHome(db, [], true)
  const { owner, parent2 } = home
  await remove(owner, parent2)
  await ask(parent2, home)
  await approve(home, parent2, 'parent', null)
  expect((await state(parent2)).me).toMatchObject({ id: parent2.memberId, role: 'parent', parentUntil: null })
})

test('only the owner sees who was removed, and those who never got in are not among them', async () => {
  const { owner, parent2, kids: [noa, itay], join_code } = await makeHome(db, ['נועה', 'איתי'], true)
  await remove(owner, noa)
  const asker = await db.member()
  await asker.rpc('join_household', { p_code: join_code, p_name: 'זר' })
  const [{ id }] = await db.sql(`select id from public.members where user_id = $1`, [asker.id])
  await owner.rpc('remove_member', { p_member_id: id })

  const seen = async (u: User) => (await state(u)).members.filter((m: any) => m.status === 'removed').map((m: any) => m.name)
  expect(await seen(owner)).toEqual(['נועה'])
  expect(await seen(parent2)).toEqual([])
  expect(await seen(itay)).toEqual([])
})

test('an open family vote waits for a child who came back', async () => {
  const home = await makeHome(db, ['נועה', 'איתי', 'מיה'])
  const { owner, kids: [noa, itay, mia] } = home
  await give(noa, 'group', 100)
  const p_prize_id = await owner.rpc('save_prize', { p: { name: 'פיצה', icon: '🍕', kind: 'family', price: 30 } })
  await remove(owner, mia)
  await noa.rpc('propose_prize', { p_prize_id, p_request_id: randomUUID() })
  await ask(mia, home)
  await approve(home, mia)
  const [{ id: p_purchase_id }] = await db.sql('select id from public.purchases')
  const status = async () => (await db.sql('select status from public.purchases'))[0].status
  await itay.rpc('vote_prize', { p_purchase_id, p_yes: true })
  expect(await status()).toBe('proposed')
  await mia.rpc('vote_prize', { p_purchase_id, p_yes: true })
  expect(await status()).toBe('to_give')
  expect((await state(noa)).balances.group).toBe(70)
})

test('a last vote waits for a return in progress', async () => {
  const home = await makeHome(db, ['נועה', 'איתי', 'מיה'])
  const { owner, kids: [noa, itay, mia] } = home
  await give(noa, 'group', 100)
  const p_prize_id = await owner.rpc('save_prize', { p: { name: 'פיצה', icon: '🍕', kind: 'family', price: 30 } })
  await remove(owner, mia)
  await noa.rpc('propose_prize', { p_prize_id, p_request_id: randomUUID() })
  const [{ id: p_purchase_id }] = await db.sql('select id from public.purchases')
  await ask(mia, home)
  const commit = await held(owner, YES, [mia.memberId, 'child', 'female'])
  const vote = itay.rpc('vote_prize', { p_purchase_id, p_yes: true })
  expect(await stillWaiting(vote)).toBe(true)
  await commit()
  await vote
  expect((await db.sql('select status from public.purchases'))[0].status).toBe('proposed')
})
