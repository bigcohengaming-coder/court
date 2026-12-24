import { beforeEach, expect, test, vi } from 'vitest'
import { goalNote, noteGoal, rememberBought } from '../src/goal'
import { goalOf } from '../src/progress'
import type { ActiveState } from '../src/types'

const bought = (id: string, prizeId = 'ice', status = 'to_give') => ({ id, prizeId, requestedBy: 'noa', kind: 'personal', status, votes: [] })
const home = (over: object = {}) => ({ me: { id: 'noa', role: 'child' },
  prizes: [{ id: 'ice', name: 'ice', kind: 'personal', price: 30 }, { id: 'film', name: 'film', kind: 'personal', price: 50 }],
  purchases: [], balances: { personal: { noa: 20 }, group: 0 }, goalPrizeId: 'ice', ...over }) as unknown as ActiveState
/** The goal, once the app has seen that state. */
const seen = (state: ActiveState) => {
  rememberBought(state)
  return goalOf(state, goalNote(state))?.is
}

beforeEach(() => {
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v) }, removeItem: (k: string) => { kept.delete(k) } })
})

test('a prize bought before it was chosen is not a goal reached', () => {
  noteGoal(home({ goalPrizeId: null, purchases: [bought('p1')] }), 'ice')
  expect(seen(home({ purchases: [bought('p1')] }))).toBe('short')
  expect(seen(home({ purchases: [bought('p1'), bought('p2')] }))).toBe('bought')
})

test('a choice that did not reach the server leaves what is known of the goal there is', () => {
  noteGoal(home({ purchases: [bought('p1')] }), 'ice')
  noteGoal(home({ purchases: [bought('p1')] }), 'film')
  expect(seen(home({ purchases: [bought('p1')] }))).toBe('short')
})

test('a goal that was bought stays so after the purchase has left the state, until it is chosen again', () => {
  noteGoal(home(), 'ice')
  expect(seen(home({ purchases: [bought('p1', 'ice', 'given')] }))).toBe('bought')
  expect(seen(home())).toBe('bought')
  noteGoal(home(), 'ice')
  expect(seen(home())).toBe('short')
})

test('a goal that was bought is forgotten once another is the goal', () => {
  seen(home({ purchases: [bought('p1', 'ice', 'given')] }))
  expect(seen(home({ goalPrizeId: 'film' }))).toBe('short')
  expect(seen(home())).toBe('short')
})

test('a purchase that was cancelled and paid back is not remembered', () => {
  expect(seen(home({ purchases: [bought('p1')] }))).toBe('bought')
  expect(seen(home())).toBe('short')
})

test('whatever else is kept under that name is no trouble', () => {
  for (const text of ['7', '"x"', '[]', '{"ice":3}', '{"ice":{"before":5}}', '{"prizeId":"ice","before":["p1"]}', '{']) {
    localStorage.setItem('hc.goal.noa', text)
    expect(seen(home()), text).toBe('short')
  }
})
