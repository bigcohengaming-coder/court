// Accounts: made only by those whom Google confirmed, and needed to open a home or join one.
import { readdirSync, readFileSync } from 'node:fs'
import { join as path } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db, type User } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

const make = (u: User, p_username: string | null, p_name: string | null = 'נועה') => u.rpc('create_account', { p_username, p_name })
const state = (u: User) => u.rpc('get_state')
const open = (u: User, p_pin = '1234') => u.rpc('create_household', { p_name: 'הבית', p_owner_name: 'אמא', p_pin })
const accounts = () => db.sql('select user_id, username, name from public.accounts')
const OK = { ok: true }

// ------------------------------------------------------------------------- who may have one

test('whoever Google confirmed makes an account, and the state carries it', async () => {
  const u = await db.googleUser()
  expect(await state(u)).toEqual({ me: null, username: null, name: null })
  expect(await make(u, ' Noa ', '  נועה כהן ')).toEqual(OK)
  expect(await state(u)).toEqual({ me: null, username: 'noa', name: 'נועה כהן' })
})

test('nobody else does, whatever their token says', async () => {
  const byEmail = db.asUser()
  await db.identify(byEmail.id, 'email')
  // Another provider, should one ever be turned on.
  const other = db.asUser()
  await db.identify(other.id, 'github')
  const google = { app_metadata: { provider: 'google', providers: ['google'] }, user_metadata: { provider: 'google', iss: 'https://accounts.google.com' } }
  for (const u of [byEmail, other, db.asUser(), db.asUser(undefined, { is_anonymous: true, email: '' }),
    db.asUser(byEmail.id, google), db.asUser(undefined, google)])
    await expect(make(u, 'noa')).rejects.toThrow('NOT_ALLOWED')
  expect(await accounts()).toEqual([])
})

test('somebody else being confirmed by Google helps nobody', async () => {
  await db.googleUser()
  await expect(make(db.asUser(), 'noa')).rejects.toThrow('NOT_ALLOWED')
})

test('an email user who connects Google may, with the token from before', async () => {
  const u = db.asUser()
  await db.identify(u.id, 'email')
  await expect(make(u, 'noa')).rejects.toThrow('NOT_ALLOWED')
  await db.identify(u.id, 'google')
  expect(await make(u, 'noa')).toEqual(OK)
})

test('the signed out cannot call it, nor anyone read Google\'s part', async () => {
  await expect(db.sqlAs('anon', `select public.create_account('noa', 'x')`)).rejects.toThrow('permission denied')
  for (const role of ['anon', 'authenticated']) for (const table of ['auth.identities', 'public.accounts'])
    await expect(db.sqlAs(role, `select * from ${table}`)).rejects.toThrow('permission denied')
})

// ------------------------------------------------------------------------- one username, one user

test('the same again succeeds, with the name as it was typed last', async () => {
  const u = await db.googleUser()
  await make(u, 'noa', 'נעה')
  expect(await make(u, ' NOA', 'נועה')).toEqual(OK)
  expect(await accounts()).toEqual([{ user_id: u.id, username: 'noa', name: 'נועה' }])
})

test('a username is not changed, not even to a taken one', async () => {
  await db.member('dan')
  const u = await db.member('noa', 'נועה')
  for (const other of ['noa2', 'dan']) await expect(make(u, other, 'x')).rejects.toThrow('BAD_STATE')
  expect(await state(u)).toMatchObject({ username: 'noa', name: 'נועה' })
})

test('somebody else\'s username is taken, and another then does', async () => {
  await db.member('noa')
  const u = await db.googleUser()
  await expect(make(u, 'Noa ')).rejects.toThrow('USERNAME_TAKEN')
  expect((await state(u)).username).toBeNull()
  expect(await make(u, 'noa2')).toEqual(OK)
})

test('of two who take one username at once, one gets it and the other is told', async () => {
  for (let i = 0; i < 10; i++) {
    const both = [await db.googleUser(), await db.googleUser()]
    const got = await Promise.allSettled(both.map((u, n) => make(u, n ? `noa${i}` : `NOA${i} `)))
    expect(got.map(r => r.status === 'fulfilled' ? r.value : r.reason.message)
      .sort((a, b) => typeof a === 'string' ? 1 : -1)).toEqual([OK, 'USERNAME_TAKEN'])
  }
})

test('one user who sends the same twice at once is told yes both times', async () => {
  for (let i = 0; i < 10; i++) {
    const u = await db.googleUser()
    expect(await Promise.all([make(u, `noa${i}`), make(u, `noa${i}`)])).toEqual([OK, OK])
  }
})

test('details that are refused take nothing', async () => {
  const u = await db.googleUser()
  for (const name of [null, '', '  ', 'א'.repeat(31)]) await expect(make(u, 'noa', name)).rejects.toThrow('BAD_INPUT')
  await expect(make(u, '!')).rejects.toThrow('BAD_USERNAME')
  expect(await accounts()).toEqual([])
})

// ------------------------------------------------------------------------- opening and joining

test('opening a home takes an account, and no username', async () => {
  for (const u of [await db.googleUser(), db.asUser(), db.asUser(undefined, { is_anonymous: true, email: '' })])
    await expect(open(u)).rejects.toThrow('NOT_ALLOWED')
  const mom = await db.member('mom', 'אמא')
  await expect(open(mom, '12')).rejects.toThrow('BAD_INPUT')
  expect((await open(mom)).join_code).toMatch(/^[A-Z2-9]{8}$/)
  expect(await state(mom)).toMatchObject({ username: 'mom', name: 'אמא', me: { isOwner: true } })
  // The answer was lost, and it is sent again: this is what the app goes on from.
  await expect(open(mom)).rejects.toThrow('BAD_STATE')
  expect(await db.sql('select 1 from public.households')).toHaveLength(1)
})

test('so does joining one', async () => {
  const { join_code } = await makeHome(db, [])
  const args = { p_code: join_code, p_name: 'נועה' }
  const u = await db.googleUser()
  await expect(u.rpc('join_household', args)).rejects.toThrow('NOT_ALLOWED')
  await make(u, 'noa')
  expect(await u.rpc('join_household', args)).toEqual(OK)
  expect(await state(u)).toEqual({ me: { status: 'pending' }, username: 'noa', name: 'נועה' })
})

// ------------------------------------------------------------------------- what is gone

test('the ways to make users without Google are gone, and the old way to open a home', async () => {
  expect(await db.sql(`select proname, pronargs from pg_proc where pronamespace = 'public'::regnamespace
    and proname in ('claim_username', 'begin_create', 'create_household')`)).toEqual([{ proname: 'create_household', pronargs: 3 }])
})

test('011 goes over a database that is in use since 010', async () => {
  const migrations = path(import.meta.dirname, '../../supabase/migrations')
  const files = readdirSync(migrations).filter(f => f.endsWith('.sql')).sort()
  const run = (f: string) => db.sql(readFileSync(path(migrations, f), 'utf8'))
  // Back to 010, in the database of this test.
  await db.sql(`drop schema public cascade; drop schema app cascade; create schema public;
    grant usage on schema public to anon, authenticated, service_role`)
  for (const f of files.filter(f => f < '011')) await run(f)
  const [mom, dan] = [db.asUser(), db.asUser()]
  await mom.rpc('create_household', { p_name: 'הבית', p_owner_name: 'אמא', p_pin: '1234', p_username: 'mom' })
  await db.register(dan.id)
  await db.service('claim_username', { p_user_id: dan.id, p_username: 'dan' })
  await db.service('begin_create', { p_address_hash: 'x' })
  await db.service('begin_check', { p_address_hash: 'x' })

  await run('011_google.sql')
  expect(await state(mom)).toMatchObject({ username: 'mom', name: 'אמא', me: { isOwner: true } })
  // With no home to take a name from, the username is one.
  expect(await state(dan)).toEqual({ me: null, username: 'dan', name: 'dan' })
  expect(await db.sql('select action from public.address_attempts')).toEqual([{ action: 'check' }])
})
