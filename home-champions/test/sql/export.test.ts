import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db, type Person } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

test('the backup holds the home and its history, and no secrets', async () => {
  const { owner, kids, join_code } = await makeHome(db, ['נועה', 'איתי', 'מיה'])
  const [noa, itay, mia] = kids
  const chore = await owner.rpc('save_chore', { p: {
    name: 'קיפול כביסה', icon: '🧺', category: 'כביסה', personalValue: 10, groupValue: 500, recurrence: 'once' } })
  const [{ id: task }] = await db.sql('select id from public.tasks where chore_id = $1', [chore])
  await noa.rpc('claim_task', { p_task_id: task })
  await noa.rpc('submit_task', { p_task_id: task })
  await owner.rpc('approve_task', { p_task_id: task })
  const prize = await owner.rpc('save_prize', { p: { name: 'ערב סרט', icon: '🎬', kind: 'family', price: 50 } })
  await noa.rpc('propose_prize', { p_prize_id: prize, p_request_id: crypto.randomUUID() })
  await db.sql(`insert into public.week_results (household_id, week_start)
    select household_id, '2026-01-04' from public.members limit 1`)
  await db.sql(`insert into public.titles (household_id, week_start, member_id)
    select household_id, '2026-01-04', id from public.members where id = $1`, [noa.memberId])
  await noa.rpc('save_push_subscription', { p: { endpoint: 'https://push.example/secret-endpoint', p256dh: 'k', auth: 'a' } })
  await owner.rpc('create_login_code', { p_member_id: itay.memberId })
  // Another home, with something of every kind, none of which may get in.
  const other = await makeHome(db, ['דן'])
  await fill(other.owner, other.kids[0])
  // Nor what a later migration might add to a table, nor those who never got in.
  await db.sql(`alter table public.chores add column later_secret text default 'do-not-export'`)
  await db.sql(`alter table public.purchases add column later_secret2 text default 'do-not-export'`)
  const pendingUser = await db.member()
  await pendingUser.rpc('join_household', { p_code: join_code, p_name: 'ממתינה' })
  const rejected = await db.member()
  await rejected.rpc('join_household', { p_code: join_code, p_name: 'נדחה' })
  const [{ id: rejectedId }] = await db.sql('select id from public.members where user_id = $1', [rejected.id])
  await owner.rpc('decide_member', { p_member_id: rejectedId, p_approve: false, p_role: null })
  await owner.rpc('remove_member', { p_member_id: mia.memberId })

  const b = await owner.rpc('export_household')
  expect(b.household).toEqual({ name: 'הבית', remindOpenAt: '16:00', remindMineAt: '18:00' })
  expect(b.members.map((m: any) => [m.name, m.status])).toEqual([['אמא', 'active'], ['נועה', 'active'], ['איתי', 'active'], ['מיה', 'removed']])
  for (const table of ['chores', 'tasks', 'prizes', 'purchases', 'votes', 'titles'])
    expect(b[table], table).toHaveLength(1)
  expect(b.ledger).toHaveLength(2)
  expect(b.members[1]).toEqual({ id: noa.memberId, name: 'נועה', role: 'child', gender: 'female', status: 'active' })
  expect(b.chores).toMatchObject([{ name: 'קיפול כביסה' }])
  expect(b.tasks).toMatchObject([{ name: 'קיפול כביסה', status: 'done' }])
  expect(b.ledger.map((l: any) => l.amount).sort((x: number, y: number) => x - y)).toEqual([10, 500])
  expect(b.prizes).toMatchObject([{ name: 'ערב סרט' }])
  expect(b.purchases).toMatchObject([{ status: 'proposed' }])
  expect(b.votes).toMatchObject([{ member_id: noa.memberId }])
  expect(b.titles).toMatchObject([{ member_id: noa.memberId, week_start: '2026-01-04' }])

  const text = JSON.stringify(b)
  const [h] = await db.sql(`select pin_hash, sync_key from public.households where join_code = $1`, [join_code])
  for (const secret of [h.pin_hash, h.sync_key, join_code, noa.id, owner.id, 'secret-endpoint', other.owner.memberId,
    other.kids[0].memberId, 'do-not-export', 'later_secret'])
    expect(text).not.toContain(secret)
  for (const key of ['pin', 'code', 'sync', 'user_id', 'endpoint', 'household_id'])
    expect(text).not.toContain(key)
})

/** A chore done and paid for, a prize voted on and a title, in that home. */
async function fill(owner: Person, kid: Person) {
  const chore = await owner.rpc('save_chore', { p: {
    name: 'של אחרים', icon: '🧺', category: 'אחר', personalValue: 3, groupValue: 300, recurrence: 'once' } })
  const [{ id: task }] = await db.sql('select id from public.tasks where chore_id = $1', [chore])
  await kid.rpc('claim_task', { p_task_id: task })
  await kid.rpc('submit_task', { p_task_id: task })
  await owner.rpc('approve_task', { p_task_id: task })
  const prize = await owner.rpc('save_prize', { p: { name: 'של אחרים', icon: '🎬', kind: 'family', price: 30 } })
  await kid.rpc('propose_prize', { p_prize_id: prize, p_request_id: crypto.randomUUID() })
  await db.sql(`insert into public.week_results (household_id, week_start)
    select household_id, '2026-01-04' from public.members where id = $1`, [kid.memberId])
  await db.sql(`insert into public.titles (household_id, week_start, member_id)
    select household_id, '2026-01-04', id from public.members where id = $1`, [kid.memberId])
}

test('only an unlocked parent may take a backup', async () => {
  const { owner, kids } = await makeHome(db, ['נועה'])
  await expect(kids[0].rpc('export_household')).rejects.toThrow('NOT_ALLOWED')
  await owner.rpc('parent_lock')
  await expect(owner.rpc('export_household')).rejects.toThrow('PARENT_LOCKED')
})
