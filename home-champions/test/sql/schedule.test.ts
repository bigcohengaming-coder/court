import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db, type Person, type User } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

// Fixed dates around one week that is long over: Sunday 2026-03-01 to Saturday 2026-03-07.
const WEEK = '2026-03-01'
const jerusalem = (local: string) => `${local} Asia/Jerusalem`
const run = (local: string) => db.service('run_schedule', { p_now: jerusalem(local) })

const chore = { name: 'כלים', icon: '🍽️', category: 'מטבח', personalValue: 10, groupValue: 5, recurrence: 'once' }
const state = (u: User) => u.rpc('get_state')

/** A home old enough to have had the weeks that the tests talk about. */
async function home(children = ['נועה', 'איתי'], second = false) {
  const h = await makeHome(db, children, second)
  await db.sql(`update public.households set created_at = '2020-01-01'`)
  return h
}

async function newTask(parent: User, over: object = {}) {
  const choreId = await parent.rpc('save_chore', { p: { ...chore, ...over } })
  return (await db.sql('select id from public.tasks where chore_id=$1', [choreId]))[0].id as string
}

async function submitted(parent: User, kid: Person, over: object = {}, at?: string) {
  const p_task_id = await newTask(parent, over)
  await kid.rpc('claim_task', { p_task_id })
  await kid.rpc('submit_task', { p_task_id })
  if (at) await db.sql('update public.tasks set submitted_at=$2 where id=$1', [p_task_id, jerusalem(at)])
  return p_task_id
}

async function approved(parent: User, kid: Person, over: object = {}, at?: string) {
  const p_task_id = await submitted(parent, kid, over, at)
  await parent.rpc('approve_task', { p_task_id })
  return p_task_id
}

const countedWeek = async (id: string) =>
  (await db.sql('select counted_week from public.tasks where id=$1', [id]))[0].counted_week as string
const weekNow = async () => (await db.sql('select app.week_of(now()) w'))[0].w as string

const notes = (u: Person, kind?: string) => db.sql(
  `select kind, title, body, dedupe_key from public.notifications
   where member_id=$1 and ($2::text is null or kind=$2) order by created_at`, [u.memberId, kind ?? null])
const reminders = async (u: Person, key: 'mine' | 'open') =>
  (await notes(u, 'reminder')).filter(n => n.dedupe_key.startsWith(key + ':')).map(n => n.dedupe_key.split(':')[1])

const storedTitles = () => db.sql(
  `select week_start, category, member_id from public.titles order by week_start, category nulls first, member_id`)

test('spending does not lower rank', async () => {
  const { owner, kids: [a, b] } = await home()
  await approved(owner, a, { personalValue: 30 })
  const drink = await owner.rpc('save_prize', { p: { name: 'משקה', icon: '🥤', kind: 'personal', price: 20 } })
  await a.rpc('buy_prize', { p_prize_id: drink, p_request_id: crypto.randomUUID() })
  const p_task_id = await newTask(owner, { buyoutPrice: 5 })
  await owner.rpc('assign_task', { p_task_id, p_member_id: a.memberId })
  await a.rpc('request_buyout', { p_task_id })
  await owner.rpc('decide_buyout', { p_task_id, p_accept: true })

  const s = await state(b)
  expect(s.balances.personal[a.memberId]).toBe(5)
  const ranks = [{ memberId: a.memberId, coins: 30 }, { memberId: b.memberId, coins: 0 }]
  expect(s.rankings).toEqual({ week: ranks, total: ranks })
})

test('the week ranking drops older weeks, undo lowers both, and ties go by name', async () => {
  const { owner, kids: [a, b, c] } = await home(['ג', 'ב', 'א'])
  await approved(owner, a, {}, '2026-03-03 12:00')
  const task = await approved(owner, b)
  let { rankings } = await state(owner)
  expect(rankings.week.map((r: any) => [r.memberId, r.coins])).toEqual([[b.memberId, 10], [c.memberId, 0], [a.memberId, 0]])
  expect(rankings.total.map((r: any) => [r.memberId, r.coins])).toEqual([[b.memberId, 10], [a.memberId, 10], [c.memberId, 0]])
  await owner.rpc('undo_approval', { p_task_id: task })
  ;({ rankings } = await state(owner))
  expect(rankings.total.map((r: any) => r.coins)).toEqual([10, 0, 0])
})

test('parents are not ranked, nor are children who left', async () => {
  const { owner, kids: [a, b] } = await home(['נועה', 'איתי'], true)
  await approved(owner, b)
  await owner.rpc('remove_member', { p_member_id: b.memberId })
  const { rankings } = await state(owner)
  expect(rankings.week).toEqual([{ memberId: a.memberId, coins: 0 }])
  expect(rankings.total).toEqual([{ memberId: a.memberId, coins: 0 }])
})

test('week boundary is Israeli', async () => {
  const { owner, kids: [a] } = await home()
  // 23:30 on Saturday in Jerusalem is 21:30 UTC; 00:10 on Sunday is still Saturday in UTC.
  const closing = await approved(owner, a, {}, '2026-03-07 23:30')
  const opening = await approved(owner, a, {}, '2026-03-08 00:10')
  expect(await countedWeek(closing)).toBe(WEEK)
  expect(await countedWeek(opening)).toBe('2026-03-08')
})

test('approval after the announcement counts for the new week', async () => {
  const { owner, kids: [a] } = await home()
  const early = await submitted(owner, a, {}, '2026-03-03 12:00')
  const older = await submitted(owner, a, {}, '2026-02-25 12:00')
  await run('2026-03-08 19:00')
  await owner.rpc('approve_task', { p_task_id: early })
  await owner.rpc('approve_task', { p_task_id: older })  // its week was skipped, a later one is out
  expect(await countedWeek(early)).toBe(await weekNow())
  expect(await countedWeek(older)).toBe(await weekNow())
  expect(await storedTitles()).toEqual([])
})

test('titles', async () => {
  const { owner, kids: [a, b, c] } = await home(['נועה', 'איתי', 'מיה'])
  const at = '2026-03-03 12:00'
  await approved(owner, a, {}, at)
  await approved(owner, a, {}, at)
  await approved(owner, b, { category: 'כביסה' }, at)
  await approved(owner, a, { category: 'כביסה' }, at)
  await approved(owner, b, { category: 'חצר' }, at)
  await approved(owner, c, {}, '2026-03-09 12:00')  // the week after

  await run('2026-03-08 18:55')
  expect((await storedTitles()).filter(t => t.week_start === WEEK)).toEqual([])
  expect(await notes(a, 'titles')).toEqual([])

  await run('2026-03-08 19:00')
  // נועה is a girl and איתי a boy.
  const won = (category: string | null, k: Person) => ({ category, memberId: k.memberId, gender: k === a ? 'female' : 'male' })
  const items = [won(null, a), won('חצר', b), won('כביסה', a), won('כביסה', b), won('מטבח', a)]
  const { titles } = await state(c)
  expect(titles.weekStart).toBe(WEEK)
  expect(titles.items).toHaveLength(items.length)
  expect(titles.items).toEqual(expect.arrayContaining(items))
  expect(titles.items[0]).toEqual(items[0])
  for (const p of [owner, a, b, c]) expect(await notes(p, 'titles')).toHaveLength(1)
})

test('a week with nothing done is announced with no titles and no notification', async () => {
  const { kids: [a] } = await home()
  expect((await state(a)).titles).toBeNull()
  await run('2026-03-08 19:00')
  expect((await state(a)).titles).toEqual({ weekStart: WEEK, items: [] })
  expect(await storedTitles()).toEqual([])
  expect(await notes(a, 'titles')).toEqual([])
})

test('only the latest missed week is announced, and none from before the home', async () => {
  const { owner, kids: [a] } = await home()
  await approved(owner, a, {}, '2026-02-25 12:00')
  await approved(owner, a, {}, '2026-03-03 12:00')
  await db.sql(`update public.households set created_at = $1`, [jerusalem('2026-03-08 00:00')])
  await run('2026-03-09 08:00')
  expect(await db.sql('select * from public.week_results')).toEqual([])
  await db.sql(`update public.households set created_at = $1`, [jerusalem('2026-03-07 23:59')])
  await run('2026-03-09 08:00')
  expect((await db.sql('select week_start from public.week_results')).map(r => r.week_start)).toEqual([WEEK])
  expect((await storedTitles()).map(t => t.week_start)).toEqual([WEEK, WEEK])
})

test('running twice, or late, produces each item once', async () => {
  const { owner, kids: [a, b] } = await home()
  await approved(owner, a, {}, '2026-03-03 12:00')
  const p_task_id = await newTask(owner)
  await a.rpc('claim_task', { p_task_id })

  await run('2026-03-09 18:05')  // Sunday was missed altogether
  await run('2026-03-09 18:05')
  await run('2026-03-09 18:20')
  expect(await reminders(a, 'mine')).toEqual(['2026-03-09'])
  expect(await reminders(b, 'mine')).toEqual([])
  expect(await notes(a, 'titles')).toHaveLength(1)
  expect(await storedTitles()).toHaveLength(2)

  await run('2026-03-10 17:59')
  await run('2026-03-10 20:00')  // two hours late is too late
  expect(await reminders(a, 'mine')).toEqual(['2026-03-09'])
  await run('2026-03-11 19:59')
  expect(await reminders(a, 'mine')).toEqual(['2026-03-09', '2026-03-11'])
})

test('a reminder near midnight fires once, under the day it was due', async () => {
  const { owner, kids: [a] } = await home()
  const p_task_id = await newTask(owner)
  await a.rpc('claim_task', { p_task_id })
  await owner.rpc('update_settings', { p_name: 'הבית', p_remind_open_at: '00:00', p_remind_mine_at: '23:30' })
  await run('2026-03-09 23:29')
  await run('2026-03-09 23:58')
  await run('2026-03-10 00:03')
  await run('2026-03-10 01:29')
  expect(await reminders(a, 'mine')).toEqual(['2026-03-09'])
  await run('2026-03-11 01:00')  // the first run since the evening
  expect(await reminders(a, 'mine')).toEqual(['2026-03-09', '2026-03-10'])
})

// Israel moves the clock forward on Friday 2027-03-26 and back on Sunday 2027-10-31, both at 02:00.
test.each([['2027-03-26', '01:30', '02:30'], ['2027-10-31', '01:30', '01:30']])(
  'clock change on %s: each reminder is created exactly once', async (day, open, mine) => {
    const { owner, kids: [a] } = await home()
    const p_task_id = await newTask(owner)
    await a.rpc('claim_task', { p_task_id })
    await newTask(owner)
    await owner.rpc('update_settings', { p_name: 'הבית', p_remind_open_at: open, p_remind_mine_at: '18:00' })
    const every5 = (from: string, to: string) => db.sql(
      `select public.run_schedule(t) from generate_series($1::timestamptz, $2::timestamptz, '5 minutes') t`,
      [from, to])
    const count = async () => [(await reminders(a, 'open')).length, (await reminders(a, 'mine')).length]

    await every5(jerusalem(`${day} 00:00`), jerusalem(`${day} 23:55`))
    expect(await count()).toEqual([1, 1])

    // The same day with the second reminder inside the hour that is skipped or repeated.
    await db.sql(`delete from public.notifications`)
    await owner.rpc('update_settings', { p_name: 'הבית', p_remind_open_at: '18:00', p_remind_mine_at: mine })
    await every5(jerusalem(`${day} 00:00`), jerusalem(`${day} 23:55`))
    expect(await count()).toEqual([1, 1])
  })

test('open-task reminder only when something is open', async () => {
  const { owner, kids: [a, b] } = await home()
  await run('2026-03-09 16:00')
  expect(await reminders(a, 'open')).toEqual([])
  const p_task_id = await newTask(owner)
  await run('2026-03-09 16:05')
  for (const k of [a, b]) expect(await reminders(k, 'open')).toEqual(['2026-03-09'])
  expect(await reminders(owner, 'open')).toEqual([])
  await a.rpc('claim_task', { p_task_id })
  await run('2026-03-10 16:00')
  expect(await reminders(b, 'open')).toEqual(['2026-03-09'])
})

test('the schedule puts the day\'s tasks on the board and tells phones only when something changed', async () => {
  const { owner } = await home()
  await owner.rpc('save_chore', { p: { ...chore, recurrence: 'daily' } })
  await db.sql(`update public.tasks set status = 'done'`)
  await db.sql('delete from realtime.sent')
  const sent = async () => (await db.sql('select count(*)::int n from realtime.sent'))[0].n
  // Two days ahead of the real clock, so that it is a new day for the chore.
  const [{ day }] = await db.sql(`select ((now() at time zone 'Asia/Jerusalem')::date + 2)::text as day`)
  await run('2026-03-08 19:00')  // announcing a week is a change
  expect(await sent()).toBeGreaterThan(0)
  await db.sql(`update public.tasks set status = 'done'`)
  const before = await sent()
  await run(`${day} 08:00`)
  expect((await db.sql('select created_on from public.tasks order by created_on')).at(-1).created_on).toBe(day)
  expect(await sent()).toBeGreaterThan(before)
  const after = await sent()
  await run(`${day} 08:05`)
  expect(await sent()).toBe(after)
})

test('a failure in one home does not stop the others', async () => {
  const first = await home(['נועה'])
  const second = await home(['איתי'])
  for (const h of [first, second]) await newTask(h.owner)
  // Whichever home comes first in the run is the broken one.
  const [{ id }] = await db.sql('select id from public.households order by id limit 1')
  await db.sql(`create function public.boom() returns trigger language plpgsql as
    $$ begin if exists (select from public.members where id = new.member_id and household_id = '${id}')
       then raise exception 'boom'; end if; return new; end $$`)
  await db.sql(`create trigger boom before insert on public.notifications for each row execute function public.boom()`)
  await run('2026-03-09 16:00')
  const told = await db.sql(`select distinct m.household_id from public.notifications n
    join public.members m on m.id = n.member_id where n.kind = 'reminder'`)
  expect(told).toHaveLength(1)
  expect(told[0].household_id).not.toBe(id)
})

test('the schedule waits for a parent action, and an approval for the schedule', async () => {
  const { owner, kids: [a] } = await home()
  const p_task_id = await submitted(owner, a, {}, '2026-03-03 12:00')
  const c = await db.connect()
  await c.query('begin')
  await c.query('set local role authenticated')
  await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: owner.id })])
  await c.query('select public.approve_task($1)', [p_task_id])
  const scheduled = run('2026-03-08 19:00')
  const waiting = await Promise.race([scheduled.then(() => false), new Promise(r => setTimeout(r, 300, true))])
  await c.query('commit')
  c.release()
  await scheduled
  expect(waiting).toBe(true)
  expect(await countedWeek(p_task_id)).toBe(WEEK)
  expect(await storedTitles()).toHaveLength(2)
})

test('who is told', async () => {
  const { owner, parent2, kids: [a, b], join_code } = await home(['נועה', 'איתי'], true)
  const everyone = [owner, parent2, a, b]
  /** Which of the four got something new from `act`, by kind. */
  const told = async (act: () => Promise<unknown>, kind: string) => {
    await db.sql('delete from public.notifications')
    await act()
    return Promise.all(everyone.map(async p => (await notes(p, kind)).length))
  }
  const parents = [1, 1, 0, 0]
  const p_task_id = await newTask(owner)
  await a.rpc('claim_task', { p_task_id })
  expect(await told(() => a.rpc('submit_task', { p_task_id }), 'approval')).toEqual(parents)
  expect(await told(() => owner.rpc('approve_task', { p_task_id }), 'good_news')).toEqual([0, 0, 1, 0])

  const save = (kind: string) => owner.rpc('save_prize', { p: { name: 'פרס', icon: '🎁', kind, price: 1 } })
  const drink = await save('personal')
  const pizza = await save('family')
  expect(await told(() => a.rpc('buy_prize', { p_prize_id: drink, p_request_id: crypto.randomUUID() }), 'approval')).toEqual(parents)
  const bought = await newTask(owner, { buyoutPrice: 1 })
  await owner.rpc('assign_task', { p_task_id: bought, p_member_id: a.memberId })
  expect(await told(() => a.rpc('request_buyout', { p_task_id: bought }), 'approval')).toEqual(parents)
  expect(await told(() => a.rpc('propose_prize', { p_prize_id: pizza, p_request_id: crypto.randomUUID() }), 'approval')).toEqual([0, 0, 0, 1])
  expect(await told(async () => (await db.member()).rpc('join_household', { p_code: join_code, p_name: 'תום' }), 'approval'))
    .toEqual([1, 0, 0, 0])

  await db.sql(`update public.tasks set counted_week = $2 where id = $1`, [p_task_id, WEEK])
  expect(await told(() => run('2026-03-08 19:00'), 'titles')).toEqual([1, 1, 1, 1])
})

const sub = (n = 1) => ({ endpoint: `https://push.example/${n}`, p256dh: 'key' + n, auth: 'auth' + n })
const save = (u: User, p: unknown) => u.rpc('save_push_subscription', { p })
const subs = () => db.sql('select member_id, endpoint, p256dh, auth from public.push_subscriptions order by endpoint')
const take = (p_limit = 50) => db.service('take_notifications', { p_limit }) as Promise<any[]>
const finish = (p_id: string, p_ok: boolean) => db.service('finish_notification', { p_id, p_ok })
const tell = (u: Person, title = 'שלום') => db.sql(`select app.notify(array[$1::uuid], 'good_news', $2, 'תוכן')`, [u.memberId, title])

test('a phone belongs to whoever saved it last, and only they can delete it', async () => {
  const { kids: [a, b] } = await home()
  await save(a, sub())
  await save(b, { ...sub(), auth: 'new' })
  expect(await subs()).toEqual([{ member_id: b.memberId, ...sub(), auth: 'new' }])
  await a.rpc('delete_push_subscription', { p_endpoint: sub().endpoint })
  expect(await subs()).toHaveLength(1)
  await b.rpc('delete_push_subscription', { p_endpoint: sub().endpoint })
  expect(await subs()).toEqual([])

  for (const bad of [null, [], { ...sub(), endpoint: 'http://push.example/1' }, { ...sub(), p256dh: '' },
    { ...sub(), auth: 5 }, { ...sub(), endpoint: 'https://' + 'x'.repeat(992) }])
    await expect(save(a, bad)).rejects.toThrow('BAD_INPUT')
  await save(a, { ...sub(), endpoint: 'https://' + 'x'.repeat(991) })
  await expect(save(db.asUser(), sub())).rejects.toThrow('NOT_ALLOWED')
})

test('notifications are leased, then sent', async () => {
  const { kids: [a, b] } = await home()
  await db.sql('delete from public.notifications')
  await save(a, sub(1))
  await save(a, sub(2))
  await tell(a)
  await tell(b)  // no phone to send to
  const [n, ...rest] = await take()
  expect(rest).toEqual([])
  expect(n).toEqual({ id: expect.any(String), kind: 'good_news', title: 'שלום', body: 'תוכן', role: 'child',
    subscriptions: expect.arrayContaining([1, 2].map(i => ({ endpoint: sub(i).endpoint, p256dh: 'key' + i, auth: 'auth' + i }))) })
  expect(await notes(b)).toHaveLength(1)
  expect((await db.sql('select sent_at from public.notifications where member_id=$1', [b.memberId]))[0].sent_at).not.toBeNull()
  expect(await take()).toEqual([])  // leased
  await db.sql(`update public.notifications set leased_until = now() - interval '1 second'`)
  expect((await take()).map(x => x.id)).toEqual([n.id])
  await finish(n.id, true)
  await db.sql(`update public.notifications set leased_until = null`)
  expect(await take()).toEqual([])
})

test('the limit counts only what can be sent, and old news is dropped', async () => {
  const { kids: [a, b] } = await home()
  await db.sql('delete from public.notifications')
  await save(a, sub())
  await tell(a, 'ישן')
  await db.sql(`update public.notifications set created_at = now() - interval '13 hours'`)
  await tell(b)
  await tell(a, 'ראשון')
  await tell(a, 'שני')
  expect((await take(1)).map(x => x.title)).toEqual(['ראשון'])
  expect((await take(1)).map(x => x.title)).toEqual(['שני'])
  expect(await take(1)).toEqual([])
})

test('two senders at once take different rows', async () => {
  const { kids: [a] } = await home()
  await db.sql('delete from public.notifications')
  await save(a, sub())
  await tell(a)
  const c = await db.connect()
  await c.query('begin')
  expect((await c.query('select public.take_notifications(10) r')).rows[0].r).toHaveLength(1)
  expect(await take()).toEqual([])
  await c.query('commit')
  c.release()
})

test('failed sends stop after 5 attempts', async () => {
  const { kids: [a] } = await home()
  await db.sql('delete from public.notifications')
  await save(a, sub())
  await tell(a)
  for (let i = 0; i < 5; i++) {
    const [n] = await take()
    await finish(n.id, false)
  }
  expect(await take()).toEqual([])
  expect((await db.sql('select attempts, sent_at from public.notifications'))[0]).toEqual({ attempts: 5, sent_at: null })
})

test('a dead subscription is deleted', async () => {
  const { kids: [a] } = await home()
  await save(a, sub(1))
  await save(a, sub(2))
  await db.service('delete_dead_subscription', { p_endpoint: sub(1).endpoint })
  expect((await subs()).map(s => s.endpoint)).toEqual([sub(2).endpoint])
})

test('notifications are kept for 30 days', async () => {
  const { kids: [a] } = await home()
  await db.sql('delete from public.notifications')
  await tell(a, 'ישן')
  await db.sql(`update public.notifications set created_at = now() - interval '31 days'`)
  await tell(a, 'חדש')
  await db.service('run_schedule')
  expect((await notes(a)).map(n => n.title)).not.toContain('ישן')
  expect((await notes(a)).map(n => n.title)).toContain('חדש')
})

test('the server functions are closed to users, and the new tables to everyone', async () => {
  const { owner } = await home()
  const id = owner.memberId
  for (const [fn, args] of [['run_schedule', {}], ['take_notifications', { p_limit: 1 }],
    ['finish_notification', { p_id: id, p_ok: true }], ['delete_dead_subscription', { p_endpoint: 'x' }]] as const) {
    await expect(owner.rpc(fn, args)).rejects.toThrow('permission denied')
    await expect(db.sqlAs('anon', `select public.${fn}(${fn === 'run_schedule' ? '' :
      fn === 'take_notifications' ? '1' : fn === 'finish_notification' ? `'${id}', true` : `'x'`})`))
      .rejects.toThrow('permission denied')
  }
  await expect(db.sqlAs('anon', `select public.save_push_subscription('{}')`)).rejects.toThrow('permission denied')
  for (const table of ['titles', 'week_results'])
    for (const role of ['anon', 'authenticated'])
      await expect(db.sqlAs(role, `select * from public.${table}`)).rejects.toThrow('permission denied')
})
