// What this phone notes about the goal, since the server does not say when a prize became one, and
// forgets a purchase after a month.
import { keep, recall } from './kept'
import type { ActiveState } from './types'

/** `before`: purchases from before it was the goal. `bought`: it was reached, and not chosen again since. */
export type GoalNote = { before?: string[]; bought?: boolean }

const nameOf = (state: ActiveState) => `hc.goal.${state.me.id}`

/** By prize, so that a choice that does not reach the server spoils nothing of the goal there is. */
function notes(state: ActiveState): Record<string, GoalNote> {
  const kept = recall(nameOf(state))
  if (!kept || typeof kept !== 'object') return {}
  return Object.fromEntries(Object.entries(kept).filter(([id, note]) => state.prizes.some(z => z.id === id)
    && (note?.before === undefined || Array.isArray(note.before))))
}

const boughtNow = (state: ActiveState, prizeId: string) =>
  state.purchases.filter(p => p.prizeId === prizeId && p.requestedBy === state.me.id)

/** Before a prize becomes the goal, or becomes it again: its answer may never come. */
export function noteGoal(state: ActiveState, prizeId: string) {
  keep(nameOf(state), { ...notes(state), [prizeId]: { before: boughtNow(state, prizeId).map(p => p.id) } })
}

export const goalNote = (state: ActiveState): GoalNote => notes(state)[state.goalPrizeId ?? ''] ?? {}

/** For every state that comes. */
export function rememberBought(state: ActiveState) {
  const { goalPrizeId } = state
  if (goalPrizeId === undefined) return
  const all = notes(state)
  // Only what was given can leave the state by its age. Until then a purchase may still be cancelled.
  if (goalPrizeId && !all[goalPrizeId]?.bought
    && boughtNow(state, goalPrizeId).some(p => p.status === 'given' && !all[goalPrizeId]?.before?.includes(p.id))) {
    keep(nameOf(state), { ...all, [goalPrizeId]: { ...all[goalPrizeId], bought: true } })
  }
  const old = Object.keys(all).filter(id => id !== goalPrizeId && all[id].bought)
  if (old.length) keep(nameOf(state), Object.fromEntries(Object.entries(notes(state)).filter(([id]) => !old.includes(id))))
}
