import type { Act, ActiveState } from '../types'
import { EmptyState } from '../ui'

export function Board(_: { state: ActiveState; act: Act }) {
  return <EmptyState icon="📋" title="לוח המטלות" />
}
