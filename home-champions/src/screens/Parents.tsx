import type { Act, ActiveState } from '../types'
import { EmptyState } from '../ui'

export function Parents(_: { state: ActiveState; act: Act }) {
  return <EmptyState icon="🔑" title="אזור ההורים" />
}
