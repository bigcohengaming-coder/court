import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db, type User } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

const unlock = (u: User, pin = '1234') => u.rpc('parent_unlock', { p_pin: pin })
const settings = { p_name: 'בית חדש', p_remind_open_at: '15:00', p_remind_mine_at: '19:30' }
const rename = (u: User) => u.rpc('update_settings', settings)
const parentUntil = async (u: User) => (await u.rpc('get_state')).me.parentUntil
const expire = () => db.sql(`update public.parent_sessions set expires_at = now() - interval '1 second'`)
const minutesLeft = async (u: User) => (await db.sql(
  `select round(extract(epoch from expires_at - now()) / 60)::int m from public.parent_sessions where user_id = $1`, [u.id]))[0].m

test('unlocks for ten minutes of inactivity', async () => {
  const { owner } = await makeHome(db, [])
  expect(await minutesLeft(owner)).toBe(10)
  await db.sql(`update public.parent_sessions set expires_at = now() + interval '2 minutes'`)
  await rename(owner)
  expect(await minutesLeft(owner)).toBe(10)
  await expire()
  await expect(rename(owner)).rejects.toThrow('PARENT_LOCKED')
})

test('state shows the live session and reading it does not extend it', async () => {
  const { owner, kids } = await makeHome(db, ['נועה'])
  await db.sql(`update public.parent_sessions set expires_at = now() + interval '2 minutes'`)
  const [{ expires_at }] = await db.sql('select expires_at from public.parent_sessions')
  expect(Date.parse(await parentUntil(owner))).toBe(expires_at.getTime())
  expect(await minutesLeft(owner)).toBe(2)
  expect(await parentUntil(kids[0])).toBeNull()
  await expire()
  expect(await parentUntil(owner)).toBeNull()
})

test('locking ends the session, and locking twice is harmless', async () => {
  const { owner } = await makeHome(db, [])
  await owner.rpc('parent_lock')
  await owner.rpc('parent_lock')
  expect(await parentUntil(owner)).toBeNull()
  await expect(rename(owner)).rejects.toThrow('PARENT_LOCKED')
})

test('every owner control needs the parent area open', async () => {
  const { owner, kids } = await makeHome(db, ['נועה'])
  const p_member_id = kids[0].memberId
  await owner.rpc('parent_lock')
  for (const [fn, args] of [
    ['decide_member', { p_member_id, p_approve: true, p_role: 'child' }],
    ['set_member_role', { p_member_id, p_role: 'parent' }],
    ['remove_member', { p_member_id }],
    ['rotate_join_code', {}],
    ['create_login_code', { p_member_id }],
    ['change_pin', { p_new_pin: '9999' }]
  ] as const)
    await expect(owner.rpc(fn, args), fn).rejects.toThrow('PARENT_LOCKED')
})

test('five wrong PINs block for five minutes', async () => {
  const { owner } = await makeHome(db, [])
  await owner.rpc('parent_lock')
  for (let i = 0; i < 5; i++) expect(await unlock(owner, '0000')).toEqual({ ok: false, reason: 'BAD_PIN' })
  expect(await unlock(owner)).toEqual({ ok: false, reason: 'BLOCKED' })
  const [h] = await db.sql(`select pin_failures, round(extract(epoch from pin_blocked_until - now()) / 60)::int mins from public.households`)
  expect(h).toEqual({ pin_failures: 0, mins: 5 })
  await db.sql(`update public.households set pin_blocked_until = now() - interval '1 second'`)
  expect(await unlock(owner)).toEqual({ ok: true })
})

test('the two parents share one count, and a right PIN resets it', async () => {
  const { owner, parent2 } = await makeHome(db, [], true)
  for (let i = 0; i < 4; i++) await unlock(owner, '0000')
  expect(await unlock(parent2)).toEqual({ ok: true })
  for (let i = 0; i < 4; i++) await unlock(owner, '0000')
  expect(await unlock(parent2, '0000')).toEqual({ ok: false, reason: 'BAD_PIN' })
  expect(await unlock(owner)).toEqual({ ok: false, reason: 'BLOCKED' })
})

test('parallel guesses cannot outrun the limit', async () => {
  const { owner } = await makeHome(db, [])
  const results = await Promise.all(Array.from({ length: 10 }, () => unlock(owner, '0000')))
  expect(results.filter(r => r.reason === 'BAD_PIN')).toHaveLength(5)
  expect(results.filter(r => r.reason === 'BLOCKED')).toHaveLength(5)
})

test('a child with the right PIN is refused', async () => {
  const { kids } = await makeHome(db, ['נועה'])
  await expect(unlock(kids[0])).rejects.toThrow('NOT_ALLOWED')
  await expect(rename(kids[0])).rejects.toThrow('NOT_ALLOWED')
  await expect(kids[0].rpc('parent_lock')).rejects.toThrow('NOT_ALLOWED')
  await expect(unlock(db.asUser())).rejects.toThrow('NOT_ALLOWED')
})

test('a parent who is not the owner is refused before being asked to unlock', async () => {
  const { parent2 } = await makeHome(db, [], true)
  await parent2.rpc('parent_lock')
  await expect(parent2.rpc('rotate_join_code')).rejects.toThrow('NOT_ALLOWED')
})

const sessions = async () => (await db.sql('select user_id from public.parent_sessions')).map(r => r.user_id)

test('a demoted parent loses access at once', async () => {
  const { owner, parent2 } = await makeHome(db, [], true)
  await owner.rpc('set_member_role', { p_member_id: parent2.memberId, p_role: 'child', p_gender: 'male' })
  await expect(rename(parent2)).rejects.toThrow('NOT_ALLOWED')
  expect(await sessions()).toEqual([owner.id])
  await owner.rpc('set_member_role', { p_member_id: parent2.memberId, p_role: 'parent' })
  await expect(rename(parent2)).rejects.toThrow('PARENT_LOCKED')
})

test('removing a parent ends their session', async () => {
  const { owner, parent2 } = await makeHome(db, [], true)
  await owner.rpc('remove_member', { p_member_id: parent2.memberId })
  expect(await sessions()).toEqual([owner.id])
})

test('moving a parent to another phone ends the old session', async () => {
  const { owner, parent2 } = await makeHome(db, [], true)
  const p_code = await owner.rpc('create_login_code', { p_member_id: parent2.memberId })
  const phone = db.asUser()
  await phone.rpc('redeem_login_code', { p_code })
  expect(await sessions()).toEqual([owner.id])
  await expect(rename(phone)).rejects.toThrow('PARENT_LOCKED')
})

test('a new PIN replaces the old one and locks out the other parent', async () => {
  const { owner, parent2 } = await makeHome(db, [], true)
  const other = await makeHome(db, [])
  await owner.rpc('change_pin', { p_new_pin: '987654' })
  expect((await sessions()).sort()).toEqual([owner.id, other.owner.id].sort())
  await expect(rename(parent2)).rejects.toThrow('PARENT_LOCKED')
  expect(await unlock(parent2)).toEqual({ ok: false, reason: 'BAD_PIN' })
  expect(await unlock(parent2, '987654')).toEqual({ ok: true })
  for (const p_new_pin of ['123', '1234567', '12a4', null])
    await expect(owner.rpc('change_pin', { p_new_pin })).rejects.toThrow('BAD_INPUT')
})

test('parents update the home settings', async () => {
  const { parent2 } = await makeHome(db, [], true)
  await parent2.rpc('update_settings', { ...settings, p_name: ' בית חדש ' })
  expect((await parent2.rpc('get_state')).household).toMatchObject(
    { name: 'בית חדש', remindOpenAt: '15:00', remindMineAt: '19:30' })
  for (const bad of [{ p_name: ' ' }, { p_name: 'א'.repeat(31) }, { p_name: null }, { p_remind_open_at: null }, { p_remind_mine_at: null }])
    await expect(parent2.rpc('update_settings', { ...settings, ...bad })).rejects.toThrow('BAD_INPUT')
})
