import type { Act, ActiveState } from '../types'
import { EmptyState } from '../ui'

export function Champions(_: { state: ActiveState; act: Act }) {
  return <EmptyState icon="🏆" title="אלופים" />
}
