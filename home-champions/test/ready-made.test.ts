// The lists that a parent picks from. The server's side of adding them is in sql/version2.test.ts.
import { expect, test } from 'vitest'
import { kindColor } from '../src/progress'
import { KINDS, READY_CHORES, READY_PRIZES, whenOf } from '../src/ready-made'
import { freshDb, makeHome } from './db'

const byName = (list: { name: string }[]) => new Set(list.map(x => x.name)).size
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0)

test('enough to choose from, each name once, every kind with a colour of its own', () => {
  expect(READY_CHORES.length).toBeGreaterThanOrEqual(24)
  expect(READY_PRIZES.length).toBeGreaterThanOrEqual(16)
  expect(byName(READY_CHORES)).toBe(READY_CHORES.length)
  expect(byName(READY_PRIZES)).toBe(READY_PRIZES.length)
  expect(KINDS.length).toBeGreaterThanOrEqual(6)
  expect(new Set(KINDS.map(k => kindColor(k).ink)).size).toBe(KINDS.length)
  expect(new Set(READY_CHORES.map(c => c.category))).toEqual(new Set(KINDS))
  // A weekly chore that is due on Saturday does not suit every home.
  for (const c of READY_CHORES) expect(c.weekdays, c.name).not.toContain(6)
})

/** What a week of these chores is worth, if all are done. */
const week = (list: typeof READY_CHORES, value: 'personalValue' | 'groupValue') =>
  sum(list.map(c => c[value] * (c.recurrence === 'daily' ? 7 : c.weekdays.length)))

test('with the starting set, a small prize takes a child days, and a family evening a week or two', () => {
  const start = READY_CHORES.filter(c => c.start)
  // Three children who share it, and a little under three quarters of it done.
  const childDay = week(start, 'personalValue') * 0.7 / 7 / 3
  const familyWeek = week(start, 'groupValue') * 0.7
  const price = (name: string) => READY_PRIZES.find(p => p.name === name)!.price
  for (const small of READY_PRIZES.filter(p => p.kind === 'personal' && p.start)) {
    expect(small.price / childDay, small.name).toBeGreaterThan(2.5)
    expect(small.price / childDay, small.name).toBeLessThan(9)
  }
  for (const evening of ['ערב פיצה', 'ערב סושי']) {
    expect(price(evening) / familyWeek, evening).toBeGreaterThan(1)
    expect(price(evening) / familyWeek, evening).toBeLessThan(2)
  }
  // No chore pays for a prize by itself.
  expect(Math.max(...READY_CHORES.map(c => c.personalValue))).toBeLessThan(Math.min(...READY_PRIZES.map(p => p.price)))
})

test('recurrence in words', () => {
  expect(whenOf({ recurrence: 'daily', weekdays: [] })).toBe('כל יום')
  expect(whenOf({ recurrence: 'once', weekdays: [] })).toBe('חד-פעמית')
  expect(whenOf({ recurrence: 'weekdays', weekdays: [5] })).toBe('ביום שישי')
  expect(whenOf({ recurrence: 'weekdays', weekdays: [0, 2, 4] })).toBe('בימים א, ג, ה')
})

test('the server takes both lists whole, in one call each', async () => {
  const db = await freshDb()
  try {
    const { owner } = await makeHome(db, [])
    expect(await owner.rpc('add_chores', { p_chores: READY_CHORES })).toEqual({ added: READY_CHORES.length })
    expect(await owner.rpc('add_prizes', { p_prizes: READY_PRIZES })).toEqual({ added: READY_PRIZES.length })
    expect(await db.sql('select 1 from public.chores where buyout_price <> personal_value * 2')).toEqual([])
  } finally { await db.close() }
})
