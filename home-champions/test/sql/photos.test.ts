// Migration 013: a chore finished with a photo, who may see it, and when it is deleted.
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { freshDb, makeHome, type Db, type Person, type User } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

const chore = { name: 'כלים', icon: '🍽️', category: 'מטבח', personalValue: 10, groupValue: 5, recurrence: 'once' }
/** What begins as a JPEG does, that many bytes long. */
const jpeg = (size = 3000, fill = 0x5a) => {
  const b = Buffer.alloc(size, fill)
  b.set([0xff, 0xd8, 0xff])
  return b.toString('base64')
}
const PHOTO = jpeg()

const state = (u: User) => u.rpc('get_state')
const taskOf = async (choreId: string) => (await db.sql('select id from public.tasks where chore_id = $1', [choreId]))[0].id as string
const taskIn = async (u: User, id: string) => (await state(u)).tasks.find((t: any) => t.id === id)
const see = (u: User, p_task_id: string) => u.rpc('get_photo', { p_task_id })
const send = (u: User, p_task_id: string, p_photo: string | null = PHOTO) => u.rpc('submit_with_photo', { p_task_id, p_photo })
const photos = async () => (await db.sql('select task_id from public.task_photos')).map(r => r.task_id as string)
const row = async (id: string) => (await db.sql('select * from public.tasks where id = $1', [id]))[0]

async function claimed(parent: User, kid: Person, over: object = {}) {
  const p_task_id = await taskOf(await parent.rpc('save_chore', { p: { ...chore, ...over } }))
  await kid.rpc('claim_task', { p_task_id })
  return p_task_id
}
async function photographed(parent: User, kid: Person, over: object = {}, photo = PHOTO) {
  const id = await claimed(parent, kid, over)
  await send(kid, id, photo)
  return id
}

// ------------------------------------------------------------------------- sending

describe('submit_with_photo', () => {
  test('does what submit_task does, and keeps the photo', async () => {
    const { owner, parent2, kids: [a] } = await makeHome(db, ['נועה'], true)
    const told = () => db.sql(`select member_id, kind, title, body from public.notifications where title = 'מחכה לאישור' order by member_id`)
    const [plain, pictured] = [await claimed(owner, a), await claimed(owner, a)]
    await db.sql(`update public.tasks set note = 'שוב'`)
    await a.rpc('submit_task', { p_task_id: plain })
    const before = await told()
    expect(before).toHaveLength(2)
    await db.sql('delete from public.notifications')
    await db.sql('truncate realtime.sent')
    await send(a, pictured)
    expect(await told()).toEqual(before)
    expect(await db.sql('select count(*)::int n from realtime.sent')).toEqual([{ n: 1 }])

    const { id: _1, chore_id: _2, created_at: _3, submitted_at: at1, ...one } = await row(plain)
    const { id: _4, chore_id: _5, created_at: _6, submitted_at: at2, ...two } = await row(pictured)
    expect(two).toEqual(one)
    expect(two).toMatchObject({ status: 'submitted', note: null })
    expect([at1, at2].every(Boolean)).toBe(true)
    expect(await photos()).toEqual([pictured])
    expect(await see(owner, pictured)).toBe(PHOTO)
    expect(await see(parent2, pictured)).toBe(PHOTO)
  })

  test('refuses what submit_task refuses', async () => {
    const { owner, kids: [a, b] } = await makeHome(db, ['נועה', 'איתי'])
    const other = await makeHome(db, ['דן'])
    const id = await claimed(owner, a)
    for (const u of [b, owner, other.kids[0], other.owner, await db.member()])
      await expect(send(u, id)).rejects.toThrow('NOT_ALLOWED')
    await expect(send(a, randomUUID())).rejects.toThrow('NOT_ALLOWED')
    expect(await photos()).toEqual([])
    await send(a, id)
    // A double tap, or one after a lost answer: the first photo stays.
    await expect(send(a, id, jpeg(50))).rejects.toThrow('BAD_STATE')
    expect(await see(owner, id)).toBe(PHOTO)
    await a.rpc('claim_task', { p_task_id: await taskOf(await owner.rpc('save_chore', { p: chore })) })
    await owner.rpc('approve_task', { p_task_id: id })
    await expect(send(a, id)).rejects.toThrow('BAD_STATE')
    expect(await photos()).toEqual([])
  })

  test('the same photo sent twice at once is taken once', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const id = await claimed(owner, a)
    const ends = await Promise.allSettled([send(a, id), send(a, id), send(a, id)])
    expect(ends.filter(e => e.status === 'fulfilled')).toHaveLength(1)
    for (const e of ends) if (e.status === 'rejected') expect(e.reason.message).toBe('BAD_STATE')
    expect(await db.sql(`select count(*)::int n from public.notifications where title = 'מחכה לאישור'`)).toEqual([{ n: 1 }])
  })

  test('takes a JPEG of up to 400,000 bytes, and nothing else', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const id = await claimed(owner, a)
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')
    const bad: [string, string | null][] = [
      ['null', null], ['empty', ''], ['spaces', '    '], ['short', Buffer.from([0xff, 0xd8]).toString('base64')],
      ['PNG', png], ['text', Buffer.from('<svg onload=alert(1)>').toString('base64')],
      ['malformed', '/9j/!!!!'], ['cut', PHOTO.slice(0, -1)], ['a data URL', `data:image/jpeg;base64,${PHOTO}`],
      ['a byte too many', jpeg(400_001)], ['far too big', jpeg(3_000_000)], ['long and no base64', '!'.repeat(600_000)]
    ]
    for (const [what, p] of bad) await expect(send(a, id, p), what).rejects.toThrow(/^BAD_INPUT$/)
    expect(await row(id)).toMatchObject({ status: 'claimed', submitted_at: null })
    expect(await photos()).toEqual([])
    await send(a, id, jpeg(400_000))
    expect(await see(owner, id)).toBe(jpeg(400_000))
  })
})

// ------------------------------------------------------------------------- seeing

describe('get_photo', () => {
  test('is for an active parent of the home, with the area open', async () => {
    const { owner, kids: [a, b], join_code, add } = await makeHome(db, ['נועה', 'איתי'])
    const other = await makeHome(db, ['דן'])
    const id = await photographed(owner, a)
    // Who sent it and a sibling, someone with no home, one who waits, and one who was removed.
    const [nobody, waiting] = [await db.member(), await db.member()]
    await waiting.rpc('join_household', { p_code: join_code, p_name: 'דן' })
    const gone = await add('אבא', 'parent')
    await gone.rpc('parent_unlock', { p_pin: '1234' })
    expect(await see(gone, id)).toBe(PHOTO)
    await owner.rpc('remove_member', { p_member_id: gone.memberId })
    for (const u of [a, b, nobody, waiting, gone, other.kids[0]]) await expect(see(u, id)).rejects.toThrow('NOT_ALLOWED')
    // Another home's parent is told what they would be told of a task that never was.
    expect(await see(other.owner, id)).toBeNull()
    expect(await see(owner, randomUUID())).toBeNull()
    await expect(db.sqlAs('anon', `select public.get_photo('${id}')`)).rejects.toThrow('permission denied')
    await expect(db.sqlAs('anon', `select public.submit_with_photo('${id}', '')`)).rejects.toThrow('permission denied')

    await owner.rpc('parent_lock')
    await expect(see(owner, id)).rejects.toThrow('PARENT_LOCKED')
    await owner.rpc('parent_unlock', { p_pin: '1234' })
    await db.sql(`update public.parent_sessions set expires_at = now() - interval '1 second'`)
    await expect(see(owner, id)).rejects.toThrow('PARENT_LOCKED')
  })

  test('gives nothing for a task that was finished without one', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const id = await claimed(owner, a)
    expect(await see(owner, id)).toBeNull()
    await a.rpc('submit_task', { p_task_id: id })
    expect(await see(owner, id)).toBeNull()
  })

  test('the table is closed to every role of the API', async () => {
    for (const role of ['anon', 'authenticated', 'service_role'])
      for (const text of ['select * from public.task_photos', 'delete from public.task_photos'])
        await expect(db.sqlAs(role, text), `${role} ${text}`).rejects.toThrow('permission denied')
    expect(await db.sql(`select relrowsecurity as rls from pg_class where oid = 'public.task_photos'::regclass`)).toEqual([{ rls: true }])
  })
})

test('the photo is in no other output, and in no other table', async () => {
  const { owner, kids: [a, b] } = await makeHome(db, ['נועה', 'איתי'], true)
  const id = await photographed(owner, a)
  await db.service('run_schedule')
  const marks = [PHOTO.slice(8, 60), Buffer.from(PHOTO, 'base64').toString('hex').slice(8, 60)]
  const outputs = [await state(owner), await state(a), await state(b), await owner.rpc('export_household'), await db.service('take_notifications', { p_limit: 100 })]
  const tables = (await db.sql(`select format('%I.%I', schemaname, tablename) as name from pg_tables
    where schemaname in ('public', 'app', 'realtime') and tablename <> 'task_photos'`)).map(t => t.name)
  for (const t of tables) outputs.push(await db.sql(`select to_jsonb(x) as row from ${t} x`))
  for (const o of outputs) for (const m of marks) expect(JSON.stringify(o)).not.toContain(m)
  expect(JSON.stringify(await owner.rpc('export_household'))).not.toMatch(/photo/i)
  // The marks are real.
  expect(await see(owner, id)).toContain(marks[0])
  expect(JSON.stringify(await db.sql('select to_jsonb(x) as row from public.task_photos x'))).toContain(marks[1])
})

test('everybody sees that there is one', async () => {
  const { owner, kids: [a, b] } = await makeHome(db, ['נועה', 'איתי'])
  const id = await photographed(owner, a)
  const plain = await claimed(owner, a)
  for (const u of [owner, a, b]) {
    expect(await taskIn(u, id)).toMatchObject({ hasPhoto: true, needsPhoto: false })
    expect(await taskIn(u, plain)).toMatchObject({ hasPhoto: false, needsPhoto: false })
  }
})

// ------------------------------------------------------------------------- deleting

test('an approval that says what it saw does not take another photo for it', async () => {
  const { owner, kids: [a] } = await makeHome(db, ['נועה'])
  const id = await photographed(owner, a)
  const seen = (await taskIn(owner, id)).submittedAt
  await owner.rpc('reject_task', { p_task_id: id, p_note: null })
  await send(a, id, jpeg(99))
  await expect(owner.rpc('approve_task', { p_task_id: id, p_submitted_at: seen })).rejects.toThrow('BAD_STATE')
  expect(await row(id)).toMatchObject({ status: 'submitted' })
  expect(await see(owner, id)).toBe(jpeg(99))
  await owner.rpc('approve_task', { p_task_id: id, p_submitted_at: (await taskIn(owner, id)).submittedAt })
  expect(await row(id)).toMatchObject({ status: 'done' })
  // Only those who are let in may call it, as before.
  expect(await db.sql(`select has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') known
    from pg_proc p where p.proname = 'approve_task'`)).toEqual([{ anon: false, known: true }])
})

describe('the photo is deleted', () => {
  type Home = Awaited<ReturnType<typeof makeHome>>
  const ways: [string, (h: Home, id: string) => Promise<unknown>, string | null][] = [
    ['when the task is approved', (h, id) => h.owner.rpc('approve_task', { p_task_id: id }), 'done'],
    ['when it is approved with others', (h, id) => h.owner.rpc('approve_tasks', { p_task_ids: [id] }), 'done'],
    ['when it is sent back', (h, id) => h.owner.rpc('reject_task', { p_task_id: id, p_note: 'שוב' }), 'claimed'],
    ['when the child is removed', h => h.owner.rpc('remove_member', { p_member_id: h.kids[0].memberId }), 'open'],
    ['when the child is made a parent', h => h.owner.rpc('set_member_role', { p_member_id: h.kids[0].memberId, p_role: 'parent' }), 'open'],
    ['when the child is removed after the chore was', async (h, id) => {
      await h.owner.rpc('archive_chore', { p_id: (await row(id)).chore_id })
      expect(await photos()).toContain(id)
      await h.owner.rpc('remove_member', { p_member_id: h.kids[0].memberId })
    }, 'cancelled'],
    ['with its chore', async (_, id) => db.sql('delete from public.chores where id = $1', [(await row(id)).chore_id]), null],
    ['with its home', async (_, id) => {
      const { household_id } = await row(id)
      await db.sql('update public.households set owner_member_id = null where id = $1', [household_id])
      await db.sql('delete from public.households where id = $1', [household_id])
    }, null]
  ]
  test.each(ways)('%s', async (_, end, status) => {
    const home = await makeHome(db, ['נועה', 'איתי'])
    const id = await photographed(home.owner, home.kids[0])
    // What waits elsewhere stays.
    const other = await makeHome(db, ['דן'])
    const [brother, neighbour] = [await photographed(home.owner, home.kids[1]), await photographed(other.owner, other.kids[0])]
    expect((await photos()).sort()).toEqual([id, brother, neighbour].sort())
    await end(home, id)
    const left = status === null && !await row(brother) ? [neighbour] : [brother, neighbour]
    expect((await photos()).sort()).toEqual(left.sort())
    expect((await row(id))?.status ?? null).toBe(status)
    if (status === null) return
    expect((await taskIn(home.owner, id))?.hasPhoto ?? false).toBe(false)
    expect(await see(home.owner, id)).toBeNull()
  })

  test('and undoing the approval claims none', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const id = await photographed(owner, a, { needsPhoto: true })
    await owner.rpc('approve_task', { p_task_id: id })
    await owner.rpc('undo_approval', { p_task_id: id })
    expect(await taskIn(owner, id)).toMatchObject({ status: 'claimed', hasPhoto: false, needsPhoto: true })
    expect(await see(owner, id)).toBeNull()
    // Another one can be sent, and it is the one that is seen.
    await send(a, id, jpeg(99))
    expect(await see(owner, id)).toBe(jpeg(99))
  })

  test('after 14 days, by the schedule, and the phones are told', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const [old, recent] = [await photographed(owner, a), await photographed(owner, a)]
    await db.sql(`update public.task_photos set created_at = now() - interval '14 days 1 minute' where task_id = $1`, [old])
    await db.sql(`update public.task_photos set created_at = now() - interval '13 days 23 hours' where task_id = $1`, [recent])
    // By the real clock, whatever time the run is for.
    await db.sql('truncate realtime.sent')
    await db.service('run_schedule', { p_now: '2020-01-01T00:00:00Z' })
    expect(await photos()).toEqual([recent])
    expect((await db.sql('select count(*)::int n from realtime.sent'))[0].n).toBeGreaterThan(0)
    expect(await taskIn(owner, old)).toMatchObject({ status: 'submitted', hasPhoto: false })
    // It can still be approved.
    await owner.rpc('approve_task', { p_task_id: old })
  })

  test('after 14 days also in a home whose schedule fails', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    await photographed(owner, a)
    await db.sql(`update public.task_photos set created_at = now() - interval '15 days'`)
    await db.sql(`create or replace function app.spawn_tasks(household_id uuid, on_date date) returns void
      language plpgsql as $$ begin raise exception 'broken'; end $$`)
    await db.service('run_schedule')
    expect(await photos()).toEqual([])
  })

  test('without a deadlock between the schedule and parents who answer', async () => {
    const homes = [await makeHome(db, ['נועה']), await makeHome(db, ['דן'])]
    for (let round = 0; round < 5; round++) {
      const ids: string[] = []
      for (const h of homes) for (let i = 0; i < 3; i++) ids.push(await photographed(h.owner, h.kids[0]))
      await db.sql(`update public.task_photos set created_at = now() - interval '15 days'`)
      await Promise.all([
        ...ids.map((p_task_id, i) => homes[Math.floor(i / 3)].owner.rpc('approve_task', { p_task_id })),
        db.service('run_schedule'), db.service('run_schedule')
      ])
      expect(await photos()).toEqual([])
    }
  })
})

// ------------------------------------------------------------------------- asking for one

describe('a chore that needs a photo', () => {
  const chores = async (u: User) => (await state(u)).chores
  const save = (u: User, p: object) => u.rpc('save_chore', { p: { ...chore, ...p } })

  test('says so to the parents, and on its task to everybody', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const id = await save(owner, { needsPhoto: true })
    expect(await chores(owner)).toMatchObject([{ id, needsPhoto: true }])
    expect(await state(a)).not.toHaveProperty('chores')
    expect(await taskIn(a, await taskOf(id))).toMatchObject({ needsPhoto: true })
    // The site from before sends nothing, and changes nothing.
    await save(owner, { id, name: 'סירים' })
    expect(await chores(owner)).toMatchObject([{ name: 'סירים', needsPhoto: true }])
    await save(owner, { id, needsPhoto: false })
    expect(await chores(owner)).toMatchObject([{ needsPhoto: false }])
    await save(owner, { id })
    expect(await chores(owner)).toMatchObject([{ needsPhoto: false }])
  })

  test('takes true or false, and nothing else', async () => {
    const { owner } = await makeHome(db, [])
    for (const needsPhoto of [null, 'true', 1, 0, {}, []]) {
      await expect(save(owner, { needsPhoto }), JSON.stringify(needsPhoto)).rejects.toThrow('BAD_INPUT')
      await expect(owner.rpc('add_chores', { p_chores: [{ ...chore, needsPhoto }] })).rejects.toThrow('BAD_INPUT')
    }
    expect(await chores(owner)).toEqual([])
    await owner.rpc('add_chores', { p_chores: [chore, { ...chore, name: 'סלון', needsPhoto: true }] })
    expect((await chores(owner)).map((c: any) => [c.name, c.needsPhoto])).toEqual([['כלים', false], ['סלון', true]])
  })

  test('is not finished without one, also by a phone that does not know of photos', async () => {
    const { owner, kids: [a, b] } = await makeHome(db, ['נועה', 'איתי'])
    const id = await claimed(owner, a, { needsPhoto: true })
    await expect(b.rpc('submit_task', { p_task_id: id })).rejects.toThrow('NOT_ALLOWED')
    await expect(a.rpc('submit_task', { p_task_id: id })).rejects.toThrow('PHOTO_NEEDED')
    expect(await row(id)).toMatchObject({ status: 'claimed', submitted_at: null })
    await send(a, id)
    await expect(a.rpc('submit_task', { p_task_id: id })).rejects.toThrow('BAD_STATE')
  })

  test('is one from the moment the parent says so, also for a task that was taken', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const choreId = await save(owner, {})
    const p_task_id = await taskOf(choreId)
    await a.rpc('claim_task', { p_task_id })
    await save(owner, { id: choreId, needsPhoto: true })
    expect(await taskIn(a, p_task_id)).toMatchObject({ needsPhoto: true })
    await expect(a.rpc('submit_task', { p_task_id })).rejects.toThrow('PHOTO_NEEDED')
    await save(owner, { id: choreId, needsPhoto: false })
    await a.rpc('submit_task', { p_task_id })
  })
})

// ------------------------------------------------------------------------- over a home in use

test('013 goes over a database that is in use since 012, and changes nothing that is there', async () => {
  const migrations = join(import.meta.dirname, '../../supabase/migrations')
  const files = readdirSync(migrations).filter(f => f.endsWith('.sql')).sort()
  const run = (f: string) => db.sql(readFileSync(join(migrations, f), 'utf8'))
  // Back to 012, in the database of this test.
  await db.sql(`drop schema public cascade; drop schema app cascade; create schema public;
    grant usage on schema public to anon, authenticated, service_role`)
  for (const f of files.filter(f => f < '013')) await run(f)

  const { owner, kids: [a, b, c] } = await makeHome(db, ['נועה', 'איתי', 'מיה'], true)
  const plain = async (kid: Person, over: object = {}) => {
    const p_task_id = await claimed(owner, kid, over)
    await kid.rpc('submit_task', { p_task_id })
    return p_task_id
  }
  await owner.rpc('approve_tasks', { p_task_ids: [await plain(a, { personalValue: 100 }), await plain(b, { recurrence: 'daily' })] })
  const waiting = await plain(b), taken = await claimed(owner, a)
  const prize = await owner.rpc('save_prize', { p: { name: 'משקה', icon: '🥤', kind: 'personal', price: 10 } })
  await a.rpc('set_goal', { p_prize_id: prize })
  await a.rpc('buy_prize', { p_prize_id: prize, p_request_id: randomUUID() })
  await a.rpc('set_avatar', { p_avatar: '🦊' })
  await owner.rpc('remove_member', { p_member_id: c.memberId })
  await db.service('run_schedule')

  const tables = (await db.sql(`select format('%I.%I', schemaname, tablename) as name from pg_tables
    where schemaname in ('public', 'app') order by 1`)).map(t => t.name)
  const all = async () => Object.fromEntries(await Promise.all(tables.map(async t =>
    [t, await db.sql(`select to_jsonb(x) - 'needs_photo' as row, x.xmin::text from ${t} x order by to_jsonb(x)::text`)])))
  const functions = () => db.sql(`select p.oid::regprocedure::text as name, prorettype::regtype::text as returns, proacl::text,
    prosecdef, proconfig from pg_proc p where pronamespace = 'public'::regnamespace order by 1`)
  const states = () => Promise.all([owner, a, b, c].map(state))
  const backup = async () => { const { exportedAt: _, ...x } = await owner.rpc('export_household'); return x }
  const before = { functions: await functions(), backup: await backup(), states: await states(), tables: await all() }

  await run('013_photos.sql')

  // Not one row was even written again.
  expect(await all()).toEqual(before.tables)
  expect(await db.sql('select distinct needs_photo from public.chores')).toEqual([{ needs_photo: false }])
  // One has an argument more, which nobody has to give.
  const now = (await functions()).map(f => ({ ...f, name: f.name.replace('approve_task(uuid,timestamp with time zone)', 'approve_task(uuid)') }))
  expect(now).toEqual(expect.arrayContaining(before.functions))
  const fresh = now.filter(f => !before.functions.some(g => g.name === f.name))
  expect(fresh.map(f => f.name)).toEqual(['get_photo(uuid)', 'submit_with_photo(uuid,text)'])
  const like = before.functions.find(f => f.name === 'approve_task(uuid)')
  for (const f of fresh) expect({ ...f, name: '', returns: '' }).toEqual({ ...like, name: '', returns: '' })

  // Everything that was in the state, and the new keys alone.
  const after = await states()
  for (const s of [...before.states, ...after]) if (s.me) delete s.me.parentSecondsLeft
  for (const t of after.flatMap(s => s.tasks ?? [])) {
    expect(t).toMatchObject({ hasPhoto: false, needsPhoto: false })
    delete t.hasPhoto, delete t.needsPhoto
  }
  for (const x of after[0].chores) { expect(x.needsPhoto).toBe(false); delete x.needsPhoto }
  expect(after).toEqual(before.states)
  expect(await backup()).toEqual(before.backup)

  // The site that is live goes on working, and a photo works too.
  await owner.rpc('approve_task', { p_task_id: waiting })
  await a.rpc('submit_task', { p_task_id: taken })
  await owner.rpc('reject_task', { p_task_id: taken, p_note: null })
  await send(a, taken)
  expect(await see(owner, taken)).toBe(PHOTO)
})
