import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db, type Person, type User } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

const chore = { name: 'כלים', icon: '🍽️', category: 'מטבח', personalValue: 10, groupValue: 5, recurrence: 'once' }
const state = (u: User) => u.rpc('get_state')
const tasksOf = () => db.sql('select * from public.tasks order by created_on, id')
const task = async (id: string) => (await db.sql('select * from public.tasks where id=$1', [id]))[0]
const ledger = () => db.sql('select wallet, member_id, amount, kind, week_start from public.ledger order by created_at, wallet desc')
const notes = (u: Person) => db.sql('select kind, title, body from public.notifications where member_id=$1 order by created_at', [u.memberId])
const lastNote = async (u: Person) => (await notes(u)).at(-1)

/** Saves a chore and returns the id of the task it spawned at once. */
async function newTask(parent: User, over: object = {}) {
  const choreId = await parent.rpc('save_chore', { p: { ...chore, ...over } })
  return (await db.sql('select id from public.tasks where chore_id=$1', [choreId]))[0].id as string
}

async function balances(u: Person) {
  const { balances: b } = await state(u)
  return [b.personal[u.memberId], b.group]
}

async function submitted(parent: User, kid: Person, over: object = {}) {
  const p_task_id = await newTask(parent, over)
  await kid.rpc('claim_task', { p_task_id })
  await kid.rpc('submit_task', { p_task_id })
  return p_task_id
}

const home = (children = ['נועה', 'איתי'], second = false) => makeHome(db, children, second)

test('two children claim at once', async () => {
  const { owner, kids: [a, b] } = await home()
  for (let i = 0; i < 5; i++) {
    const p_task_id = await newTask(owner)
    const r = await Promise.allSettled([a.rpc('claim_task', { p_task_id }), b.rpc('claim_task', { p_task_id })])
    expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(1)
    expect((r.find(x => x.status === 'rejected') as PromiseRejectedResult).reason.message).toBe('TASK_TAKEN')
  }
})

test('coins arrive only on approval', async () => {
  const { owner, kids: [a] } = await home()
  const p_task_id = await submitted(owner, a)
  expect(await balances(a)).toEqual([0, 0])
  await owner.rpc('approve_task', { p_task_id })
  expect(await balances(a)).toEqual([10, 5])
  expect(await task(p_task_id)).toMatchObject({ status: 'done', assignee_id: a.memberId })
  const [{ week }] = await db.sql('select app.week_of(now()) week')
  expect((await task(p_task_id)).counted_week).toBe(week)
  expect((await ledger()).every(r => r.week_start === week && r.kind === 'earn' && r.member_id === a.memberId)).toBe(true)
})

test('double approval pays once', async () => {
  const { owner, kids: [a], parent2 } = await home(['נועה'], true)
  const p_task_id = await submitted(owner, a)
  const r = await Promise.allSettled([owner.rpc('approve_task', { p_task_id }), parent2.rpc('approve_task', { p_task_id })])
  expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(1)
  expect((r.find(x => x.status === 'rejected') as PromiseRejectedResult).reason.message).toBe('BAD_STATE')
  expect(await ledger()).toHaveLength(2)
})

test('a worthless coin leaves no ledger row', async () => {
  const { owner, kids: [a] } = await home()
  const p_task_id = await submitted(owner, a, { groupValue: 0 })
  await owner.rpc('approve_task', { p_task_id })
  expect((await ledger()).map(r => r.wallet)).toEqual(['personal'])
  await owner.rpc('undo_approval', { p_task_id })
  expect((await ledger()).map(r => r.amount)).toEqual([10, -10])
})

test('reject returns it to the child', async () => {
  const { owner, kids: [a] } = await home()
  const p_task_id = await submitted(owner, a)
  await owner.rpc('reject_task', { p_task_id, p_note: ' נשארו סירים ' })
  expect(await task(p_task_id)).toMatchObject({ status: 'claimed', assignee_id: a.memberId, note: 'נשארו סירים', submitted_at: null })
  expect(await balances(a)).toEqual([0, 0])
  expect((await state(a)).tasks[0]).toMatchObject({ status: 'claimed', note: 'נשארו סירים' })
  await a.rpc('submit_task', { p_task_id })
  expect(await task(p_task_id)).toMatchObject({ status: 'submitted', note: null })
  await expect(owner.rpc('reject_task', { p_task_id, p_note: 'א'.repeat(201) })).rejects.toThrow('BAD_INPUT')
  await owner.rpc('reject_task', { p_task_id, p_note: '  ' })
  expect((await task(p_task_id)).note).toBeNull()
  await expect(owner.rpc('reject_task', { p_task_id, p_note: null })).rejects.toThrow('BAD_STATE')
})

test('undo removes both coins and may go negative', async () => {
  const { owner, kids: [a] } = await home()
  const p_task_id = await submitted(owner, a)
  await owner.rpc('approve_task', { p_task_id })
  const week = (await task(p_task_id)).counted_week
  await db.sql(`insert into public.ledger (household_id, wallet, member_id, amount, kind)
    select household_id, 'personal', id, -10, 'purchase' from public.members where id=$1`, [a.memberId])
  await owner.rpc('undo_approval', { p_task_id })
  expect(await balances(a)).toEqual([-10, 0])
  expect(await task(p_task_id)).toMatchObject({ status: 'claimed', counted_week: null })
  expect((await ledger()).filter(r => r.kind === 'undo')).toMatchObject([{ week_start: week }, { week_start: week }])
  await expect(owner.rpc('undo_approval', { p_task_id })).rejects.toThrow('BAD_STATE')
})

test('undo needs an approval for a child who is still here', async () => {
  const { owner, kids: [a, b] } = await home()
  const byParent = await newTask(owner)
  await db.sql(`update public.tasks set status='done', assignee_id=$2 where id=$1`, [byParent, a.memberId])
  await expect(owner.rpc('undo_approval', { p_task_id: byParent })).rejects.toThrow('BAD_STATE')

  const gone = await submitted(owner, a)
  await owner.rpc('approve_task', { p_task_id: gone })
  await owner.rpc('remove_member', { p_member_id: a.memberId })
  await expect(owner.rpc('undo_approval', { p_task_id: gone })).rejects.toThrow('BAD_STATE')

  const grown = await submitted(owner, b)
  await owner.rpc('approve_task', { p_task_id: grown })
  await owner.rpc('set_member_role', { p_member_id: b.memberId, p_role: 'parent' })
  await expect(owner.rpc('undo_approval', { p_task_id: grown })).rejects.toThrow('BAD_STATE')
})

test('assigned tasks cannot be released', async () => {
  const { owner, kids: [a, b] } = await home()
  const p_task_id = await newTask(owner)
  await owner.rpc('assign_task', { p_task_id, p_member_id: a.memberId })
  expect(await task(p_task_id)).toMatchObject({ status: 'claimed', assigned_by_parent: true })
  await expect(a.rpc('release_task', { p_task_id })).rejects.toThrow('NOT_ALLOWED')
  await owner.rpc('assign_task', { p_task_id, p_member_id: b.memberId })
  await expect(a.rpc('submit_task', { p_task_id })).rejects.toThrow('NOT_ALLOWED')
  await b.rpc('submit_task', { p_task_id })
  await expect(b.rpc('submit_task', { p_task_id })).rejects.toThrow('BAD_STATE')
  await expect(b.rpc('release_task', { p_task_id })).rejects.toThrow('BAD_STATE')
  await expect(owner.rpc('assign_task', { p_task_id, p_member_id: a.memberId })).rejects.toThrow('BAD_STATE')
  await expect(owner.rpc('assign_task', { p_task_id: await newTask(owner), p_member_id: owner.memberId })).rejects.toThrow('BAD_STATE')

  const own = await newTask(owner)
  await a.rpc('claim_task', { p_task_id: own })
  expect((await task(own)).assigned_by_parent).toBe(false)
  await a.rpc('release_task', { p_task_id: own })
  expect(await task(own)).toMatchObject({ status: 'open', assignee_id: null })
})

test('a parent cannot claim, and a child cannot approve', async () => {
  const { owner, kids: [a] } = await home()
  const p_task_id = await newTask(owner)
  await expect(owner.rpc('claim_task', { p_task_id })).rejects.toThrow('NOT_ALLOWED')
  await a.rpc('claim_task', { p_task_id })
  await a.rpc('submit_task', { p_task_id })
  for (const [fn, args] of [
    ['approve_task', { p_task_id }], ['reject_task', { p_task_id, p_note: null }], ['undo_approval', { p_task_id }],
    ['assign_task', { p_task_id, p_member_id: a.memberId }], ['save_chore', { p: chore }],
    ['archive_chore', { p_id: (await task(p_task_id)).chore_id }]] as const)
    await expect(a.rpc(fn, args)).rejects.toThrow('NOT_ALLOWED')
  await owner.rpc('parent_lock')
  await expect(owner.rpc('approve_task', { p_task_id })).rejects.toThrow('PARENT_LOCKED')
})

test('another home cannot reach anything', async () => {
  const { owner, kids: [a] } = await home()
  const other = await home()
  const p_task_id = await newTask(owner)
  const { chore_id } = await task(p_task_id)
  const stranger = other.kids[0]
  for (const fn of ['claim_task', 'submit_task', 'release_task'])
    await expect(stranger.rpc(fn, { p_task_id })).rejects.toThrow('NOT_ALLOWED')
  for (const fn of ['approve_task', 'undo_approval'])
    await expect(other.owner.rpc(fn, { p_task_id })).rejects.toThrow('NOT_ALLOWED')
  await expect(other.owner.rpc('reject_task', { p_task_id, p_note: null })).rejects.toThrow('NOT_ALLOWED')
  await expect(other.owner.rpc('assign_task', { p_task_id, p_member_id: stranger.memberId })).rejects.toThrow('NOT_ALLOWED')
  await expect(owner.rpc('assign_task', { p_task_id, p_member_id: stranger.memberId })).rejects.toThrow('NOT_ALLOWED')
  await expect(other.owner.rpc('archive_chore', { p_id: chore_id })).rejects.toThrow('NOT_ALLOWED')
  await expect(other.owner.rpc('save_chore', { p: { ...chore, id: chore_id } })).rejects.toThrow('NOT_ALLOWED')
  expect((await state(other.owner)).tasks).toEqual([])
  expect((await state(a)).tasks).toHaveLength(1)
})

test('editing a chore does not change a task that was taken', async () => {
  const { owner, kids: [a] } = await home()
  const id = await owner.rpc('save_chore', { p: { ...chore, recurrence: 'daily' } })
  const [t] = await tasksOf()
  await a.rpc('claim_task', { p_task_id: t.id })
  await owner.rpc('save_chore', { p: { ...chore, id, name: 'אחר', personalValue: 3, recurrence: 'daily' } })
  expect((await state(owner)).chores).toEqual([{
    id, name: 'אחר', icon: '🍽️', category: 'מטבח', personalValue: 3, groupValue: 5, buyoutPrice: 6, recurrence: 'daily', weekdays: [], needsPhoto: false
  }])
  await a.rpc('submit_task', { p_task_id: t.id })
  await owner.rpc('approve_task', { p_task_id: t.id })
  expect(await balances(a)).toEqual([10, 5])
  expect(await tasksOf()).toHaveLength(1)
})

test('editing a chore changes its task while nobody has taken it', async () => {
  const { owner, kids: [a] } = await home()
  const id = await owner.rpc('save_chore', { p: chore })
  const edited = { ...chore, id, name: 'סירים', icon: '🍳', category: 'בישול', personalValue: 20, groupValue: 8, buyoutPrice: 33 }
  await owner.rpc('save_chore', { p: edited })
  const [t] = await tasksOf()
  expect(t).toMatchObject({ status: 'open', name: 'סירים', icon: '🍳', category: 'בישול', personal_value: 20, group_value: 8, buyout_price: 33 })
  // Another chore's task is left alone.
  const other = await newTask(owner)
  await a.rpc('claim_task', { p_task_id: t.id })
  await owner.rpc('save_chore', { p: { ...edited, name: 'אחר', personalValue: 99 } })
  expect(await task(t.id)).toMatchObject({ name: 'סירים', personal_value: 20 })
  expect(await task(other)).toMatchObject({ name: chore.name, personal_value: 10 })
  await a.rpc('submit_task', { p_task_id: t.id })
  await owner.rpc('approve_task', { p_task_id: t.id })
  expect(await balances(a)).toEqual([20, 8])
  await owner.rpc('save_chore', { p: { ...chore, id: undefined } })
  expect(await task(t.id)).toMatchObject({ status: 'done', personal_value: 20 })
})

test('a parent returns a claimed task to the board, and no coins move', async () => {
  const { owner, kids: [a, b] } = await home()
  const p_task_id = await newTask(owner)
  await expect(owner.rpc('return_task', { p_task_id })).rejects.toThrow('BAD_STATE')
  await owner.rpc('assign_task', { p_task_id, p_member_id: a.memberId })
  await a.rpc('submit_task', { p_task_id })
  await expect(owner.rpc('return_task', { p_task_id })).rejects.toThrow('BAD_STATE')
  await owner.rpc('reject_task', { p_task_id, p_note: 'עוד קצת' })
  await owner.rpc('return_task', { p_task_id })
  expect(await task(p_task_id)).toMatchObject({ status: 'open', assignee_id: null, assigned_by_parent: false, note: null })
  expect(await ledger()).toEqual([])
  expect(await lastNote(a)).toMatchObject({ body: 'ההורים החזירו ללוח את המטלה "כלים"' })
  await b.rpc('claim_task', { p_task_id })
  expect((await task(p_task_id)).assignee_id).toBe(b.memberId)
})

test('only an unlocked parent of the home returns a task', async () => {
  const { owner, kids: [a, b] } = await home()
  const p_task_id = await newTask(owner)
  await a.rpc('claim_task', { p_task_id })
  for (const u of [a, b]) await expect(u.rpc('return_task', { p_task_id })).rejects.toThrow('NOT_ALLOWED')
  const other = await makeHome(db, [])
  await expect(other.owner.rpc('return_task', { p_task_id })).rejects.toThrow('NOT_ALLOWED')
  await owner.rpc('parent_lock')
  await expect(owner.rpc('return_task', { p_task_id })).rejects.toThrow('PARENT_LOCKED')
  expect((await task(p_task_id)).status).toBe('claimed')
})

test('returning a task of a chore that was removed cancels it', async () => {
  const { owner, kids: [a] } = await home()
  const p_task_id = await newTask(owner)
  await a.rpc('claim_task', { p_task_id })
  await owner.rpc('archive_chore', { p_id: (await task(p_task_id)).chore_id })
  await owner.rpc('return_task', { p_task_id })
  expect(await task(p_task_id)).toMatchObject({ status: 'cancelled', assignee_id: null })
})

test('a child whose task moves to another is told, without blame', async () => {
  const { owner, kids: [a, b] } = await home()
  const p_task_id = await newTask(owner)
  await a.rpc('claim_task', { p_task_id })
  await owner.rpc('assign_task', { p_task_id, p_member_id: b.memberId })
  expect(await lastNote(a)).toMatchObject({ body: 'ההורים העבירו את המטלה "כלים", היא כבר לא אצלך' })
  const told = (await notes(b)).length
  await owner.rpc('assign_task', { p_task_id, p_member_id: b.memberId })
  expect((await notes(b)).slice(told).every(n => n.kind === 'assigned')).toBe(true)
})

test('chore input is checked', async () => {
  const { owner } = await home([])
  const bad: unknown[] = [
    { name: ' ' }, { name: 'א'.repeat(61) }, { name: 5 }, { name: null }, { category: '' }, { category: 'א'.repeat(31) },
    { icon: '' }, { icon: null }, { personalValue: -1 }, { personalValue: 10001 }, { personalValue: 1.5 },
    { personalValue: '10' }, { personalValue: undefined }, { groupValue: {} }, { buyoutPrice: 0 }, { buyoutPrice: 'x' },
    { recurrence: 'monthly' }, { recurrence: 1 }, { recurrence: 'weekdays' }, { recurrence: 'weekdays', weekdays: [] },
    { recurrence: 'weekdays', weekdays: [7] }, { recurrence: 'weekdays', weekdays: ['1'] },
    { recurrence: 'weekdays', weekdays: 1 }, { recurrence: 'weekdays', weekdays: [1.5] }, { id: 'nope' }, { id: 7 }
  ]
  for (const over of bad)
    await expect(owner.rpc('save_chore', { p: { ...chore, ...(over as object) } }), JSON.stringify(over)).rejects.toThrow('BAD_INPUT')
  for (const p of [null, '"x"', '[1]', '3'])
    await expect(owner.rpc('save_chore', { p })).rejects.toThrow('BAD_INPUT')
  expect(await tasksOf()).toEqual([])

  await owner.rpc('save_chore', { p: { ...chore, name: ' ' + 'א'.repeat(60) + ' ', personalValue: 0, groupValue: 10000 } })
  await owner.rpc('save_chore', { p: { ...chore, personalValue: 10000, buyoutPrice: null, id: null } })
  const saved = (await state(owner)).chores
  expect(saved.map((c: any) => [c.name.length, c.buyoutPrice])).toEqual([[60, 1], [4, 10000]])
})

test('recurring chores do not pile up', async () => {
  const { owner, kids: [a] } = await home()
  await owner.rpc('save_chore', { p: { ...chore, recurrence: 'daily' } })
  await db.sql('delete from public.tasks')
  const [{ id: house }] = await db.sql('select id from public.households')
  const spawn = (d: string) => db.sql('select app.spawn_tasks($1, $2)', [house, d])
  await spawn('2030-01-06')
  await spawn('2030-01-07')
  expect(await tasksOf()).toHaveLength(1)

  const [t] = await tasksOf()
  await a.rpc('claim_task', { p_task_id: t.id })
  await a.rpc('submit_task', { p_task_id: t.id })
  await owner.rpc('approve_task', { p_task_id: t.id })
  await spawn('2030-01-06')
  expect(await tasksOf()).toHaveLength(1)
  await Promise.all([spawn('2030-01-08'), spawn('2030-01-08'), spawn('2030-01-09')])
  expect(await tasksOf()).toHaveLength(2)
  // Undoing an old approval leaves two live tasks, which must not break anything.
  await owner.rpc('undo_approval', { p_task_id: t.id })
  await spawn('2030-01-10')
  expect(await tasksOf()).toHaveLength(2)

  await db.sql('delete from public.ledger')
  await db.sql('delete from public.tasks')
  await db.sql(`update public.chores set recurrence='weekdays', weekdays='{0,3}'`)
  const made: string[] = []
  for (let day = 6; day <= 12; day++) {
    const d = `2030-01-${String(day).padStart(2, '0')}`
    await spawn(d)
    if ((await tasksOf()).length) made.push(d)
    await db.sql('delete from public.tasks')
  }
  expect(made).toEqual(['2030-01-06', '2030-01-09'])
})

test('a once chore gets one task and is archived when it is done', async () => {
  const { owner, kids: [a] } = await home()
  const p_task_id = await submitted(owner, a)
  const [{ id: house }] = await db.sql('select id from public.households')
  await db.sql('select app.spawn_tasks($1, $2)', [house, '2030-01-06'])
  expect(await tasksOf()).toHaveLength(1)
  await owner.rpc('approve_task', { p_task_id })
  expect((await state(owner)).chores).toEqual([])
  const { chore_id } = await task(p_task_id)
  await expect(owner.rpc('save_chore', { p: { ...chore, id: chore_id } })).rejects.toThrow('BAD_STATE')
})

test('undoing the approval of a once chore brings the chore back', async () => {
  const { owner, kids: [a] } = await home()
  const p_task_id = await submitted(owner, a)
  await owner.rpc('approve_task', { p_task_id })
  await owner.rpc('undo_approval', { p_task_id })
  expect((await state(owner)).chores).toHaveLength(1)
  expect((await state(a)).tasks).toMatchObject([{ id: p_task_id, status: 'claimed' }])
  await a.rpc('release_task', { p_task_id })
  expect((await task(p_task_id)).status).toBe('open')
  expect(await tasksOf()).toHaveLength(1)
})

test('a task of an archived chore is cancelled instead of going back to the board', async () => {
  const { owner, kids: [a, b] } = await home()
  const held = async (kid: Person) => {
    const p_task_id = await newTask(owner)
    await kid.rpc('claim_task', { p_task_id })
    await owner.rpc('archive_chore', { p_id: (await task(p_task_id)).chore_id })
    return p_task_id
  }
  const cancelled = { status: 'cancelled', assignee_id: null }

  const released = await held(a)
  await a.rpc('release_task', { p_task_id: released })
  expect(await task(released)).toMatchObject(cancelled)

  const promoted = await held(a)
  await owner.rpc('set_member_role', { p_member_id: a.memberId, p_role: 'parent' })
  expect(await task(promoted)).toMatchObject(cancelled)

  const removed = await held(b)
  await owner.rpc('remove_member', { p_member_id: b.memberId })
  expect(await task(removed)).toMatchObject(cancelled)
})

test('a release racing an archive leaves nothing on the board', async () => {
  const { owner, kids: [a] } = await home()
  for (let i = 0; i < 10; i++) {
    const p_task_id = await newTask(owner)
    await a.rpc('claim_task', { p_task_id })
    const p_id = (await task(p_task_id)).chore_id
    const r = await Promise.allSettled([a.rpc('release_task', { p_task_id }), owner.rpc('archive_chore', { p_id })])
    expect(r.map(x => x.status)).toEqual(['fulfilled', 'fulfilled'])
    expect((await task(p_task_id)).status).toBe('cancelled')
  }
})

test('a recurring chore that becomes once gets exactly one more task', async () => {
  const { owner, kids: [a] } = await home()
  const [{ id: house }] = await db.sql('select id from public.households')
  const spawn = (d: string) => db.sql('select app.spawn_tasks($1, $2)', [house, d])
  const finish = async (p_task_id: string) => {
    await a.rpc('submit_task', { p_task_id })
    await owner.rpc('approve_task', { p_task_id })
  }
  for (const oldTaskIsLive of [false, true]) {
    const id = await owner.rpc('save_chore', { p: { ...chore, recurrence: 'daily' } })
    const made = () => db.sql('select id from public.tasks where chore_id=$1 order by created_on', [id])
    const [{ id: old }] = await made()
    await a.rpc('claim_task', { p_task_id: old })
    if (!oldTaskIsLive) await finish(old)

    await owner.rpc('save_chore', { p: { ...chore, id } })
    if (oldTaskIsLive) {
      await spawn('2030-01-06')
      expect(await made()).toHaveLength(1)
      await finish(old)
      expect((await state(owner)).chores.map((c: any) => c.id)).toContain(id)
    }
    await spawn('2030-01-07')
    const [, one] = await made()
    await a.rpc('claim_task', { p_task_id: one.id })
    await finish(one.id)
    await spawn('2030-01-08')
    expect(await made()).toHaveLength(2)
    expect((await state(owner)).chores.map((c: any) => c.id)).not.toContain(id)
  }
})

test('a claim on a taken task does not wait for the member row', async () => {
  const { owner, kids: [a] } = await home()
  const p_task_id = await newTask(owner)
  await a.rpc('claim_task', { p_task_id })
  // A removal holds the member row while it waits for the member's tasks.
  const removal = await db.connect()
  try {
    await removal.query('begin')
    await removal.query('select from public.members where id=$1 for update', [a.memberId])
    const claim = a.rpc('claim_task', { p_task_id }).then(() => 'claimed', e => e.message)
    const waited = new Promise(r => setTimeout(r, 1000, 'waited'))
    expect(await Promise.race([claim, waited])).toBe('TASK_TAKEN')
  } finally {
    await removal.query('rollback')
    removal.release()
  }
})

test('archiving cancels open tasks but not held ones', async () => {
  const { owner, kids: [a] } = await home()
  const open = await newTask(owner)
  const held = await newTask(owner)
  await a.rpc('claim_task', { p_task_id: held })
  for (const id of [open, held]) await owner.rpc('archive_chore', { p_id: (await task(id)).chore_id })
  expect((await task(open)).status).toBe('cancelled')
  expect((await state(owner)).tasks).toMatchObject([{ id: held, status: 'claimed' }])
  expect((await state(owner)).chores).toEqual([])
  await expect(a.rpc('claim_task', { p_task_id: open })).rejects.toThrow('TASK_TAKEN')
})

test('removing a child reopens their unfinished tasks', async () => {
  const { owner, kids: [a, b] } = await home()
  const done = await submitted(owner, a)
  await owner.rpc('approve_task', { p_task_id: done })
  const claimed = await newTask(owner)
  await owner.rpc('assign_task', { p_task_id: claimed, p_member_id: a.memberId })
  const waiting = await submitted(owner, a)
  const buyout = await newTask(owner)
  await db.sql(`update public.tasks set status='buyout_requested', assignee_id=$2, note='x' where id=$1`, [buyout, a.memberId])
  const theirs = await newTask(owner)
  await b.rpc('claim_task', { p_task_id: theirs })

  await owner.rpc('remove_member', { p_member_id: a.memberId })
  for (const id of [claimed, waiting, buyout])
    expect(await task(id)).toMatchObject({ status: 'open', assignee_id: null, note: null, assigned_by_parent: false, submitted_at: null })
  expect(await task(done)).toMatchObject({ status: 'done', assignee_id: a.memberId })
  expect((await task(theirs)).status).toBe('claimed')
  expect(await ledger()).toHaveLength(2)
  expect((await state(b)).balances).toEqual({ personal: { [b.memberId]: 0 }, group: 5 })

  await owner.rpc('set_member_role', { p_member_id: b.memberId, p_role: 'parent' })
  expect(await task(theirs)).toMatchObject({ status: 'open', assignee_id: null })
})

test('a claim racing a removal leaves nothing stuck', async () => {
  const { owner, kids } = await home(['א', 'ב', 'ג', 'ד', 'ה'])
  for (const kid of kids) {
    const p_task_id = await newTask(owner)
    await Promise.allSettled([kid.rpc('claim_task', { p_task_id }), owner.rpc('remove_member', { p_member_id: kid.memberId })])
    expect(await task(p_task_id)).toMatchObject({ status: 'open', assignee_id: null })
  }
})

test('the board shows live tasks and a week of finished ones', async () => {
  const { owner, kids: [a] } = await home()
  const recent = await submitted(owner, a)
  const old = await submitted(owner, a)
  for (const p_task_id of [recent, old]) await owner.rpc('approve_task', { p_task_id })
  await db.sql(`update public.tasks set done_at = now() - interval '8 days' where id=$1`, [old])
  const open = await newTask(owner)
  const s = await state(a)
  expect(s.tasks.map((t: any) => t.id).sort()).toEqual([recent, open].sort())
  expect(s.tasks.find((t: any) => t.id === open)).toEqual({
    id: open, choreId: (await task(open)).chore_id, name: 'כלים', icon: '🍽️', category: 'מטבח', personalValue: 10,
    groupValue: 5, buyoutPrice: 20, status: 'open', assigneeId: null, assignedByParent: false, note: null, submittedAt: null,
    needsPhoto: false, hasPhoto: false
  })
  expect(s).not.toHaveProperty('chores')
})

test('weeks start on Sunday in Israel', async () => {
  const week = async (at: string) => (await db.sql('select app.week_of($1) w', [at]))[0].w
  expect(await week('2030-01-05T23:30:00+02:00')).toBe('2029-12-30')
  expect(await week('2030-01-06T00:10:00+02:00')).toBe('2030-01-06')
  expect(await week('2030-01-12T21:59:00Z')).toBe('2030-01-06')
})

test('the right people are told', async () => {
  const { owner, kids: [a], parent2 } = await home(['נועה'], true)
  const p_task_id = await newTask(owner)
  await owner.rpc('assign_task', { p_task_id, p_member_id: a.memberId })
  expect(await lastNote(a)).toMatchObject({ kind: 'assigned', body: expect.stringContaining('כלים') })
  await a.rpc('submit_task', { p_task_id })
  for (const p of [owner, parent2])
    expect(await lastNote(p)).toMatchObject({ kind: 'approval', body: expect.stringContaining('נועה') })
  await owner.rpc('reject_task', { p_task_id, p_note: 'שוב' })
  expect(await lastNote(a)).toMatchObject({ kind: 'rejected', body: expect.stringContaining('שוב') })
  await a.rpc('submit_task', { p_task_id })
  await owner.rpc('approve_task', { p_task_id })
  expect(await lastNote(a)).toMatchObject({ kind: 'good_news', body: expect.stringMatching(/10 🪙.*5 💎/) })
})

test('clients cannot touch the tables', async () => {
  for (const t of ['chores', 'tasks', 'ledger'])
    for (const role of ['anon', 'authenticated'])
      await expect(db.sqlAs(role, `select * from public.${t}`)).rejects.toThrow('permission denied')
  await expect(db.asUser().rpc('claim_task', { p_task_id: '00000000-0000-0000-0000-000000000000' })).rejects.toThrow('NOT_ALLOWED')
  await expect(db.sqlAs('anon', `select public.claim_task(gen_random_uuid())`)).rejects.toThrow('permission denied')
})
