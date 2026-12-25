// Migration 012: avatars, goals, statistics and doing many things at once.
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { freshDb, makeHome, type Db, type Person, type User } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
/** Transactions left open, which a failed test may not have ended. */
const open = new Set<() => Promise<void>>()
afterEach(async () => {
  for (const drop of open) await drop()
  await db.close()
})

const chore = { name: 'כלים', icon: '🍽️', category: 'מטבח', personalValue: 10, groupValue: 5, recurrence: 'once' }
const drink = { name: 'משקה', icon: '🥤', kind: 'personal', price: 10 }
const state = (u: User) => u.rpc('get_state')
const count = async (table: string) => (await db.sql(`select count(*)::int n from ${table}`))[0].n as number
const taskOf = async (choreId: string) => (await db.sql('select id from public.tasks where chore_id = $1', [choreId]))[0].id as string
const balances = async (u: Person) => {
  const { balances: b } = await state(u)
  return [b.personal[u.memberId], b.group]
}

async function claimed(parent: User, kid: Person, over: object = {}) {
  const p_task_id = await taskOf(await parent.rpc('save_chore', { p: { ...chore, ...over } }))
  await kid.rpc('claim_task', { p_task_id })
  return p_task_id
}
async function submitted(parent: User, kid: Person, over: object = {}) {
  const p_task_id = await claimed(parent, kid, over)
  await kid.rpc('submit_task', { p_task_id })
  return p_task_id
}
const approveAll = (u: User, p_task_ids: (string | null)[] | null) => u.rpc('approve_tasks', { p_task_ids })

/** Runs one call in a transaction left open, so that others can be made to meet it. */
async function held(u: User, text: string, params: unknown[]) {
  const c = await db.connect()
  const end = async (how = 'commit') => {
    open.delete(drop)
    await c.query(how)
    c.release()
  }
  const drop = () => end('rollback')
  open.add(drop)
  await c.query('begin')
  await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: u.id })])
  await c.query(text, params)
  return { query: (sql: string, args: unknown[]) => c.query(sql, args), end: () => end() }
}
const stillWaiting = (p: Promise<unknown>) =>
  Promise.race([p.then(() => false, () => false), new Promise(r => setTimeout(r, 300, true))])

// ------------------------------------------------------------------------- avatars

describe('avatars', () => {
  const avatarOf = async (viewer: User, who: Person) => (await state(viewer)).members.find((m: any) => m.id === who.memberId).avatar

  test('everyone picks their own, all see it, and it can be taken off', async () => {
    const { owner, kids: [a, b] } = await makeHome(db, ['נועה', 'איתי'])
    expect(await avatarOf(b, a)).toBeNull()
    await db.sql('truncate realtime.sent')
    await a.rpc('set_avatar', { p_avatar: '🦊' })
    expect(await count('realtime.sent')).toBe(1)
    await owner.rpc('parent_lock')
    await owner.rpc('set_avatar', { p_avatar: '🦉' })
    expect([await avatarOf(b, a), await avatarOf(b, owner), await avatarOf(b, b)]).toEqual(['🦊', '🦉', null])
    await a.rpc('set_avatar', { p_avatar: null })
    expect(await avatarOf(b, a)).toBeNull()
  })

  test('only one of those there are, and only for a member', async () => {
    const { kids: [a], join_code } = await makeHome(db, ['נועה'])
    for (const p_avatar of ['💩', '', 'x', '🦊🦊', '<b>']) await expect(a.rpc('set_avatar', { p_avatar })).rejects.toThrow('BAD_INPUT')
    const waiting = await db.member()
    await expect(waiting.rpc('set_avatar', { p_avatar: '🦊' })).rejects.toThrow('NOT_ALLOWED')
    await waiting.rpc('join_household', { p_code: join_code, p_name: 'דן' })
    await expect(waiting.rpc('set_avatar', { p_avatar: '🦊' })).rejects.toThrow('NOT_ALLOWED')
  })

  test('someone who is being removed does not change it', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const removal = await held(owner, 'select public.remove_member($1)', [a.memberId])
    const change = a.rpc('set_avatar', { p_avatar: '🦊' })
    change.catch(() => {})
    expect(await stillWaiting(change)).toBe(true)
    await removal.end()
    await expect(change).rejects.toThrow('NOT_ALLOWED')
  })

  test('someone who left and came back has it still', async () => {
    const { owner, kids: [a], join_code } = await makeHome(db, ['נועה'])
    await a.rpc('set_avatar', { p_avatar: '🦊' })
    await owner.rpc('remove_member', { p_member_id: a.memberId })
    await a.rpc('join_household', { p_code: join_code, p_name: 'נועה' })
    await owner.rpc('decide_member', { p_member_id: a.memberId, p_approve: true, p_role: 'child', p_gender: 'female' })
    expect(await avatarOf(owner, a)).toBe('🦊')
  })
})

// ------------------------------------------------------------------------- goals

describe('a goal', () => {
  const goal = async (u: User) => (await state(u)).goalPrizeId

  test('is a personal prize that the child picks, changes and clears, and only they see it', async () => {
    const { owner, kids: [a, b] } = await makeHome(db, ['נועה', 'איתי'])
    const [one, two] = [await owner.rpc('save_prize', { p: drink }), await owner.rpc('save_prize', { p: { ...drink, name: 'גלידה' } })]
    expect(await goal(a)).toBeNull()
    await db.sql('truncate realtime.sent')
    await a.rpc('set_goal', { p_prize_id: one })
    expect(await count('realtime.sent')).toBe(1)
    expect([await goal(a), await goal(b)]).toEqual([one, null])
    expect(await state(owner)).not.toHaveProperty('goalPrizeId')
    await a.rpc('set_goal', { p_prize_id: two })
    expect(await goal(a)).toBe(two)
    await a.rpc('set_goal', { p_prize_id: null })
    expect(await goal(a)).toBeNull()
  })

  test('cannot be a prize that is unknown, of another home, of the family or gone, nor a parent\'s', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const other = await makeHome(db, [])
    const set = (u: User, p_prize_id: string | null) => u.rpc('set_goal', { p_prize_id })
    const mine = await owner.rpc('save_prize', { p: drink })
    await set(a, mine)
    await expect(set(a, randomUUID())).rejects.toThrow('BAD_INPUT')
    await expect(set(a, await other.owner.rpc('save_prize', { p: drink }))).rejects.toThrow('BAD_INPUT')
    await expect(set(a, await owner.rpc('save_prize', { p: { ...drink, kind: 'family' } }))).rejects.toThrow('BAD_STATE')
    const gone = await owner.rpc('save_prize', { p: { ...drink, name: 'גלידה' } })
    await owner.rpc('archive_prize', { p_id: gone })
    await expect(set(a, gone)).rejects.toThrow('BAD_STATE')
    await expect(set(owner, mine)).rejects.toThrow('NOT_ALLOWED')
    await expect(set(owner, null)).rejects.toThrow('NOT_ALLOWED')
    expect(await goal(a)).toBe(mine)
  })

  test('is no longer one when its prize is removed or is the family\'s, and stays when it is changed or bought', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const id = await owner.rpc('save_prize', { p: drink })
    await a.rpc('set_goal', { p_prize_id: id })
    await owner.rpc('save_prize', { p: { ...drink, id, name: 'משקה גדול', price: 20 } })
    expect(await goal(a)).toBe(id)
    await db.sql(`insert into public.ledger (household_id, wallet, member_id, amount, kind)
      select household_id, 'personal', id, 100, 'earn' from public.members where id = $1`, [a.memberId])
    await a.rpc('buy_prize', { p_prize_id: id, p_request_id: randomUUID() })
    expect(await goal(a)).toBe(id)

    await db.sql(`update public.prizes set kind = 'family' where id = $1`, [id])
    expect(await goal(a)).toBeNull()
    await db.sql(`update public.prizes set kind = 'personal' where id = $1`, [id])
    await owner.rpc('archive_prize', { p_id: id })
    expect(await goal(a)).toBeNull()
  })

  test('waits for a parent who is removing the prize', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const id = await owner.rpc('save_prize', { p: drink })
    const removal = await held(owner, 'select public.archive_prize($1)', [id])
    const set = a.rpc('set_goal', { p_prize_id: id })
    set.catch(() => {})
    expect(await stillWaiting(set)).toBe(true)
    await removal.end()
    await expect(set).rejects.toThrow('BAD_STATE')
  })

  test('is nobody\'s once the child is a parent', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    await a.rpc('set_goal', { p_prize_id: await owner.rpc('save_prize', { p: drink }) })
    await owner.rpc('set_member_role', { p_member_id: a.memberId, p_role: 'parent' })
    expect(await state(a)).not.toHaveProperty('goalPrizeId')
  })
})

// ------------------------------------------------------------------------- approving many

describe('approve_tasks', () => {
  test('does to each what approve_task does', async () => {
    const run = async (approve: (u: User, ids: string[]) => Promise<unknown>) => {
      const { owner, kids: [a, b] } = await makeHome(db, ['נועה', 'איתי'])
      const ids = [await submitted(owner, a), await submitted(owner, b, { name: 'זבל', personalValue: 7, groupValue: 0 }),
        await submitted(owner, a, { name: 'שולחן', personalValue: 0, groupValue: 3, recurrence: 'daily' })]
      await approve(owner, ids)
      const of = (text: string) => db.sql(text, [owner.memberId])
      return {
        ledger: await of(`select m.name, l.wallet, l.amount, l.kind, l.week_start, t.name as task from public.ledger l
          join public.members m on m.id = l.member_id join public.tasks t on t.id = l.task_id
          where l.household_id = (select household_id from public.members where id = $1) order by t.name, l.wallet`),
        tasks: await of(`select t.name, t.status, t.counted_week, t.done_at is not null as stamped, c.archived
          from public.tasks t join public.chores c on c.id = t.chore_id
          where t.household_id = (select household_id from public.members where id = $1) order by t.name`),
        told: await of(`select m.name, n.kind, n.title, n.body from public.notifications n join public.members m on m.id = n.member_id
          where m.household_id = (select household_id from public.members where id = $1) and m.role = 'child' order by m.name, n.body`)
      }
    }
    const single = await run(async (u, ids) => { for (const p_task_id of ids) await u.rpc('approve_task', { p_task_id }) })
    const batch = await run(async (u, ids) => expect(await approveAll(u, ids)).toEqual({ approved: 3 }))
    expect(single.ledger).toHaveLength(4)
    expect(batch).toEqual(single)
  })

  test('skips what is not waiting, of another home, unknown or said twice, and tells the phones once', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const other = await makeHome(db, ['דן'])
    const waiting = [await submitted(owner, a), await submitted(owner, a)]
    const done = await submitted(owner, a)
    await owner.rpc('approve_task', { p_task_id: done })
    const theirs = await submitted(other.owner, other.kids[0])
    await db.sql('truncate realtime.sent')
    expect(await approveAll(owner, [done, await claimed(owner, a), theirs, randomUUID(), null, ...waiting, ...waiting])).toEqual({ approved: 2 })
    expect(await balances(a)).toEqual([30, 15])
    expect(await balances(other.kids[0])).toEqual([0, 0])
    await db.sql('truncate realtime.sent')
    expect(await approveAll(owner, waiting)).toEqual({ approved: 0 })
    expect(await approveAll(owner, [])).toEqual({ approved: 0 })
    expect(await balances(a)).toEqual([30, 15])
  })

  test('sends one change for all of them', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const ids = [await submitted(owner, a), await submitted(owner, a), await submitted(owner, a)]
    await db.sql('truncate realtime.sent')
    await approveAll(owner, ids)
    expect(await count('realtime.sent')).toBe(1)
  })

  test('takes 50 and no more, from an open parents\' area', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const ids = Array.from({ length: 50 }, () => randomUUID())
    expect(await approveAll(owner, ids)).toEqual({ approved: 0 })
    await expect(approveAll(owner, [...ids, randomUUID()])).rejects.toThrow('BAD_INPUT')
    await expect(approveAll(owner, null)).rejects.toThrow('BAD_INPUT')
    await expect(approveAll(a, ids)).rejects.toThrow('NOT_ALLOWED')
    await owner.rpc('parent_lock')
    await expect(approveAll(owner, ids)).rejects.toThrow('PARENT_LOCKED')
  })

  test('two parents who approve overlapping lists at once pay every task once', async () => {
    const { owner, parent2, kids } = await makeHome(db, ['נועה', 'איתי'], true)
    let paid = 0
    for (let round = 0; round < 6; round++) {
      const ids: string[] = []
      for (let i = 0; i < 8; i++) ids.push(await submitted(owner, kids[i % 2]))
      const busy = await claimed(owner, kids[0])
      const answers = await Promise.all([
        approveAll(owner, ids.slice(0, 6)), approveAll(parent2, ids.slice(2).reverse()),
        parent2.rpc('approve_task', { p_task_id: ids[4] }).then(() => ({ approved: 1 }), e => {
          expect(e.message).toBe('BAD_STATE')
          return { approved: 0 }
        }),
        approveAll(owner, [...ids].reverse()),
        // And the children go on meanwhile.
        kids[0].rpc('release_task', { p_task_id: busy }).then(() => ({ approved: 0 })),
        ...kids.map(k => k.rpc('set_avatar', { p_avatar: '🦊' }).then(() => ({ approved: 0 })))
      ])
      expect(answers.reduce((sum, x) => sum + x.approved, 0)).toBe(8)
      paid += 8
    }
    expect(await db.sql(`select count(*)::int n, count(distinct (task_id, wallet))::int once from public.ledger`))
      .toEqual([{ n: paid * 2, once: paid * 2 }])
    expect((await balances(kids[0]))[1]).toBe(paid * 5)
  })

  test('a task sent back, or whose child is removed, meanwhile is not paid', async () => {
    const { owner, parent2, kids: [a, b] } = await makeHome(db, ['נועה', 'איתי'], true)
    const [back, gone, fine] = [await submitted(owner, a), await submitted(owner, b), await submitted(owner, a)]
    for (const [sql, params] of [
      ['select public.reject_task($1, null)', [back]],
      ['select public.remove_member($1)', [b.memberId]]
    ] as const) {
      const first = await held(owner, sql, [...params])
      const all = approveAll(parent2, sql.includes('reject') ? [back] : [back, gone, fine])
      expect(await stillWaiting(all)).toBe(true)
      await first.end()
      expect(await all).toEqual({ approved: sql.includes('reject') ? 0 : 1 })
    }
    expect(await db.sql('select distinct task_id from public.ledger')).toEqual([{ task_id: fine }])
  })

  // Giving a task back takes the task's row and then its chore's. A one-off chore can have two tasks
  // on the way, once an approval is undone. So the approvals must hold every task before any chore.
  test('does not deadlock with a child who gives a task of the same chore back', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const [low, high] = [randomUUID(), randomUUID()].sort()
    const choreId = await owner.rpc('save_chore', { p: chore })
    await db.sql('delete from public.tasks')
    for (const [id, status, on] of [[low, 'submitted', '2026-01-01'], [high, 'claimed', '2026-01-02']])
      await db.sql(`insert into public.tasks (id, household_id, chore_id, name, icon, category, personal_value, group_value,
          buyout_price, status, assignee_id, submitted_at, created_on)
        select $1, household_id, id, name, icon, category, personal_value, group_value, buyout_price, $2, $3,
          case when $2 = 'submitted' then now() end, $4 from public.chores where id = $5`, [id, status, a.memberId, on, choreId])
    const child = await held(a, 'select from public.tasks where id = $1 for update', [high])
    const all = approveAll(owner, [low, high])
    all.catch(() => {})
    expect(await stillWaiting(all)).toBe(true)
    await child.query('select public.release_task($1)', [high])
    await child.end()
    expect(await all).toEqual({ approved: 1 })
  })
})

// ------------------------------------------------------------------------- adding many

describe.each([
  ['add_chores', 'p_chores', 'chores', 'save_chore', 'archive_chore', chore],
  ['add_prizes', 'p_prizes', 'prizes', 'save_prize', 'archive_prize', drink]
] as const)('%s', (fn, arg, table, save, archive, item) => {
  const add = (u: User, items: unknown) => u.rpc(fn, { [arg]: items })
  const named = (...names: unknown[]) => names.map(name => ({ ...item, name }))
  const rows = async () => (await db.sql(`select name from public.${table} order by name`)).map(r => r.name)

  test('adds each as the form does, and tells the phones once', async () => {
    const { owner } = await makeHome(db, [])
    const other = await makeHome(db, [])
    await db.sql('truncate realtime.sent')
    expect(await add(owner, named('א', ' ב '))).toEqual({ added: 2 })
    expect(await count('realtime.sent')).toBe(1)
    for (const p of named('א', ' ב ')) await other.owner.rpc(save, { p })
    const what = async (u: User) => (await state(u))[table].map(({ id, ...x }: any) => x)
    expect(await what(owner)).toHaveLength(2)
    expect(await what(owner)).toEqual(await what(other.owner))
    const tasks = async (u: User) => (await state(u)).tasks.map(({ id, choreId, ...x }: any) => x)
    expect(await tasks(owner)).toEqual(await tasks(other.owner))
    expect(await tasks(owner)).toHaveLength(table === 'chores' ? 2 : 0)
  })

  test('skips a name that is there, or comes twice, but not one that was removed or is another home\'s', async () => {
    const { owner } = await makeHome(db, [])
    await makeHome(db, []).then(other => add(other.owner, named('ד')))
    await owner.rpc(save, { p: { ...item, name: 'א' } })
    await owner.rpc(archive, { p_id: await owner.rpc(save, { p: { ...item, name: 'ב' } }) })
    expect(await add(owner, named(' א ', 'ב', 'ג', 'ג\n', 'ד'))).toEqual({ added: 3 })
    expect(await rows()).toEqual(['א', 'ב', 'ב', 'ג', 'ד', 'ד'])
  })

  test('a second tap, or one after a lost answer, adds nothing', async () => {
    const { owner, parent2 } = await makeHome(db, [], true)
    const list = named('א', 'ב', 'ג')
    const answers = await Promise.all([add(owner, list), add(owner, list), add(parent2, [...list].reverse())])
    expect(answers.map(x => x.added).sort()).toEqual([0, 0, 3])
    await db.sql('truncate realtime.sent')
    expect(await add(owner, list)).toEqual({ added: 0 })
    expect(await rows()).toEqual(['א', 'ב', 'ג'])
  })

  test('one bad item, even one that would be skipped, and nothing is added', async () => {
    const { owner } = await makeHome(db, [])
    await add(owner, named('יש'))
    const bad = table === 'chores' ? { personalValue: -1 } : { price: 0 }
    for (const last of [named('')[0], { ...item, ...bad }, { ...item, name: 'יש', ...bad }, { ...item, icon: undefined }, 'x', null, [item]])
      await expect(add(owner, [...named('א'), last]), JSON.stringify(last)).rejects.toThrow('BAD_INPUT')
    for (const list of [null, {}, 'x', Array.from({ length: 41 }, (_, i) => ({ ...item, name: `${i}` }))])
      await expect(add(owner, list)).rejects.toThrow('BAD_INPUT')
    expect(await rows()).toEqual(['יש'])
    expect(await add(owner, [])).toEqual({ added: 0 })
    expect(await add(owner, Array.from({ length: 40 }, (_, i) => ({ ...item, name: `${i}` })))).toEqual({ added: 40 })
  })

  test('never changes one that exists, whatever ids it is sent', async () => {
    const { owner } = await makeHome(db, [])
    const requestId = randomUUID()
    const id = await owner.rpc(save, { p: { ...item, requestId } })
    expect(await add(owner, [{ ...item, name: 'חדש', id }, { ...item, name: 'חדש 2', requestId }])).toEqual({ added: 2 })
    expect(await rows()).toEqual([item.name, 'חדש', 'חדש 2'].sort())
  })

  test('only from an open parents\' area', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    await expect(add(a, named('א'))).rejects.toThrow('NOT_ALLOWED')
    await owner.rpc('parent_lock')
    await expect(add(owner, named('א'))).rejects.toThrow('PARENT_LOCKED')
  })
})

// ------------------------------------------------------------------------- statistics

describe('statistics', () => {
  const none = { done: 0, doneWeek: 0, streak: 0, bestStreak: 0, categories: 0, titles: 0 }
  const stats = async (viewer: User, who: Person) => (await state(viewer)).stats[who.memberId]

  /** The same, as of another time. */
  const statsAt = async (who: Person, at: string) => (await db.sql(`select app.child_stats(household_id, $2) as s
    from public.members where id = $1`, [who.memberId, at]))[0].s[who.memberId]

  let made = 0
  /** Approved tasks that the child did, marked done at those times. */
  async function did(who: Person, times: string[], over: { category?: string } = {}) {
    const [{ id }] = await db.sql(`insert into public.chores (household_id, name, icon, category, personal_value, group_value,
        buyout_price, recurrence, archived)
      select household_id, 'כלים', '🍽️', $2, 1, 1, 1, 'daily', true from public.members where id = $1 returning id`,
      [who.memberId, over.category ?? 'מטבח'])
    await db.sql(`insert into public.tasks (household_id, chore_id, name, icon, category, personal_value, group_value, buyout_price,
        status, assignee_id, submitted_at, done_at, counted_week, created_on)
      select household_id, id, name, icon, category, 1, 1, 1, 'done', $2, t::timestamptz, t::timestamptz,
        app.week_of(t::timestamptz), '2000-01-01'::date + (row_number() over () + $4)::int
      from public.chores, unnest($3::text[]) t where id = $1`, [id, who.memberId, times, made])
    made += times.length
  }
  const noon = (...days: string[]) => days.map(d => `2026-${d}T12:00:00+02:00`)
  const streaks = async (who: Person, at: string) => {
    const { streak, bestStreak } = await statsAt(who, at)
    return [streak, bestStreak]
  }

  test('start at nothing, are of active children only, and everybody sees them', async () => {
    const { owner, kids: [a, b, c] } = await makeHome(db, ['נועה', 'איתי', 'מיה'])
    await owner.rpc('approve_task', { p_task_id: await submitted(owner, a) })
    await owner.rpc('approve_task', { p_task_id: await submitted(owner, c) })
    await owner.rpc('remove_member', { p_member_id: c.memberId })
    const one = { done: 1, doneWeek: 1, streak: 1, bestStreak: 1, categories: 1, titles: 0 }
    for (const u of [owner, a, b]) expect((await state(u)).stats).toEqual({ [a.memberId]: one, [b.memberId]: none })
    await owner.rpc('set_member_role', { p_member_id: a.memberId, p_role: 'parent' })
    expect((await state(a)).stats).toEqual({ [b.memberId]: none })
  })

  test('are empty in a home with no children', async () => {
    expect((await state((await makeHome(db, [])).owner)).stats).toEqual({})
  })

  test('someone who left and came back has them all', async () => {
    const { owner, kids: [a], join_code } = await makeHome(db, ['נועה'])
    await owner.rpc('approve_task', { p_task_id: await submitted(owner, a) })
    const before = await stats(owner, a)
    await owner.rpc('remove_member', { p_member_id: a.memberId })
    await a.rpc('join_household', { p_code: join_code, p_name: 'נועה' })
    await owner.rpc('decide_member', { p_member_id: a.memberId, p_approve: true, p_role: 'child', p_gender: 'female' })
    expect(await stats(owner, a)).toEqual(before)
  })

  test('count what was approved, not what waits, was undone, or a parent did', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    await submitted(owner, a)
    await claimed(owner, a)
    expect(await stats(a, a)).toEqual(none)

    const bought = await claimed(owner, a, { buyoutPrice: 1 })
    await owner.rpc('assign_task', { p_task_id: bought, p_member_id: a.memberId })
    await db.sql(`insert into public.ledger (household_id, wallet, member_id, amount, kind)
      select household_id, 'personal', id, 100, 'earn' from public.members where id = $1`, [a.memberId])
    await a.rpc('request_buyout', { p_task_id: bought })
    await owner.rpc('decide_buyout', { p_task_id: bought, p_accept: true })
    await owner.rpc('finish_parent_task', { p_task_id: bought })
    expect(await stats(a, a)).toEqual(none)

    const p_task_id = await submitted(owner, a)
    await owner.rpc('approve_task', { p_task_id })
    expect(await stats(a, a)).toMatchObject({ done: 1, doneWeek: 1, streak: 1 })
    await owner.rpc('undo_approval', { p_task_id })
    expect(await stats(a, a)).toEqual(none)
    await a.rpc('submit_task', { p_task_id })
    await owner.rpc('approve_task', { p_task_id })
    expect(await stats(a, a)).toMatchObject({ done: 1, doneWeek: 1, streak: 1, bestStreak: 1 })
  })

  test('kinds, the week as the ranking has it, and weeks with a title', async () => {
    const { kids: [a, b] } = await makeHome(db, ['נועה', 'איתי'])
    // Sunday 4 January starts a week. The first of these is still in the week before.
    await did(a, noon('01-03', '01-04', '01-05'))
    await did(a, noon('01-05'), { category: 'כביסה' })
    await did(b, noon('01-05'))
    for (const week of ['2025-12-21', '2025-12-28'])
      await db.sql(`insert into public.week_results (household_id, week_start) select household_id, $2 from public.members where id = $1`, [a.memberId, week])
    for (const [week, category, who] of [['2025-12-21', null, a], ['2025-12-28', null, a], ['2025-12-28', 'מטבח', a], ['2025-12-28', null, b]] as const)
      await db.sql(`insert into public.titles (household_id, week_start, category, member_id)
        select household_id, $2, $3, id from public.members where id = $1`, [who.memberId, week, category])
    expect(await statsAt(a, noon('01-06')[0])).toMatchObject({ done: 4, doneWeek: 3, categories: 2, titles: 2 })
    expect(await statsAt(b, noon('01-06')[0])).toMatchObject({ done: 1, doneWeek: 1, categories: 1, titles: 1 })
    expect(await statsAt(a, noon('01-11')[0])).toMatchObject({ done: 4, doneWeek: 0 })
  })

  // In January 2026 the Saturdays are 3, 10, 17, 24 and 31.
  test('a streak counts days, not tasks, and today is not over', async () => {
    const { kids: [a] } = await makeHome(db, ['נועה'])
    await did(a, [...noon('01-05', '01-05', '01-06', '01-07'), '2026-01-07T23:00:00+02:00'])
    expect(await streaks(a, '2026-01-07T23:30:00+02:00')).toEqual([3, 3])
    expect(await streaks(a, '2026-01-08T23:59:00+02:00')).toEqual([3, 3])
    expect(await streaks(a, '2026-01-09T00:00:00+02:00')).toEqual([0, 3])
    await did(a, noon('01-09'))
    expect(await streaks(a, noon('01-09')[0])).toEqual([1, 3])
  })

  test('Saturday without a task neither counts nor breaks', async () => {
    const { kids: [a] } = await makeHome(db, ['נועה'])
    await did(a, noon('01-08', '01-09'))
    expect(await streaks(a, noon('01-10')[0])).toEqual([2, 2])
    expect(await streaks(a, noon('01-11')[0])).toEqual([2, 2])
    expect(await streaks(a, noon('01-12')[0])).toEqual([0, 2])
    await did(a, noon('01-11'))
    expect(await streaks(a, noon('01-11')[0])).toEqual([3, 3])
    expect(await streaks(a, noon('01-12')[0])).toEqual([3, 3])
  })

  test('Saturday with a task counts', async () => {
    const { kids: [a] } = await makeHome(db, ['נועה'])
    await did(a, noon('01-09', '01-10'))
    expect(await streaks(a, noon('01-10')[0])).toEqual([2, 2])
    expect(await streaks(a, noon('01-11')[0])).toEqual([2, 2])
    expect(await streaks(a, noon('01-12')[0])).toEqual([0, 2])
    await did(a, noon('01-11'))
    expect(await streaks(a, noon('01-11')[0])).toEqual([3, 3])
  })

  test('Saturday excuses no other day', async () => {
    const { kids: [a, b] } = await makeHome(db, ['נועה', 'איתי'])
    // Without Friday, and without Sunday.
    await did(a, noon('01-08', '01-11'))
    expect(await streaks(a, noon('01-11')[0])).toEqual([1, 1])
    await did(b, noon('01-09', '01-12'))
    expect(await streaks(b, noon('01-12')[0])).toEqual([1, 1])
  })

  test('a late approval counts for the day the task was done', async () => {
    const { owner, kids: [a] } = await makeHome(db, ['נועה'])
    const today = noon('01-08')[0]
    await did(a, noon('01-05', '01-07'))
    const late = await submitted(owner, a)
    await db.sql(`update public.tasks set submitted_at = '2026-01-06T12:00:00+02:00' where id = $1`, [late])
    expect(await streaks(a, today)).toEqual([1, 1])
    await owner.rpc('approve_task', { p_task_id: late })
    expect(await streaks(a, today)).toEqual([3, 3])
    await owner.rpc('undo_approval', { p_task_id: late })
    expect(await streaks(a, today)).toEqual([1, 1])
  })

  test('days are Israel\'s, also over the changes of the clock', async () => {
    const { kids: [a, b] } = await makeHome(db, ['נועה', 'איתי'])
    // Summer time starts on Friday, 27 March 2026: midnight moves from 22:00 to 21:00 UTC.
    await did(a, ['2026-03-26T21:59:00Z', '2026-03-26T22:00:00Z', '2026-03-28T21:30:00Z'])
    // Thursday, Friday, and Sunday.
    expect(await streaks(a, '2026-03-29T20:59:00Z')).toEqual([3, 3])
    expect(await streaks(a, '2026-03-30T20:59:00Z')).toEqual([3, 3])
    expect(await streaks(a, '2026-03-30T21:00:00Z')).toEqual([0, 3])
    // It ends on Sunday, 25 October 2026, a day of 25 hours: midnight moves back to 22:00.
    await did(b, ['2026-10-24T21:00:00Z', '2026-10-25T21:59:00Z', '2026-10-25T22:00:00Z'])
    expect(await streaks(b, '2026-10-26T12:00:00Z')).toEqual([2, 2])
    expect(await streaks(b, '2026-10-27T21:59:00Z')).toEqual([2, 2])
    expect(await streaks(b, '2026-10-27T22:00:00Z')).toEqual([0, 2])
  })

  test('agree with a plain count of days, over a year of random days', async () => {
    const { kids: [a, b] } = await makeHome(db, ['נועה', 'איתי'])
    let seed = 7
    const random = () => (seed = seed * 48271 % 2147483647) / 2147483647
    const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i))
    const text = (i: number) => day(i).toISOString().slice(0, 10)
    for (const kid of [a, b]) {
      const worked = new Set(Array.from({ length: 365 }, (_, i) => i).filter(() => random() < 0.85))
      await did(kid, [...worked].map(i => `${text(i)}T10:00:00Z`))
      const expected = (today: number) => {
        let run = 0, best = 0
        for (let i = 0; i <= today; i++) {
          if (worked.has(i)) best = Math.max(best, ++run)
          else if (day(i).getUTCDay() !== 6 && i !== today) run = 0
        }
        return [run, best]
      }
      for (const today of [364, 365, 366, 367]) expect(await streaks(kid, `${text(today)}T15:00:00Z`), text(today)).toEqual(expected(today))
    }
  })
})

// ------------------------------------------------------------------------- the rest

test('the backup has each member\'s avatar and goal', async () => {
  const { owner, kids: [a] } = await makeHome(db, ['נועה'])
  const id = await owner.rpc('save_prize', { p: drink })
  await a.rpc('set_avatar', { p_avatar: '🦊' })
  await a.rpc('set_goal', { p_prize_id: id })
  const { members } = await owner.rpc('export_household')
  expect(members.map((m: any) => [m.avatar, m.goal_prize_id])).toEqual([[null, null], ['🦊', id]])
})

test('a home can still be deleted', async () => {
  const { owner, kids: [a] } = await makeHome(db, ['נועה'])
  await a.rpc('set_goal', { p_prize_id: await owner.rpc('save_prize', { p: drink }) })
  await db.sql('update public.households set owner_member_id = null')
  await db.sql('delete from public.households')
  expect(await count('public.members')).toBe(0)
})

test('012 goes over a database that is in use since 011, and changes nothing that is there', async () => {
  const migrations = join(import.meta.dirname, '../../supabase/migrations')
  const files = readdirSync(migrations).filter(f => f.endsWith('.sql')).sort()
  const run = (f: string) => db.sql(readFileSync(join(migrations, f), 'utf8'))
  // Back to 011, in the database of this test.
  await db.sql(`drop schema public cascade; drop schema app cascade; create schema public;
    grant usage on schema public to anon, authenticated, service_role`)
  for (const f of files.filter(f => f < '012')) await run(f)

  const { owner, kids: [a, b, c], join_code } = await makeHome(db, ['נועה', 'איתי', 'מיה'], true)
  for (let i = 0; i < 4; i++) await owner.rpc('approve_task', { p_task_id: await submitted(owner, [a, b][i % 2], { personalValue: 100, groupValue: 90 }) })
  const undone = await submitted(owner, a, { recurrence: 'daily' })
  await owner.rpc('approve_task', { p_task_id: undone })
  await owner.rpc('undo_approval', { p_task_id: undone })
  const waiting = await submitted(owner, b)
  const bought = await claimed(owner, a, { buyoutPrice: 3 })
  await a.rpc('request_buyout', { p_task_id: bought })
  await owner.rpc('decide_buyout', { p_task_id: bought, p_accept: true })
  await a.rpc('buy_prize', { p_prize_id: await owner.rpc('save_prize', { p: drink }), p_request_id: randomUUID() })
  await a.rpc('propose_prize', { p_prize_id: await owner.rpc('save_prize', { p: { ...drink, kind: 'family', price: 80 } }), p_request_id: randomUUID() })
  await db.sql(`update public.households set created_at = now() - interval '30 days'`)
  await db.sql('update public.tasks set counted_week = counted_week - 7 where counted_week is not null')
  await db.service('run_schedule', { p_now: new Date().toISOString() })
  await owner.rpc('remove_member', { p_member_id: c.memberId })
  const asker = await db.member()
  await asker.rpc('join_household', { p_code: join_code, p_name: 'דן' })
  await a.rpc('save_push_subscription', { p: { endpoint: 'https://push.example/x', p256dh: 'k', auth: 'a' } })

  const tables = (await db.sql(`select format('%I.%I', schemaname, tablename) as name from pg_tables
    where schemaname in ('public', 'app') order by 1`)).map(t => t.name)
  const all = async () => Object.fromEntries(await Promise.all(tables.map(async t =>
    [t, await db.sql(`select to_jsonb(x) - 'avatar' - 'goal_prize_id' as row from ${t} x order by to_jsonb(x)::text`)])))
  const functions = () => db.sql(`select p.oid::regprocedure::text as name, prorettype::regtype::text as returns, proacl::text,
    prosecdef, proconfig from pg_proc p where pronamespace = 'public'::regnamespace order by 1`)
  const states = () => Promise.all([owner, a, b, c, asker].map(state))
  const before = { functions: await functions(), states: await states(), backup: await owner.rpc('export_household'), tables: await all() }
  expect(before.tables['public.titles'].length).toBeGreaterThan(0)

  await run('012_version_2.sql')

  expect(await all()).toEqual(before.tables)
  // Whatever the site that is live calls is there, as it was. What is new is open to members only.
  const now = await functions()
  expect(now).toEqual(expect.arrayContaining(before.functions))
  const fresh = now.filter(f => !before.functions.some(g => g.name === f.name))
  expect(fresh.map(f => f.name)).toEqual(['add_chores(jsonb)', 'add_prizes(jsonb)', 'approve_tasks(uuid[])', 'set_avatar(text)', 'set_goal(uuid)'])
  const like = before.functions.find(f => f.name === 'approve_task(uuid)')
  for (const f of fresh) expect({ ...f, name: '', returns: '' }).toEqual({ ...like, name: '', returns: '' })
  expect(await db.sql(`select has_schema_privilege('authenticated', 'app', 'usage') as open`)).toEqual([{ open: false }])

  // Everything that was in the state, and more.
  const after = await states()
  const { parentUntil: _u, parentSecondsLeft: _s, ...me } = before.states[0].me
  before.states[0].me = me
  for (const [i, s] of before.states.entries()) expect(after[i]).toMatchObject(s)
  expect(after.map((s, i) => Object.keys(s).filter(k => !(k in before.states[i])).sort())).toEqual(
    [['stats'], ['goalPrizeId', 'stats'], ['goalPrizeId', 'stats'], [], []])
  expect(after[0].stats[a.memberId]).toMatchObject({ done: 2, doneWeek: 0 })
  const { exportedAt: _e, ...backup } = before.backup
  expect(await owner.rpc('export_household')).toMatchObject(backup)

  // And it goes on working.
  await owner.rpc('approve_task', { p_task_id: waiting })
  expect((await state(b)).balances.personal[b.memberId]).toBe(before.states[2].balances.personal[b.memberId] + 10)
})
