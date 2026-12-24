// What the board makes of coins and statistics: levels, badges, and how each member looks.
import type { Member, Stats } from './types'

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

/** Those that the database takes, in migration 012. */
export const AVATARS = [
  '🦊', '🐼', '🦁', '🐯', '🐨', '🐸', '🐵', '🐧', '🦉', '🦅', '🐺', '🦄',
  '🐲', '🦖', '🐙', '🦈', '🐬', '🐢', '🦋', '🤖', '👽', '🚀', '🎧', '🎸'
]

/** Behind white letters. */
const COLORS = ['#B3322A', '#A84300', '#7A5A00', '#2E6F1E', '#00706B', '#1F5FD6', '#6B3FC4', '#A82A78']

const colorAt = (id: string) => [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7) % COLORS.length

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
