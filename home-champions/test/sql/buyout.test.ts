import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db, type Person, type User } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

const chore = { name: 'כלים', icon: '🍽️', category: 'מטבח', personalValue: 10, groupValue: 5, buyoutPrice: 20, recurrence: 'once' }
const task = async (id: string) => (await db.sql('select * from public.tasks where id=$1', [id]))[0]
const ledger = () => db.sql('select wallet, member_id, amount, kind, task_id, week_start from public.ledger order by created_at')
const lastNote = async (u: Person) =>
  (await db.sql('select kind, body from public.notifications where member_id=$1 order by created_at', [u.memberId])).at(-1)
const balance = async (u: Person) => (await u.rpc('get_state')).balances.personal[u.memberId] as number

const assign = (parent: User, kid: Person, p_task_id: string) => parent.rpc('assign_task', { p_task_id, p_member_id: kid.memberId })

/** A home whose first child was given a task priced at 20 and has `coins`. */
async function setup(coins = 45, over: object = {}, second = false) {
  const home = await makeHome(db, ['נועה', 'איתי'], second)
  const [kid, sibling] = home.kids
  if (coins) await coin(kid, coins)
  const choreId = await home.owner.rpc('save_chore', { p: { ...chore, ...over } })
  const [{ id }] = await db.sql('select id from public.tasks where chore_id=$1', [choreId])
  await assign(home.owner, kid, id)
  return { ...home, kid, sibling, choreId: choreId as string, p_task_id: id as string }
}

const coin = (u: Person, amount: number) => db.sql(
  `insert into public.ledger (household_id, wallet, member_id, amount, kind)
   select household_id, 'personal', id, $2, 'earn' from public.members where id=$1`, [u.memberId, amount])

const accept = (parent: User, p_task_id: string) => parent.rpc('decide_buyout', { p_task_id, p_accept: true })
const decline = (parent: User, p_task_id: string) => parent.rpc('decide_buyout', { p_task_id, p_accept: false })

test('coins leave only when a parent accepts', async () => {
  const { owner, parent2, kid, p_task_id } = await setup(45, {}, true)
  await kid.rpc('request_buyout', { p_task_id })
  expect(await task(p_task_id)).toMatchObject({ status: 'buyout_requested', assignee_id: kid.memberId })
  expect(await balance(kid)).toBe(45)
  for (const p of [owner, parent2])
    expect(await lastNote(p)).toMatchObject({ kind: 'approval', body: expect.stringContaining('נועה') })

  await accept(owner, p_task_id)
  expect(await balance(kid)).toBe(25)
  expect((await task(p_task_id)).status).toBe('with_parent')
  expect((await ledger()).filter(r => r.kind === 'buyout')).toEqual([
    { wallet: 'personal', member_id: kid.memberId, amount: -20, kind: 'buyout', task_id: p_task_id, week_start: null }
  ])
  expect(await lastNote(kid)).toMatchObject({ kind: 'good_news', body: expect.stringContaining('כלים') })
  await expect(accept(parent2, p_task_id)).rejects.toThrow('BAD_STATE')
})

test('two parents accepting at once charge once', async () => {
  const { owner, parent2, kid, p_task_id } = await setup(45, {}, true)
  await kid.rpc('request_buyout', { p_task_id })
  const r = await Promise.allSettled([accept(owner, p_task_id), accept(parent2, p_task_id)])
  expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(1)
  expect(await balance(kid)).toBe(25)
})

test('decline keeps the task with the child', async () => {
  const { owner, kid, p_task_id } = await setup()
  await kid.rpc('request_buyout', { p_task_id })
  await decline(owner, p_task_id)
  expect(await task(p_task_id)).toMatchObject({ status: 'claimed', assignee_id: kid.memberId, assigned_by_parent: true })
  expect(await balance(kid)).toBe(45)
  expect(await lastNote(kid)).toMatchObject({ kind: 'rejected', body: expect.stringContaining('כלים') })
  await expect(decline(owner, p_task_id)).rejects.toThrow('BAD_STATE')
  // It is still one that a parent gave, so it may be asked for again.
  await kid.rpc('request_buyout', { p_task_id })
})

test('the child can take the request back', async () => {
  const { owner, kid, sibling, p_task_id } = await setup()
  await expect(kid.rpc('cancel_buyout', { p_task_id })).rejects.toThrow('BAD_STATE')
  await kid.rpc('request_buyout', { p_task_id })
  await expect(sibling.rpc('cancel_buyout', { p_task_id })).rejects.toThrow('NOT_ALLOWED')
  await kid.rpc('cancel_buyout', { p_task_id })
  expect(await task(p_task_id)).toMatchObject({ status: 'claimed', assignee_id: kid.memberId })
  await expect(accept(owner, p_task_id)).rejects.toThrow('BAD_STATE')
})

test('not enough coins', async () => {
  const { owner, kid, p_task_id } = await setup(19)
  await expect(kid.rpc('request_buyout', { p_task_id })).rejects.toThrow('NOT_ENOUGH_COINS')
  expect((await task(p_task_id)).status).toBe('claimed')

  await coin(kid, 1)
  await kid.rpc('request_buyout', { p_task_id })
  await coin(kid, -5)
  await expect(accept(owner, p_task_id)).rejects.toThrow('NOT_ENOUGH_COINS')
  expect((await task(p_task_id)).status).toBe('buyout_requested')
  expect(await balance(kid)).toBe(15)
  await decline(owner, p_task_id)
  expect((await task(p_task_id)).status).toBe('claimed')
})

test('two requests cannot spend the same coins', async () => {
  const { owner, parent2, kid, p_task_id } = await setup(30, {}, true)
  const choreId = await owner.rpc('save_chore', { p: chore })
  const [{ id: other }] = await db.sql('select id from public.tasks where chore_id=$1', [choreId])
  await assign(owner, kid, other)
  for (const id of [p_task_id, other]) await kid.rpc('request_buyout', { p_task_id: id })
  const r = await Promise.allSettled([accept(owner, p_task_id), accept(parent2, other)])
  expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(1)
  expect((r.find(x => x.status === 'rejected') as PromiseRejectedResult).reason.message).toBe('NOT_ENOUGH_COINS')
  expect(await balance(kid)).toBe(10)
})

test('spending takes turns on the member row', async () => {
  const { kid } = await setup(30)
  const spend = `select app.spend_personal(m, 20, 'purchase', null, gen_random_uuid()) from public.members m where id=$1`
  const first = await db.connect()
  try {
    await first.query('begin')
    await first.query(spend, [kid.memberId])
    const second = db.sql(spend, [kid.memberId]).then(() => 'spent', e => e.message)
    await new Promise(r => setTimeout(r, 200))
    await first.query('commit')
    expect(await second).toBe('NOT_ENOUGH_COINS')
  } finally { first.release() }
  expect(await balance(kid)).toBe(10)
})

test('only the right person at the right time', async () => {
  const { owner, kid, sibling, p_task_id } = await setup()
  await expect(sibling.rpc('request_buyout', { p_task_id })).rejects.toThrow('NOT_ALLOWED')
  await expect(owner.rpc('request_buyout', { p_task_id })).rejects.toThrow('NOT_ALLOWED')
  await expect(owner.rpc('finish_parent_task', { p_task_id })).rejects.toThrow('BAD_STATE')
  await kid.rpc('request_buyout', { p_task_id })
  await expect(kid.rpc('request_buyout', { p_task_id })).rejects.toThrow('BAD_STATE')
  await expect(kid.rpc('submit_task', { p_task_id })).rejects.toThrow('BAD_STATE')
  await expect(accept(kid, p_task_id)).rejects.toThrow('NOT_ALLOWED')
  await expect(kid.rpc('finish_parent_task', { p_task_id })).rejects.toThrow('NOT_ALLOWED')
  await expect(owner.rpc('decide_buyout', { p_task_id, p_accept: null })).rejects.toThrow('BAD_INPUT')

  const other = await makeHome(db, ['דן'])
  for (const [u, fn] of [[other.kids[0], 'request_buyout'], [other.kids[0], 'cancel_buyout'],
    [other.owner, 'finish_parent_task']] as const)
    await expect(u.rpc(fn, { p_task_id })).rejects.toThrow('NOT_ALLOWED')
  await expect(accept(other.owner, p_task_id)).rejects.toThrow('NOT_ALLOWED')

  await owner.rpc('parent_lock')
  await expect(accept(owner, p_task_id)).rejects.toThrow('PARENT_LOCKED')
  await expect(owner.rpc('finish_parent_task', { p_task_id })).rejects.toThrow('PARENT_LOCKED')
  for (const fn of ['request_buyout', 'cancel_buyout', 'finish_parent_task'])
    await expect(db.sqlAs('anon', `select public.${fn}(gen_random_uuid())`)).rejects.toThrow('permission denied')
})

test('no coins for a parent-done task', async () => {
  const { owner, parent2, kid, choreId, p_task_id } = await setup(45, {}, true)
  await kid.rpc('request_buyout', { p_task_id })
  await accept(owner, p_task_id)
  await parent2.rpc('finish_parent_task', { p_task_id })
  expect(await task(p_task_id)).toMatchObject({ status: 'done', counted_week: null })
  expect((await task(p_task_id)).done_at).not.toBeNull()
  expect((await ledger()).map(r => r.kind)).toEqual(['earn', 'buyout'])
  expect((await db.sql('select archived from public.chores where id=$1', [choreId]))[0].archived).toBe(true)
  await expect(owner.rpc('undo_approval', { p_task_id })).rejects.toThrow('BAD_STATE')
  await expect(owner.rpc('finish_parent_task', { p_task_id })).rejects.toThrow('BAD_STATE')
})

test('a recurring chore stays after a parent does it', async () => {
  const { owner, kid, choreId, p_task_id } = await setup(45, { recurrence: 'daily' })
  await kid.rpc('request_buyout', { p_task_id })
  await accept(owner, p_task_id)
  await owner.rpc('finish_parent_task', { p_task_id })
  expect((await db.sql('select archived from public.chores where id=$1', [choreId]))[0].archived).toBe(false)
})

test('removing the child reopens a request but not a paid task', async () => {
  const { owner, kid, p_task_id: paid } = await setup()
  const choreId = await owner.rpc('save_chore', { p: chore })
  const [{ id: asked }] = await db.sql('select id from public.tasks where chore_id=$1', [choreId])
  await assign(owner, kid, asked)
  for (const p_task_id of [paid, asked]) await kid.rpc('request_buyout', { p_task_id })
  await accept(owner, paid)

  await owner.rpc('remove_member', { p_member_id: kid.memberId })
  expect(await task(asked)).toMatchObject({ status: 'open', assignee_id: null })
  expect((await task(paid)).status).toBe('with_parent')
  await owner.rpc('finish_parent_task', { p_task_id: paid })
  expect(await task(paid)).toMatchObject({ status: 'done', counted_week: null })
})

// ------------------------------------------------------------------------- migration 015

test('only a task that a parent gave can be handed to a parent', async () => {
  const { owner, kid, sibling, p_task_id } = await setup()
  await owner.rpc('return_task', { p_task_id })
  await kid.rpc('claim_task', { p_task_id })
  const before = await task(p_task_id)
  await db.sql('delete from public.notifications')
  await expect(kid.rpc('request_buyout', { p_task_id })).rejects.toThrow('NOT_ALLOWED')
  expect(await task(p_task_id)).toEqual(before)
  expect(await db.sql('select 1 from public.notifications')).toEqual([])
  // Also after it was sent back.
  await kid.rpc('submit_task', { p_task_id })
  await owner.rpc('reject_task', { p_task_id, p_note: null })
  await expect(kid.rpc('request_buyout', { p_task_id })).rejects.toThrow('NOT_ALLOWED')

  // Given to the child who had taken it, it is one that a parent gave.
  await assign(owner, kid, p_task_id)
  await kid.rpc('request_buyout', { p_task_id })
  // And one that was given, given back and taken by another is not.
  await kid.rpc('cancel_buyout', { p_task_id })
  await owner.rpc('return_task', { p_task_id })
  await coin(sibling, 45)
  await sibling.rpc('claim_task', { p_task_id })
  await expect(sibling.rpc('request_buyout', { p_task_id })).rejects.toThrow('NOT_ALLOWED')
})

test('015 changes no row and one function, and what was already asked for can be answered', async () => {
  const migrations = join(import.meta.dirname, '../../supabase/migrations')
  const files = readdirSync(migrations).filter(f => f.endsWith('.sql')).sort()
  const run = (f: string) => db.sql(readFileSync(join(migrations, f), 'utf8'))
  await db.sql(`drop schema public cascade; drop schema app cascade; create schema public;
    grant usage on schema public to anon, authenticated, service_role`)
  for (const f of files.filter(f => f < '015')) await run(f)

  const { owner, kids: [kid] } = await makeHome(db, ['נועה'])
  await coin(kid, 100)
  const asked: string[] = []
  for (let i = 0; i < 3; i++) {
    const choreId = await owner.rpc('save_chore', { p: chore })
    const [{ id }] = await db.sql('select id from public.tasks where chore_id=$1', [choreId])
    await kid.rpc('claim_task', { p_task_id: id })
    await kid.rpc('request_buyout', { p_task_id: id })
    asked.push(id)
  }
  const tables = (await db.sql(`select format('%I.%I', schemaname, tablename) as name from pg_tables
    where schemaname in ('public', 'app') order by 1`)).map(t => t.name)
  const rows = async () => Object.fromEntries(await Promise.all(tables.map(async t =>
    [t, await db.sql(`select to_jsonb(x) as row, x.xmin::text from ${t} x order by to_jsonb(x)::text`)])))
  const functions = async () => new Map((await db.sql(`select p.oid::regprocedure::text as name, prosrc, prorettype::regtype::text,
    proacl::text, prosecdef, proconfig, provolatile from pg_proc p
    where pronamespace in ('public'::regnamespace, 'app'::regnamespace)`)).map(({ name, ...f }) => [name as string, f]))
  const before = { rows: await rows(), functions: await functions() }

  await run(files.find(f => f.startsWith('015'))!)

  expect(await rows()).toEqual(before.rows)
  const after = await functions()
  const changed = [...after].filter(([name, f]) => JSON.stringify(f) !== JSON.stringify(before.functions.get(name)))
  expect(after.size).toBe(before.functions.size)
  expect(changed.map(([name]) => name)).toEqual(['request_buyout(uuid)'])
  // Who may call it, and as whom it runs, are as they were.
  expect({ ...changed[0][1], prosrc: '' }).toEqual({ ...before.functions.get('request_buyout(uuid)'), prosrc: '' })

  await accept(owner, asked[0])
  await decline(owner, asked[1])
  await kid.rpc('cancel_buyout', { p_task_id: asked[2] })
  expect(await Promise.all(asked.map(async id => (await task(id)).status))).toEqual(['with_parent', 'claimed', 'claimed'])
  expect(await balance(kid)).toBe(80)
  for (const p_task_id of asked.slice(1)) await expect(kid.rpc('request_buyout', { p_task_id })).rejects.toThrow('NOT_ALLOWED')
})
