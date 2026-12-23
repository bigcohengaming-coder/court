// Bringing back someone who was removed: the owner's login code makes the same member active again.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db, type Person, type User } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

const state = (u: User) => u.rpc('get_state')
const code = (owner: User, who: Person) => owner.rpc('create_login_code', { p_member_id: who.memberId }) as Promise<string>
const redeem = (u: User, p_code: string) => u.rpc('redeem_login_code', { p_code })
const remove = (owner: User, who: Person) => owner.rpc('remove_member', { p_member_id: who.memberId })
const member = async (id: string) => (await db.sql('select * from public.members where id = $1', [id]))[0]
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

test('a removed child comes back with the same coins, history, role and gender', async () => {
  const { owner, kids: [noa] } = await makeHome(db, ['נועה', 'איתי'])
  await give(noa, 'personal', 45)
  await remove(owner, noa)
  const [{ n: rows }] = await db.sql('select count(*)::int n from public.ledger')

  const p_code = await code(owner, noa)
  // Until it is redeemed they stay out.
  expect((await state(noa)).me).toEqual({ status: 'removed' })
  expect((await member(noa.memberId)).status).toBe('removed')

  const phone = db.asUser()
  expect(await redeem(phone, p_code)).toEqual({ ok: true })
  const s = await state(phone)
  expect(s.me).toMatchObject({ id: noa.memberId, name: 'נועה', role: 'child', status: 'active' })
  expect(s.balances.personal[noa.memberId]).toBe(45)
  expect(s.rankings.total).toContainEqual({ memberId: noa.memberId, coins: 45 })
  expect((await member(noa.memberId)).gender).toBe('female')
  expect((await db.sql('select count(*)::int n from public.ledger'))[0].n).toBe(rows)
  expect(await redeem(db.asUser(), p_code)).toEqual({ ok: false, reason: 'BAD_CODE' })
})

test('coming back on the same phone works, more than once', async () => {
  const { owner, kids: [noa] } = await makeHome(db, ['נועה'])
  await give(noa, 'personal', 7)
  for (let i = 0; i < 2; i++) {
    await remove(owner, noa)
    expect(await redeem(noa, await code(owner, noa))).toEqual({ ok: true })
    expect((await state(noa)).balances.personal[noa.memberId]).toBe(7)
  }
})

test('two phones redeeming one code at once: one gets in', async () => {
  const { owner, kids: [noa] } = await makeHome(db, ['נועה'])
  await give(noa, 'personal', 7)
  await remove(owner, noa)
  const p_code = await code(owner, noa)
  const r = await Promise.all([redeem(db.asUser(), p_code), redeem(db.asUser(), p_code)])
  expect(r.filter(x => x.ok)).toHaveLength(1)
  expect((await db.sql(`select sum(amount)::int n from public.ledger`))[0].n).toBe(7)
})

test('a removed parent comes back as a parent, locked out until the PIN', async () => {
  const { owner, parent2 } = await makeHome(db, [], true)
  await remove(owner, parent2)
  expect(await redeem(parent2, await code(owner, parent2))).toEqual({ ok: true })
  expect((await state(parent2)).me).toMatchObject({ role: 'parent', parentUntil: null })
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
  await expect(owner.rpc('create_login_code', { p_member_id: id })).rejects.toThrow('BAD_STATE')
  await expect(parent2.rpc('create_login_code', { p_member_id: noa.memberId })).rejects.toThrow('NOT_ALLOWED')
})

test('a phone with a request waiting can redeem, which closes the request', async () => {
  const { owner, kids: [noa], join_code } = await makeHome(db, ['נועה', 'איתי'])
  await give(noa, 'personal', 45)
  await remove(owner, noa)
  const phone = await db.member()
  await phone.rpc('join_household', { p_code: join_code, p_name: 'נועה' })
  const [{ id: request }] = await db.sql(`select id from public.members where status = 'pending'`)
  expect(await redeem(phone, 'AAAAAAAA')).toEqual({ ok: false, reason: 'BAD_CODE' })
  expect((await state(phone)).me).toEqual({ status: 'pending' })

  expect(await redeem(phone, await code(owner, noa))).toEqual({ ok: true })
  expect((await state(phone)).me.id).toBe(noa.memberId)
  expect((await state(owner)).members.filter((m: any) => m.name === 'נועה')).toMatchObject([{ id: noa.memberId, status: 'active' }])
  await expect(owner.rpc('decide_member', { p_member_id: request, p_approve: true, p_role: 'child', p_gender: 'female' }))
    .rejects.toThrow('BAD_STATE')
  expect((await owner.rpc('export_household')).members.map((m: any) => m.name)).toEqual(['אמא', 'נועה', 'איתי'])
})

test('a request in one home and a code for another', async () => {
  const a = await makeHome(db, [])
  const b = await makeHome(db, ['נועה'])
  const phone = await db.member()
  await phone.rpc('join_household', { p_code: a.join_code, p_name: 'נועה' })
  await db.sql('delete from realtime.sent')
  expect(await redeem(phone, await code(b.owner, b.kids[0]))).toEqual({ ok: true })
  expect((await state(phone)).me.id).toBe(b.kids[0].memberId)
  expect((await state(a.owner)).members).toHaveLength(1)
  // Both homes hear of it.
  expect(new Set((await db.sql('select topic from realtime.sent')).map(r => r.topic)).size).toBe(2)
})

test('someone who is in a home cannot redeem a code', async () => {
  const { owner, kids: [noa, itay] } = await makeHome(db, ['נועה', 'איתי'])
  await expect(redeem(itay, await code(owner, noa))).rejects.toThrow('BAD_STATE')
})

test('an approval racing the code leaves one member on the phone', async () => {
  const { owner, kids: [noa], join_code } = await makeHome(db, ['נועה', 'איתי'])
  await remove(owner, noa)
  const phone = await db.member()
  await phone.rpc('join_household', { p_code: join_code, p_name: 'נועה' })
  const [{ id }] = await db.sql(`select id from public.members where status = 'pending'`)
  const p_code = await code(owner, noa)
  await Promise.allSettled([
    owner.rpc('decide_member', { p_member_id: id, p_approve: true, p_role: 'child', p_gender: 'female' }), redeem(phone, p_code)])
  expect(await db.sql(`select 1 from public.members where user_id = $1 and status in ('pending', 'active')`, [phone.id])).toHaveLength(1)
})

test('an open family vote waits for a child who came back', async () => {
  const { owner, kids: [noa, itay, mia] } = await makeHome(db, ['נועה', 'איתי', 'מיה'])
  await give(noa, 'group', 100)
  const p_prize_id = await owner.rpc('save_prize', { p: { name: 'פיצה', icon: '🍕', kind: 'family', price: 30 } })
  await remove(owner, mia)
  await noa.rpc('propose_prize', { p_prize_id, p_request_id: randomUUID() })
  await redeem(mia, await code(owner, mia))
  const [{ id: p_purchase_id }] = await db.sql('select id from public.purchases')
  const status = async () => (await db.sql('select status from public.purchases'))[0].status
  await itay.rpc('vote_prize', { p_purchase_id, p_yes: true })
  expect(await status()).toBe('proposed')
  await mia.rpc('vote_prize', { p_purchase_id, p_yes: true })
  expect(await status()).toBe('to_give')
  expect((await state(noa)).balances.group).toBe(70)
})

test('a last vote waits for a return in progress', async () => {
  const { owner, kids: [noa, itay, mia] } = await makeHome(db, ['נועה', 'איתי', 'מיה'])
  await give(noa, 'group', 100)
  const p_prize_id = await owner.rpc('save_prize', { p: { name: 'פיצה', icon: '🍕', kind: 'family', price: 30 } })
  await remove(owner, mia)
  await noa.rpc('propose_prize', { p_prize_id, p_request_id: randomUUID() })
  const [{ id: p_purchase_id }] = await db.sql('select id from public.purchases')
  const commit = await held(mia, 'select public.redeem_login_code($1)', [await code(owner, mia)])
  const vote = itay.rpc('vote_prize', { p_purchase_id, p_yes: true })
  expect(await stillWaiting(vote)).toBe(true)
  await commit()
  await vote
  expect((await db.sql('select status from public.purchases'))[0].status).toBe('proposed')
})
