// What the board makes of coins and statistics: levels, badges, goals, and how members and kinds of
// chores look.
import type { GoalNote } from './goal'
import type { ActiveState, Member, Prize, Stats } from './types'

/** Where level n starts: 0, 50, 150, 300, 500... */
const start = (level: number) => 25 * level * (level - 1)

/** `coins`: all that was ever earned, from the ranking of all time. `to` is where the next level starts. */
export function levelOf(coins: number): { level: number; from: number; to: number } {
  let level = 1
  while (coins >= start(level + 1)) level++
  return { level, from: start(level), to: start(level + 1) }
}

export type Badge = { id: string; icon: string; name: string; won: boolean; have: number; need: number }

type Counted = 'done' | 'bestStreak' | 'categories' | 'titles'

const badge = (stat: Counted, need: number, icon: string, name: string) =>
  ({ id: `${stat === 'bestStreak' ? 'streak' : stat}-${need}`, stat, need, icon, name })

/** The ids are kept on the phones, to know which were celebrated. */
export const BADGES = [
  badge('done', 1, '🌱', 'מטלה ראשונה'),
  badge('done', 10, '👏', '10 מטלות'),
  badge('done', 25, '💪', '25 מטלות'),
  badge('done', 50, '🏅', '50 מטלות'),
  badge('done', 100, '💯', '100 מטלות'),
  badge('bestStreak', 3, '🔥', '3 ימים ברצף'),
  badge('bestStreak', 7, '⚡', '7 ימים ברצף'),
  badge('bestStreak', 14, '🌋', '14 ימים ברצף'),
  badge('categories', 3, '🎨', '3 סוגי מטלות'),
  badge('categories', 5, '🌈', '5 סוגי מטלות'),
  badge('titles', 1, '🏆', 'תואר שבועי ראשון'),
  badge('titles', 3, '👑', '3 שבועות עם תואר')
]

/** `have` stops at `need`. Without statistics, as in a state cached before there were any, none is won. */
export const badgesOf = (stats: Stats | undefined): Badge[] => BADGES.map(({ id, icon, name, stat, need }) => {
  const have = Math.min(stats?.[stat] ?? 0, need)
  return { id, icon, name, won: have === need, have, need }
})

export type Goal = { is: 'none' } | { is: 'short' | 'enough' | 'bought'; prize: Prize; missing: number }

/**
 * What the child saves for. Null when there is nothing to say: no prize to choose, or a state cached
 * before there were goals. A prize that was bought stays the goal, until another is chosen.
 * `note`: what the phone knows of it. Purchases from before it became the goal do not count.
 */
export function goalOf({ me, prizes, purchases, balances, goalPrizeId }: ActiveState, note: GoalNote = {}): Goal | null {
  if (goalPrizeId === undefined) return null
  const personal = prizes.filter(z => z.kind === 'personal')
  const prize = personal.find(z => z.id === goalPrizeId)
  if (!prize) return personal.length ? { is: 'none' } : null
  const missing = Math.max(0, prize.price - (balances.personal[me.id] ?? 0))
  const bought = note.bought || purchases.some(p => p.prizeId === prize.id && p.requestedBy === me.id && !note.before?.includes(p.id))
  return { is: bought ? 'bought' : missing ? 'short' : 'enough', prize, missing }
}

/** `next`: the nearest family prize that the pot cannot pay for yet. `ready`: the dearest of those
 * that it can, and that nobody has proposed. */
export function potOf({ prizes, purchases, balances: { group } }: ActiveState): { next?: Prize; ready?: Prize } {
  const family = prizes.filter(z => z.kind === 'family').sort((a, b) => a.price - b.price)
  const canPropose = family.filter(z => z.price <= group && !purchases.some(p => p.prizeId === z.id && p.status === 'proposed'))
  return {
    next: family.find(z => z.price > group),
    ready: canPropose[canPropose.length - 1]
  }
}

/** The first of each is for text and edges, and the second to lie behind it. */
const KIND_COLORS = [
  ['#1F5FD6', '#E3ECFC'], ['#A84300', '#FDE9D9'], ['#00706B', '#D8F1EE'], ['#A82A78', '#FBE4F1'],
  ['#7A5A00', '#FAEDC4'], ['#2E6F1E', '#E3F3DB'], ['#B3322A', '#FCE5E2']
]
/** A word from the names that parents usually give, for each colour. */
const KINDS = [/כביס/, /מטבח|כלים|בישול|אוכל/, /ניקי|ניקו/, /סדר|סידור(?!ים)|חדר/, /חיות|כלב|חתול/, /גינה|צמח|עציצ/, /קני|סידורים|חוץ/]

/** A kind of chore has the same colour on every phone, whatever other kinds there are. */
export function kindColor(category: string): { ink: string; tint: string } {
  const name = category.trim()
  const known = KINDS.findIndex(k => k.test(name))
  const [ink, tint] = KIND_COLORS[known < 0 ? hash(name) % KIND_COLORS.length : known]
  return { ink, tint }
}

/** Those that the database takes, in migration 012. */
export const AVATARS = [
  '🦊', '🐼', '🦁', '🐯', '🐨', '🐸', '🐵', '🐧', '🦉', '🦅', '🐺', '🦄',
  '🐲', '🦖', '🐙', '🦈', '🐬', '🐢', '🦋', '🤖', '👽', '🚀', '🎧', '🎸'
]

/** Behind white letters. */
const COLORS = ['#B3322A', '#A84300', '#7A5A00', '#2E6F1E', '#00706B', '#1F5FD6', '#6B3FC4', '#A82A78']

const hash = (text: string) => [...text].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7)
const colorAt = (id: string) => hash(id) % COLORS.length

/**
 * The member's own colour, the same on every phone. It follows from the id, and whoever joined later
 * moves on to one that is free. Only active members count, since not everybody is sent the others:
 * so some colours may move when a member leaves, or when a former one returns to an old place.
 */
export function memberColor(members: Member[], id: string): string {
  const taken = new Set<number>()
  for (const m of members) {
    if (m.status !== 'active') continue
    let at = colorAt(m.id)
    while (taken.size < COLORS.length && taken.has(at)) at = (at + 1) % COLORS.length
    if (m.id === id) return COLORS[at]
    taken.add(at)
  }
  return COLORS[colorAt(id)]
}
