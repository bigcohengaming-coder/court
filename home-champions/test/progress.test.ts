import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { AVATARS, BADGES, badgesOf, goalOf, kindColor, levelOf, memberColor, potOf } from '../src/progress'
import type { ActiveState, Member, Prize, Purchase, Stats } from '../src/types'

const none: Stats = { done: 0, doneWeek: 0, streak: 0, bestStreak: 0, categories: 0, titles: 0 }

test.each([
  [0, 1, 0, 50], [49, 1, 0, 50], [50, 2, 50, 150], [149, 2, 50, 150], [150, 3, 150, 300],
  [299, 3, 150, 300], [300, 4, 300, 500], [500, 5, 500, 750], [-20, 1, 0, 50]
])('%i coins ever earned are level %i', (coins, level, from, to) => {
  expect(levelOf(coins)).toEqual({ level, from, to })
})

test('every level starts exactly where the one before it ends', () => {
  for (let n = 2; n < 400; n++) {
    const start = 25 * n * (n - 1)
    expect(levelOf(start)).toEqual({ level: n, from: start, to: 25 * n * (n + 1) })
    expect(levelOf(start - 1).level).toBe(n - 1)
  }
})

test('there is a badge for each step, with an id, a name and a picture of its own', () => {
  expect(BADGES.map(b => [b.stat, b.need])).toEqual([
    ['done', 1], ['done', 10], ['done', 25], ['done', 50], ['done', 100],
    ['bestStreak', 3], ['bestStreak', 7], ['bestStreak', 14],
    ['categories', 3], ['categories', 5], ['titles', 1], ['titles', 3]])
  for (const key of ['id', 'name', 'icon'] as const) expect(new Set(BADGES.map(b => b[key])).size, key).toBe(BADGES.length)
})

test('a badge is won at its number, and until then says how far it is', () => {
  const at = (stats: Partial<Stats>) => new Map(badgesOf({ ...none, ...stats }).map(b => [b.id, b]))
  expect([...at({}).values()].some(b => b.won)).toBe(false)
  expect(at({ done: 9 }).get('done-10')).toMatchObject({ won: false, have: 9, need: 10 })
  expect(at({ done: 10 }).get('done-10')).toMatchObject({ won: true, have: 10, need: 10 })
  // No more than was needed, so that a bar is full and not overfull.
  expect(at({ done: 57 }).get('done-10')).toMatchObject({ won: true, have: 10, need: 10 })
  // By the best streak: one that was broken takes no badge back.
  expect(at({ streak: 0, bestStreak: 7 }).get('streak-7')?.won).toBe(true)
  expect(at({ titles: 3 }).get('titles-3')?.won).toBe(true)
  expect(at({ categories: 3 }).get('categories-3')?.won).toBe(true)
})

test('a state cached before there were statistics has no badges won, and opens', () => {
  expect(badgesOf(undefined)).toEqual(badgesOf(none))
})

test('the 24 avatars are those that the database takes, and show on older phones', () => {
  const sql = readFileSync(join(import.meta.dirname, '../supabase/migrations/012_version_2.sql'), 'utf8')
  const allowed = sql.match(/check \(avatar in \(([^)]*)\)/)![1]
  expect([...allowed.matchAll(/'([^']+)'/g)].map(m => m[1])).toEqual(AVATARS)
  expect(AVATARS).toHaveLength(24)
  expect(new Set(AVATARS).size).toBe(24)
  for (const a of AVATARS) {
    expect([...a], a).toHaveLength(1)
    // In colour without a variation selector.
    expect(a, a).toMatch(/^\p{Emoji_Presentation}$/u)
  }
})

const member = (id: string, status: Member['status'] = 'active'): Member =>
  ({ id, name: id, role: 'child', status, isOwner: false, gender: 'male' })
const ids = Array.from({ length: 8 }, (_, i) => `${i}4c0b7e-${i * 7}`)

test('the members of a home of eight each have a colour of their own', () => {
  const members = ids.map(id => member(id))
  expect(new Set(ids.map(id => memberColor(members, id))).size).toBe(8)
})

test('a colour is the same on every phone, and stays when somebody joins', () => {
  const members = ids.slice(0, 5).map(id => member(id))
  const before = members.map(m => memberColor(members, m.id))
  // The owner is also sent who waits and who left.
  const seenByOwner = [member('gone', 'removed'), ...members, member('waiting', 'pending')]
  expect(members.map(m => memberColor(seenByOwner, m.id))).toEqual(before)
  const joined = [...members, member(ids[5])]
  expect(members.map(m => memberColor(joined, m.id))).toEqual(before)
})

test('someone who is not in the home, or a home of more than the colours, still gets a colour', () => {
  const many = Array.from({ length: 20 }, (_, i) => member(`m${i}`))
  for (const id of ['gone', ...many.map(m => m.id)]) expect(memberColor(many, id)).toMatch(/^#[0-9A-F]{6}$/)
  expect(memberColor([], 'gone')).toBe(memberColor(many.slice(0, 2), 'gone'))
})

const light = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

test('a white letter can be read on every colour', () => {
  const members = ids.map(id => member(id))
  for (const id of ids) expect(1.05 / (light(memberColor(members, id)) + 0.05)).toBeGreaterThanOrEqual(4.5)
})

test('a kind of chore has one colour, the usual kinds each their own, and its name can be read on its tint', () => {
  const usual = ['כביסה', 'מטבח', 'ניקיון', 'סדר', 'חיות', 'גינה', 'קניות']
  expect(new Set(usual.map(k => kindColor(k).ink)).size).toBe(usual.length)
  expect(kindColor(' כביסה ')).toEqual(kindColor('כביסה'))
  for (const kind of [...usual, ...Array.from({ length: 40 }, (_, i) => `סוג ${i}`), '']) {
    const { ink, tint } = kindColor(kind)
    expect((light(tint) + 0.05) / (light(ink) + 0.05), kind).toBeGreaterThanOrEqual(4.5)
  }
})

const prize = (id: string, price: number, kind: Prize['kind'] = 'personal'): Prize => ({ id, name: id, icon: '🎁', kind, price })
const bought = (id: string, prizeId: string, over: Partial<Purchase> = {}): Purchase => ({
  id, prizeId, name: prizeId, icon: '🎁', kind: 'personal', price: 1, requestedBy: 'noa', status: 'to_give', createdAt: '', votes: [], ...over })
const home = (over: object) => ({ me: { id: 'noa', role: 'child' }, prizes: [prize('ice', 30), prize('pizza', 100, 'family')],
  purchases: [], balances: { personal: { noa: 20 }, group: 40 }, goalPrizeId: 'ice', ...over }) as unknown as ActiveState

test('the goal says how far it is', () => {
  expect(goalOf(home({}))).toMatchObject({ is: 'short', missing: 10, prize: { id: 'ice' } })
  expect(goalOf(home({ balances: { personal: { noa: 30 }, group: 0 } }))).toMatchObject({ is: 'enough' })
  expect(goalOf(home({ balances: { personal: { noa: -5 }, group: 0 } }))).toMatchObject({ is: 'short', missing: 35 })
})

test('no goal, or one whose prize is gone, asks for one, when there is something to choose', () => {
  expect(goalOf(home({ goalPrizeId: null }))).toEqual({ is: 'none' })
  expect(goalOf(home({ goalPrizeId: 'removed' }))).toEqual({ is: 'none' })
  expect(goalOf(home({ goalPrizeId: null, prizes: [prize('pizza', 100, 'family')] }))).toBeNull()
  // Cached before there were goals.
  expect(goalOf(home({ goalPrizeId: undefined }))).toBeNull()
})

test('a goal that was bought says so, but not for a purchase from before it was chosen, or of someone else', () => {
  expect(goalOf(home({ purchases: [bought('p1', 'ice')] }))).toMatchObject({ is: 'bought', prize: { id: 'ice' } })
  expect(goalOf(home({ purchases: [bought('p1', 'ice', { status: 'given' })] }))).toMatchObject({ is: 'bought' })
  expect(goalOf(home({ purchases: [bought('p1', 'ice')] }), { before: ['p1'] })).toMatchObject({ is: 'short' })
  expect(goalOf(home({ purchases: [bought('p1', 'ice'), bought('p2', 'ice')] }), { before: ['p1'] })).toMatchObject({ is: 'bought' })
  expect(goalOf(home({ purchases: [bought('p1', 'ice', { requestedBy: 'itay' })] }))).toMatchObject({ is: 'short' })
})

test('the pot leads to the nearest family prize, and says what can already be proposed', () => {
  const prizes = [prize('ice', 45), prize('cinema', 90, 'family'), prize('pizza', 60, 'family'), prize('film', 40, 'family'), prize('game', 10, 'family')]
  const pot = (over: object = {}) => {
    const { next, ready } = potOf(home({ prizes, ...over }))
    return [next?.id, ready?.id]
  }
  expect(pot()).toEqual(['pizza', 'film'])
  expect(pot({ balances: { personal: {}, group: 5 } })).toEqual(['game', undefined])
  expect(pot({ balances: { personal: {}, group: 90 } })).toEqual([undefined, 'cinema'])
  // One that is being voted on cannot be proposed again.
  expect(pot({ purchases: [bought('v', 'film', { kind: 'family', status: 'proposed' })] })).toEqual(['pizza', 'game'])
  expect(pot({ prizes: [] })).toEqual([undefined, undefined])
})
