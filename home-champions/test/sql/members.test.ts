import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

test('creates a household with its opener as owner and parent', async () => {
  const u = db.asUser()
  const { join_code } = await u.rpc('create_household', { p_name: ' בית כהן ', p_owner_name: 'אמא', p_pin: '1234', p_username: 'mom' })
  expect(join_code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/)
  const s = await u.rpc('get_state')
  expect(s.me).toMatchObject({ name: 'אמא', role: 'parent', status: 'active', isOwner: true })
  expect(s.household).toMatchObject({ name: 'בית כהן', joinCode: join_code })
})

test('an anonymous user cannot open a household', async () => {
  const u = db.asUser(undefined, { is_anonymous: true })
  await expect(u.rpc('create_household', { p_name: 'א', p_owner_name: 'ב', p_pin: '1234', p_username: 'mom' })).rejects.toThrow('NOT_ALLOWED')
})

test.each([['', 'אמא', '1234'], ['בית', ' ', '1234'], ['בית', 'אמא', '123'], ['בית', 'אמא', '12a4'], ['בית', 'א'.repeat(31), '1234']])(
  'refuses bad details %#', async (n, o, p) => {
    await expect(db.asUser().rpc('create_household', { p_name: n, p_owner_name: o, p_pin: p, p_username: 'mom' })).rejects.toThrow('BAD_INPUT')
  })

test('nobody without a household sees anything', async () => {
  expect(await db.asUser().rpc('get_state')).toEqual({ me: null, username: null })
})

test('pending member sees nothing, and the code works typed in lower case', async () => {
  const { join_code } = await makeHome(db, [])
  const u = await db.member()
  expect(await u.rpc('join_household', { p_code: ` ${join_code.toLowerCase()} `, p_name: 'נועה' })).toEqual({ ok: true })
  expect(await u.rpc('get_state')).toMatchObject({ me: { status: 'pending' } })
})

test('only the owner decides', async () => {
  const { owner, parent2, join_code } = await makeHome(db, [], true)
  const u = await db.member()
  await u.rpc('join_household', { p_code: join_code, p_name: 'נועה' })
  const id = (await owner.rpc('get_state')).members.find((m: any) => m.status === 'pending').id
  expect((await parent2.rpc('get_state')).members.some((m: any) => m.status === 'pending')).toBe(false)
  await expect(parent2.rpc('decide_member', { p_member_id: id, p_approve: true, p_role: 'child' })).rejects.toThrow('NOT_ALLOWED')
  await expect(owner.rpc('decide_member', { p_member_id: id, p_approve: true, p_role: 'boss' })).rejects.toThrow('BAD_INPUT')
  await owner.rpc('decide_member', { p_member_id: id, p_approve: true, p_role: 'child', p_gender: 'female' })
  expect((await u.rpc('get_state')).me).toMatchObject({ status: 'active', role: 'child', isOwner: false })
})

test('a rejected person sees nothing and may ask again', async () => {
  const { owner, join_code } = await makeHome(db, [])
  const u = await db.member()
  await u.rpc('join_household', { p_code: join_code, p_name: 'זר' })
  const id = (await owner.rpc('get_state')).members.find((m: any) => m.status === 'pending').id
  await owner.rpc('decide_member', { p_member_id: id, p_approve: false, p_role: null })
  expect(await u.rpc('get_state')).toMatchObject({ me: { status: 'rejected' } })
  expect(await u.rpc('join_household', { p_code: join_code, p_name: 'נועה' })).toEqual({ ok: true })
  expect(await u.rpc('get_state')).toMatchObject({ me: { status: 'pending' } })
})

test('someone already in a home cannot join or open another', async () => {
  const { owner, kids, join_code } = await makeHome(db, ['נועה'])
  await expect(kids[0].rpc('join_household', { p_code: join_code, p_name: 'שוב' })).rejects.toThrow('BAD_STATE')
  await expect(owner.rpc('create_household', { p_name: 'א', p_owner_name: 'ב', p_pin: '1234', p_username: 'mom' })).rejects.toThrow('BAD_STATE')
})

test('bad join codes are limited', async () => {
  const { join_code } = await makeHome(db, [])
  const u = await db.member()
  for (let i = 0; i < 10; i++)
    expect(await u.rpc('join_household', { p_code: 'AAAAAAAA', p_name: 'x' })).toEqual({ ok: false, reason: 'BAD_CODE' })
  expect(await u.rpc('join_household', { p_code: join_code, p_name: 'x' })).toEqual({ ok: false, reason: 'TOO_MANY' })
})

test('login code moves a member to a new user, once', async () => {
  const { owner, kids } = await makeHome(db, ['נועה'])
  const code = await owner.rpc('create_login_code', { p_member_id: kids[0].memberId })
  const phone = db.asUser()
  expect(await phone.rpc('redeem_login_code', { p_code: code })).toEqual({ ok: true })
  expect((await phone.rpc('get_state')).me.id).toBe(kids[0].memberId)
  expect(await kids[0].rpc('get_state')).toMatchObject({ me: null })
  expect(await db.asUser().rpc('redeem_login_code', { p_code: code })).toEqual({ ok: false, reason: 'BAD_CODE' })
})

test('login code expires after an hour', async () => {
  const { owner, kids } = await makeHome(db, ['נועה'])
  const code = await owner.rpc('create_login_code', { p_member_id: kids[0].memberId })
  const [{ mins }] = await db.sql(`select round(extract(epoch from expires_at-now())/60)::int mins from public.login_codes`)
  expect(mins).toBe(60)
  await db.sql(`update public.login_codes set expires_at = now() - interval '1 second'`)
  expect(await db.asUser().rpc('redeem_login_code', { p_code: code })).toEqual({ ok: false, reason: 'BAD_CODE' })
})

test('households are isolated', async () => {
  const a = await makeHome(db, ['נועה'])
  const b = await makeHome(db, ['דן'])
  await expect(a.owner.rpc('remove_member', { p_member_id: b.kids[0].memberId })).rejects.toThrow('NOT_ALLOWED')
  await expect(a.owner.rpc('create_login_code', { p_member_id: b.kids[0].memberId })).rejects.toThrow('NOT_ALLOWED')
  expect((await a.owner.rpc('get_state')).members.map((m: any) => m.name).sort()).toEqual(['אמא', 'נועה'].sort())
})

test('tables and private functions are closed', async () => {
  const tables = await db.sql(`select tablename from pg_tables where schemaname='public'`)
  expect(tables.length).toBeGreaterThan(3)
  for (const role of ['anon', 'authenticated'])
    for (const { tablename } of tables)
      await expect(db.sqlAs(role, `select * from public.${tablename}`), tablename).rejects.toThrow('permission denied')
  const open = await db.sql(`select proname from pg_proc where pronamespace='public'::regnamespace and has_function_privilege('anon', oid, 'execute')`)
  expect(open).toEqual([])
  await expect(db.sqlAs('authenticated', `select app.me()`)).rejects.toThrow('permission denied')
})

test('the owner cannot be removed or demoted', async () => {
  const { owner } = await makeHome(db, [])
  await expect(owner.rpc('remove_member', { p_member_id: owner.memberId })).rejects.toThrow('NOT_ALLOWED')
  await expect(owner.rpc('set_member_role', { p_member_id: owner.memberId, p_role: 'child' })).rejects.toThrow('NOT_ALLOWED')
})

test('a removed member loses access and rotating the code retires the old one', async () => {
  const { owner, kids, join_code } = await makeHome(db, ['נועה'])
  await owner.rpc('remove_member', { p_member_id: kids[0].memberId })
  expect(await kids[0].rpc('get_state')).toMatchObject({ me: { status: 'removed' } })
  const next = await owner.rpc('rotate_join_code')
  expect(next).not.toBe(join_code)
  expect(await (await db.member()).rpc('join_household', { p_code: join_code, p_name: 'x' })).toEqual({ ok: false, reason: 'BAD_CODE' })
})

test('changes are announced without any content', async () => {
  const { owner } = await makeHome(db, [])
  const { syncKey } = (await owner.rpc('get_state')).household
  await db.sql('delete from realtime.sent')
  await owner.rpc('rotate_join_code')
  expect(await db.sql('select * from realtime.sent')).toEqual([{ payload: {}, event: 'changed', topic: `house:${syncKey}`, private: false }])
})

test('the owner changes a role', async () => {
  const { owner, kids } = await makeHome(db, ['נועה'])
  await owner.rpc('set_member_role', { p_member_id: kids[0].memberId, p_role: 'parent' })
  expect((await kids[0].rpc('get_state')).me.role).toBe('parent')
  await expect(owner.rpc('set_member_role', { p_member_id: kids[0].memberId, p_role: null })).rejects.toThrow('BAD_INPUT')
})

test('join and login codes share one attempt limit', async () => {
  const u = await db.member()
  for (let i = 0; i < 5; i++) {
    await u.rpc('join_household', { p_code: 'AAAAAAAA', p_name: 'x' })
    await u.rpc('redeem_login_code', { p_code: 'AAAAAAAA' })
  }
  expect(await u.rpc('redeem_login_code', { p_code: 'AAAAAAAA' })).toEqual({ ok: false, reason: 'TOO_MANY' })
  await db.sql(`update public.code_attempts set at = now() - interval '61 minutes'`)
  expect(await u.rpc('redeem_login_code', { p_code: 'AAAAAAAA' })).toEqual({ ok: false, reason: 'BAD_CODE' })
})

test('the owner hears of a request and the person hears of the approval', async () => {
  const { owner, kids } = await makeHome(db, ['נועה'])
  const sent = await db.sql('select member_id, kind from public.notifications order by created_at')
  expect(sent).toEqual([
    { member_id: owner.memberId, kind: 'approval' },
    { member_id: kids[0].memberId, kind: 'good_news' }
  ])
})

test('a notification with a dedupe key reaches each active member once', async () => {
  const { owner, kids } = await makeHome(db, ['נועה', 'איתי'])
  await owner.rpc('remove_member', { p_member_id: kids[1].memberId })
  const ids = [owner.memberId, kids[0].memberId, kids[1].memberId]
  for (let i = 0; i < 2; i++) await db.sql(`select app.notify($1, 'k', 't', 'b', 'day1')`, [ids])
  const rows = await db.sql(`select member_id from public.notifications where kind = 'k'`)
  expect(rows.map(r => r.member_id).sort()).toEqual([owner.memberId, kids[0].memberId].sort())
})

test('every table has row security on and no policies', async () => {
  expect(await db.sql(`select relname from pg_class
    where relnamespace = 'public'::regnamespace and relkind in ('r', 'p') and not relrowsecurity`)).toEqual([])
  expect(await db.sql(`select tablename, policyname from pg_policies where schemaname = 'public'`)).toEqual([])
})

test('every public function is security definer with an empty search_path', async () => {
  expect(await db.sql(`select proname from pg_proc where pronamespace = 'public'::regnamespace
    and (not prosecdef or not coalesce(proconfig @> array['search_path=""'], false))`)).toEqual([])
})
