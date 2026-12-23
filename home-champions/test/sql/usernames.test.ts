import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db, type Person, type User } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

const state = (u: User) => u.rpc('get_state')
const claim = (u: User, p_username: string) => db.service('claim_username', { p_user_id: u.id, p_username })
const free = (p_username: string | null) => db.service('username_free', { p_username })
const begin = (p_username: string) => db.service('begin_sign_in', { p_username })
const usernameOf = async (u: User) => (await db.sql('select username from public.accounts where user_id = $1', [u.id]))[0]?.username
const open = (u: User, p_username: string | null, p_pin = '1234') =>
  u.rpc('create_household', { p_name: 'הבית', p_owner_name: 'אמא', p_pin, p_username })
const join = (u: User, p_code: string, p_name = 'נועה') => u.rpc('join_household', { p_code, p_name })
const row = async (id: string) => (await db.sql('select * from public.members where id = $1', [id]))[0]
const give = (who: Person, amount: number) => db.sql(`insert into public.ledger
  (household_id, wallet, member_id, amount, kind, week_start)
  select household_id, 'personal', id, $2, 'earn', app.week_of(now()) from public.members where id = $1`, [who.memberId, amount])
/** Someone with an account at Supabase who has not claimed a name. */
async function unnamed() {
  const u = db.asUser()
  await db.register(u.id)
  return u
}

// ------------------------------------------------------------------------- names

test.each([
  ['Noa', 'noa'], ['  נועה ', 'נועה'], ['\u00a0NOA.K-1_\n', 'noa.k-1_'], ['ｎｏａ１', 'noa1'], ['אב', 'אב'], ['a'.repeat(20), 'a'.repeat(20)],
  ['םןץףך', 'םןץףך']
])('%j is kept as %j', async (typed, kept) => {
  const u = await unnamed()
  expect(await claim(u, typed)).toBe(true)
  expect(await usernameOf(u)).toBe(kept)
  expect(await free(typed)).toBe(false)
  expect(await free(kept)).toBe(false)
  expect((await begin(typed)).userId).toBe(u.id)
})

test.each([null, '', ' ', 'a', ' a ', 'a'.repeat(21), 'no a', 'noa@home', 'noa!', 'é1', 'שׁיר', 'נועה\u200f', 'на', 'noa\nb'])(
  '%j is not a username', async bad => {
    const u = await unnamed()
    await expect(claim(u, bad as string)).rejects.toThrow('BAD_USERNAME')
    await expect(free(bad)).rejects.toThrow('BAD_USERNAME')
    await expect(begin(bad as string)).rejects.toThrow('BAD_USERNAME')
    await expect(open(db.asUser(), bad)).rejects.toThrow('BAD_USERNAME')
  })

test('a username belongs to one user, who may claim it again', async () => {
  const [a, b] = [await unnamed(), await unnamed()]
  expect(await free('noa')).toBe(true)
  expect(await claim(a, 'noa')).toBe(true)
  expect(await claim(a, ' NOA')).toBe(true)
  expect(await claim(b, 'Noa')).toBe(false)
  expect(await usernameOf(b)).toBeUndefined()
  expect(await db.sql('select 1 from public.accounts')).toHaveLength(1)
})

test('of two who claim one username at once, one gets it', async () => {
  for (let i = 0; i < 10; i++) {
    const both = [await unnamed(), await unnamed()]
    const got = await Promise.all(both.map((u, n) => claim(u, n ? `noa${i}` : `NOA${i} `)))
    expect(got.sort()).toEqual([false, true])
  }
})

test('one user claiming a username twice at once is told yes both times', async () => {
  for (let i = 0; i < 10; i++) {
    const u = await unnamed()
    expect(await Promise.all([claim(u, `noa${i}`), claim(u, `noa${i}`)])).toEqual([true, true])
  }
})

test('deleting the user frees the username', async () => {
  const u = await db.member('noa')
  await db.sql('delete from auth.users where id = $1', [u.id])
  expect(await free('noa')).toBe(true)
})

// ------------------------------------------------------------------------- limits

const refused = { allowed: false, userId: null }

test('ten sign-ins that failed close a username for fifteen minutes, whether it exists or not', async () => {
  const noa = await db.member('noa')
  for (const [name, userId] of [['noa', noa.id], ['nobody', null]] as const) {
    for (let i = 0; i < 10; i++) expect(await begin(i % 2 ? name : ` ${name.toUpperCase()}`)).toEqual({ allowed: true, userId })
    expect(await begin(name)).toEqual(refused)
    await db.sql(`update public.sign_in_attempts set at = at - interval '14 minutes'`)
    expect(await begin(name)).toEqual(refused)
    await db.sql(`update public.sign_in_attempts set at = at - interval '2 minutes'`)
    expect(await begin(name)).toEqual({ allowed: true, userId })
  }
})

test('a sign-in that worked clears the count, of that username only', async () => {
  for (const name of ['noa', 'itay']) for (let i = 0; i < 10; i++) await begin(name)
  await db.service('sign_in_ok', { p_username: ' NOA ' })
  expect((await begin('noa')).allowed).toBe(true)
  expect((await begin('itay')).allowed).toBe(false)
})

test('sign-ins sent at once do not outrun the limit', async () => {
  const all = await Promise.all(Array.from({ length: 25 }, () => begin('noa')))
  expect(all.filter(r => r.allowed)).toHaveLength(10)
})

test('an address may make twenty users an hour, also at once', async () => {
  const make = (p_address_hash: string) => db.service('begin_create', { p_address_hash })
  const all = await Promise.all(Array.from({ length: 25 }, () => make('here')))
  expect(all.filter(Boolean)).toHaveLength(20)
  expect(await make('there')).toBe(true)
  await db.sql(`update public.address_attempts set at = at - interval '61 minutes'`)
  expect(await make('there')).toBe(true)
  // What no longer counts is not kept, whoever it was.
  expect(await db.sql('select 1 from public.address_attempts')).toHaveLength(1)
  expect(await make('here')).toBe(true)
})

test.each([['begin_sign_in_from', 30], ['begin_check', 60]])('%s: an address has %i in fifteen minutes, also at once', async (fn, most) => {
  const from = (p_address_hash: string) => db.service(fn, { p_address_hash })
  const all = await Promise.all(Array.from({ length: most + 5 }, () => from('here')))
  expect(all.filter(Boolean)).toHaveLength(most)
  expect(await from('there')).toBe(true)
  // Each kind of call is counted by itself.
  expect(await db.service('begin_create', { p_address_hash: 'here' })).toBe(true)
  await db.sql(`update public.address_attempts set at = at - interval '14 minutes'`)
  expect(await from('here')).toBe(false)
  await db.sql(`update public.address_attempts set at = at - interval '2 minutes'`)
  expect(await from('here')).toBe(true)
  // The hour of begin_create is not over.
  expect(await db.sql(`select 1 from public.address_attempts where action = 'create'`)).toHaveLength(1)
})

test('a sign-in that worked still counts for its address', async () => {
  await db.member('noa')
  for (let i = 0; i < 30; i++) {
    expect(await db.service('begin_sign_in_from', { p_address_hash: 'here' })).toBe(true)
    await begin('noa')
    await db.service('sign_in_ok', { p_username: 'noa' })
  }
  expect(await db.service('begin_sign_in_from', { p_address_hash: 'here' })).toBe(false)
})

// ------------------------------------------------------------------------- opening a home

test('opening a home claims the username, and the state carries it', async () => {
  const u = db.asUser()
  expect(await state(u)).toEqual({ me: null, username: null })
  await open(u, ' Mom ')
  expect(await state(u)).toMatchObject({ username: 'mom', me: { isOwner: true } })
  // The answer was lost, and it is sent again: this is what the app goes on from.
  await expect(open(u, 'mom')).rejects.toThrow('BAD_STATE')
})

test('a taken username opens nothing, and another one then does', async () => {
  await db.member('mom')
  const u = db.asUser()
  await expect(open(u, 'MOM')).rejects.toThrow('USERNAME_TAKEN')
  expect(await db.sql('select 1 from public.households')).toEqual([])
  expect(await state(u)).toEqual({ me: null, username: null })
  await open(u, 'mom2')
  expect((await state(u)).username).toBe('mom2')
})

test('details that are refused leave the username free', async () => {
  await expect(open(db.asUser(), 'mom', '12')).rejects.toThrow('BAD_INPUT')
  expect(await free('mom')).toBe(true)
})

test('only someone with an email account opens a home', async () => {
  const noa = await db.member('noa')
  await expect(open(noa, 'noa')).rejects.toThrow('NOT_ALLOWED')
  for (const claims of [{ is_anonymous: true }, { email: 'x@USER.invalid' }, { email: '' }, { email: null }])
    await expect(open(db.asUser(undefined, claims), 'mom')).rejects.toThrow('NOT_ALLOWED')
})

test('the old way to open a home is gone', async () => {
  expect(await db.sql(`select pronargs from pg_proc where proname = 'create_household'`)).toEqual([{ pronargs: 4 }])
})

// ------------------------------------------------------------------------- joining

test('joining takes a username', async () => {
  const { join_code } = await makeHome(db, [])
  for (const claims of [{}, { is_anonymous: true }])
    await expect(join(db.asUser(undefined, claims), join_code)).rejects.toThrow('NOT_ALLOWED')
  const noa = await db.member('noa')
  expect(await join(noa, join_code)).toEqual({ ok: true })
  expect(await state(noa)).toEqual({ me: { status: 'pending' }, username: 'noa' })
  // Sent again after a lost answer.
  await expect(join(noa, join_code)).rejects.toThrow('BAD_STATE')
})

test('a removed member who joins again is the same member, with coins and history', async () => {
  const { owner, kids: [noa], join_code } = await makeHome(db, ['נועה', 'איתי'])
  await give(noa, 45)
  await owner.rpc('remove_member', { p_member_id: noa.memberId })
  await db.sql('delete from public.notifications')
  expect(await join(noa, join_code, 'נועה כ')).toEqual({ ok: true })
  expect(await state(noa)).toMatchObject({ me: { status: 'pending' } })
  expect((await state(owner)).members.filter((m: any) => m.status === 'pending')).toMatchObject([{ id: noa.memberId, name: 'נועה' }])
  // Under the name that the home knows.
  expect(await db.sql('select member_id, kind, body from public.notifications')).toEqual([
    { member_id: owner.memberId, kind: 'approval', body: 'נועה מחכה לאישור כדי להצטרף לבית' }])
  // Their coins are in the backup meanwhile, and so are they.
  expect((await owner.rpc('export_household')).members).toContainEqual(
    { id: noa.memberId, name: 'נועה', role: 'child', gender: 'female', status: 'pending' })

  await owner.rpc('decide_member', { p_member_id: noa.memberId, p_approve: true, p_role: 'child', p_gender: 'female' })
  const s = await state(noa)
  expect(s.me).toMatchObject({ id: noa.memberId, name: 'נועה', role: 'child', status: 'active' })
  expect(s.balances.personal[noa.memberId]).toBe(45)
  expect(await db.sql('select 1 from public.members where user_id = $1', [noa.id])).toHaveLength(1)
})

test('someone turned down asks again in the same row', async () => {
  const { owner, join_code } = await makeHome(db, [])
  const u = await db.member()
  await join(u, join_code, 'נ')
  const [{ id }] = await db.sql('select id from public.members where user_id = $1', [u.id])
  await owner.rpc('decide_member', { p_member_id: id, p_approve: false, p_role: null })
  expect((await state(u)).me).toEqual({ status: 'rejected' })
  expect(await join(u, join_code)).toEqual({ ok: true })
  // Never having been in, they may still correct the name.
  expect(await db.sql('select id, status, name from public.members where user_id = $1', [u.id])).toEqual([{ id, status: 'pending', name: 'נועה' }])
  expect((await owner.rpc('export_household')).members).toHaveLength(1)
})

test('a former member who is turned down stays a former member, whom the owner still sees', async () => {
  const { owner, kids: [noa], join_code } = await makeHome(db, ['נועה'])
  await owner.rpc('remove_member', { p_member_id: noa.memberId })
  await join(noa, join_code)
  await owner.rpc('decide_member', { p_member_id: noa.memberId, p_approve: false, p_role: null })
  expect(await row(noa.memberId)).toMatchObject({ status: 'removed', role: 'child', gender: 'female' })
  expect((await state(owner)).members).toContainEqual(expect.objectContaining({ id: noa.memberId, status: 'removed' }))
  expect((await owner.rpc('export_household')).members).toHaveLength(2)
})

test('of several old rows in the home, the one with a history comes back', async () => {
  const { owner, kids: [noa], join_code } = await makeHome(db, ['נועה'])
  await owner.rpc('remove_member', { p_member_id: noa.memberId })
  // As joining again worked until now.
  await db.sql(`insert into public.members (household_id, user_id, name, status)
    select household_id, user_id, 'נועה', 'rejected' from public.members where id = $1`, [noa.memberId])
  await join(noa, join_code)
  expect((await row(noa.memberId)).status).toBe('pending')
})

test('a former member of one home joins another as someone new', async () => {
  const a = await makeHome(db, ['נועה'])
  const b = await makeHome(db, [])
  const [noa] = a.kids
  await a.owner.rpc('remove_member', { p_member_id: noa.memberId })
  await join(noa, b.join_code)
  expect((await row(noa.memberId)).status).toBe('removed')
  expect((await state(b.owner)).members).toHaveLength(2)
})

// ------------------------------------------------------------------------- who sees usernames

test('parents see the usernames of the home, and a child only their own', async () => {
  const { owner, parent2, kids: [noa], join_code } = await makeHome(db, ['נועה'], true)
  await join(await db.member('dan'), join_code, 'דן')
  await db.sql('delete from public.accounts where user_id = $1', [parent2.id])
  const names = async (u: User) => Object.fromEntries((await state(u)).members.map((m: any) => [m.name, m.username]))
  const own = { 'אמא': await usernameOf(owner), 'נועה': await usernameOf(noa), 'אבא': null }
  expect(await names(owner)).toEqual({ ...own, 'דן': 'dan' })
  expect(await names(parent2)).toEqual(own)
  expect((await state(parent2)).username).toBeNull()
  const seen = await state(noa)
  expect(seen.username).toBe(own['נועה'])
  for (const m of seen.members) expect(m).not.toHaveProperty('username')
  expect(JSON.stringify(seen)).not.toContain(own['אמא'])
})

// ------------------------------------------------------------------------- a new password

const check = (u: User, p_member_id: string | null) => u.rpc('check_password_reset', { p_member_id })

test('an unlocked parent may set a password for any active member of the home', async () => {
  const { owner, parent2, kids: [noa] } = await makeHome(db, ['נועה'], true)
  expect(await check(owner, noa.memberId)).toBe(noa.id)
  expect(await check(parent2, noa.memberId)).toBe(noa.id)
  // The only way for a parent who forgot, the one who opened the home included.
  expect(await check(parent2, owner.memberId)).toBe(owner.id)
})

test('a child, a locked parent and a parent of another home may not', async () => {
  const { owner, kids: [noa, itay], join_code } = await makeHome(db, ['נועה', 'איתי'])
  const other = await makeHome(db, [])
  await expect(check(noa, itay.memberId)).rejects.toThrow('NOT_ALLOWED')
  await expect(check(noa, noa.memberId)).rejects.toThrow('NOT_ALLOWED')
  await expect(check(other.owner, noa.memberId)).rejects.toThrow('NOT_ALLOWED')
  await expect(check(db.asUser(), noa.memberId)).rejects.toThrow('NOT_ALLOWED')
  const dan = await db.member()
  await join(dan, join_code)
  await expect(check(dan, noa.memberId)).rejects.toThrow('NOT_ALLOWED')
  await owner.rpc('parent_lock')
  await expect(check(owner, noa.memberId)).rejects.toThrow('PARENT_LOCKED')
})

test('a new password ends the notifications on every phone of that user, and on no other', async () => {
  const { owner, kids: [noa] } = await makeHome(db, ['נועה'])
  const on = (u: User, phone: string) =>
    u.rpc('save_push_subscription', { p: { endpoint: `https://push.example/${phone}`, p256dh: 'k', auth: 'a' } })
  await on(noa, 'noa1')
  await on(noa, 'noa2')
  await on(owner, 'mom')
  // Asking whether one may be set changes nothing yet.
  await check(owner, noa.memberId)
  expect(await db.sql('select 1 from public.push_subscriptions')).toHaveLength(3)
  await db.service('password_was_reset', { p_user_id: noa.id })
  expect(await db.sql('select endpoint from public.push_subscriptions')).toEqual([{ endpoint: 'https://push.example/mom' }])
})

test('nor for someone who is waiting, turned down, removed or unknown', async () => {
  const { owner, kids: [noa], join_code } = await makeHome(db, ['נועה'])
  const dan = await db.member()
  await join(dan, join_code)
  const [{ id }] = await db.sql('select id from public.members where user_id = $1', [dan.id])
  await expect(check(owner, id)).rejects.toThrow('NOT_ALLOWED')
  await owner.rpc('decide_member', { p_member_id: id, p_approve: false, p_role: null })
  await expect(check(owner, id)).rejects.toThrow('NOT_ALLOWED')
  await owner.rpc('remove_member', { p_member_id: noa.memberId })
  await expect(check(owner, noa.memberId)).rejects.toThrow('NOT_ALLOWED')
  // Waiting again, with the role they had.
  await join(noa, join_code)
  await expect(check(owner, noa.memberId)).rejects.toThrow('NOT_ALLOWED')
  for (const none of [crypto.randomUUID(), null]) await expect(check(owner, none)).rejects.toThrow('NOT_ALLOWED')
})

test('whoever forgot has used up their tries, so a new password starts the count again', async () => {
  const { owner, kids: [noa] } = await makeHome(db, ['נועה'])
  const name = await usernameOf(noa)
  for (let i = 0; i < 10; i++) await begin(name)
  await check(owner, noa.memberId)
  expect((await begin(name)).allowed).toBe(true)
})

// ------------------------------------------------------------------------- who may call

test('what the account function uses is closed to users', async () => {
  const { owner } = await makeHome(db, [])
  for (const [fn, args, sql] of [
    ['claim_username', { p_user_id: owner.id, p_username: 'x1' }, `'${owner.id}', 'x1'`],
    ['begin_sign_in', { p_username: 'x1' }, `'x1'`],
    ['sign_in_ok', { p_username: 'x1' }, `'x1'`],
    ['begin_create', { p_address_hash: 'x' }, `'x'`],
    ['begin_sign_in_from', { p_address_hash: 'x' }, `'x'`],
    ['begin_check', { p_address_hash: 'x' }, `'x'`],
    ['username_free', { p_username: 'x1' }, `'x1'`],
    ['password_was_reset', { p_user_id: owner.id }, `'${owner.id}'`]
  ] as const) {
    await expect(owner.rpc(fn, args)).rejects.toThrow('permission denied')
    await expect(db.sqlAs('anon', `select public.${fn}(${sql})`)).rejects.toThrow('permission denied')
  }
  await expect(db.sqlAs('anon', `select public.check_password_reset('${owner.memberId}')`)).rejects.toThrow('permission denied')
})
