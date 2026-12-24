import { afterEach, expect, test, vi } from 'vitest'
import { whatIsNew, type Seen } from '../src/celebrate'
import { keep, recall } from '../src/kept'
import type { ActiveState, Stats, Task } from '../src/types'

const none: Stats = { done: 0, doneWeek: 0, streak: 0, bestStreak: 0, categories: 0, titles: 0 }
const task = (id: string, over: Partial<Task> = {}): Task => ({
  id, choreId: 'c', name: `מטלה ${id}`, icon: '🧺', category: 'כביסה', personalValue: 10, groupValue: 5, buyoutPrice: 20,
  status: 'done', assigneeId: 'noa', assignedByParent: false, note: null, submittedAt: '2026-12-24T10:00:00Z', ...over
})
const home = (tasks: Task[], { coins = 0, stats = {}, role = 'child' }: { coins?: number; stats?: Partial<Stats>; role?: string } = {}) =>
  ({ me: { id: 'noa', role }, tasks, rankings: { week: [], total: [{ memberId: 'itay', coins: 900 }, { memberId: 'noa', coins }] },
    stats: { noa: { ...none, ...stats } } }) as unknown as ActiveState
const nothing: Seen = { tasks: [], badges: [], level: 1 }

test('the first opening records what is there, and celebrates none of it', () => {
  const { cheer, seen } = whatIsNew(home([task('a'), task('b')], { coins: 60, stats: { done: 2 } }), null)!
  expect(cheer).toBeNull()
  expect(seen).toEqual({ tasks: ['a', 'b'], badges: ['done-1'], level: 2 })
})

test('approved tasks are celebrated together, once', () => {
  const state = home([task('a'), task('b', { personalValue: 15 })], { coins: 25 })
  const { cheer, seen } = whatIsNew(state, nothing)!
  expect(cheer).toMatchObject({ tasks: 2, coins: 25, level: null, badges: [] })
  expect(whatIsNew(state, seen)!.cheer).toBeNull()
  expect(whatIsNew(home([task('c')], { coins: 35 }), seen)!.cheer).toMatchObject({ tasks: 1, coins: 10, name: 'מטלה c' })
})

test('only my own, and only what I did', () => {
  const others = [task('a', { assigneeId: 'itay' }), task('b', { submittedAt: null }), task('c', { status: 'submitted' })]
  expect(whatIsNew(home(others), nothing)!.cheer).toBeNull()
})

test('a level and badges that were lost and won again are not celebrated again', () => {
  const up = home([task('a')], { coins: 50, stats: { done: 10 } })
  const first = whatIsNew(up, nothing)!
  expect(first.cheer).toMatchObject({ tasks: 1, level: 2 })
  expect(first.cheer!.badges.map(b => b.id)).toEqual(['done-1', 'done-10'])
  const undone = whatIsNew(home([task('a', { status: 'submitted' })], { coins: 40, stats: { done: 9 } }), first.seen)!
  expect(undone.cheer).toBeNull()
  expect(whatIsNew(up, undone.seen)!.cheer).toBeNull()
})

test('tasks that have left the list are remembered', () => {
  const { seen } = whatIsNew(home([task('a')]), nothing)!
  expect(whatIsNew(home([task('a')]), whatIsNew(home([]), seen)!.seen)!.cheer).toBeNull()
})

test('nothing is said, or recorded, for a parent or from a state cached before there were statistics', () => {
  expect(whatIsNew(home([task('a')], { role: 'parent' }), nothing)).toBeNull()
  const { stats: _, ...old } = home([task('a')])
  expect(whatIsNew(old as ActiveState, null)).toBeNull()
})

test('a record that makes no sense counts as none', () => {
  for (const bad of [{}, 'x', { tasks: 'a', badges: [], level: 1 }, { tasks: [], badges: [], level: null }])
    expect(whatIsNew(home([task('a')]), bad)!.cheer).toBeNull()
})

// ------------------------------------------------------------------------- the phone's memory

afterEach(() => vi.unstubAllGlobals())

const storage = (over: Partial<Storage> = {}) => {
  const items = new Map<string, string>()
  const it = {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => { items.set(k, v) },
    removeItem: (k: string) => { items.delete(k) }, ...over
  }
  vi.stubGlobal('localStorage', it)
  return items
}

test('what is kept is there the next time', () => {
  storage()
  keep('one', { a: 1 })
  expect(recall('one')).toEqual({ a: 1 })
  expect(recall('two')).toBeNull()
})

test('a full storage forgets the old record, so that nothing is celebrated again', () => {
  const items = storage({ setItem: () => { throw new Error('QuotaExceededError') } })
  items.set('full', '{"a":1}')
  keep('full', { a: 2 })
  expect(items.has('full')).toBe(false)
  // And until the app is closed it is remembered all the same.
  expect(recall('full')).toEqual({ a: 2 })
})

test('a blocked or broken storage breaks nothing', () => {
  const no = () => { throw new Error('SecurityError') }
  storage({ getItem: no, setItem: no, removeItem: no })
  keep('blocked', [1])
  expect(recall('blocked')).toEqual([1])
  expect(recall('other')).toBeNull()
  storage().set('broken', '{')
  expect(recall('broken')).toBeNull()
})
