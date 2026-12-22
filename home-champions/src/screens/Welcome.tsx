import type { Act, OutsideState } from '../types'
import { EmptyState } from '../ui'

const TITLES = {
  none: 'ברוכים הבאים',
  pending: 'ממתין לאישור',
  rejected: 'הבקשה לא אושרה',
  removed: 'יצאת מהבית הזה'
}

export function Welcome({ state }: { state: OutsideState; act: Act }) {
  return <EmptyState icon="🏠" title={TITLES[state.me?.status ?? 'none']} />
}
