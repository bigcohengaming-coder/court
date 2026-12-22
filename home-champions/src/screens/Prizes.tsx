import type { Act, ActiveState } from '../types'
import { EmptyState } from '../ui'

export function Prizes(_: { state: ActiveState; act: Act }) {
  return <EmptyState icon="🎁" title="היכל הפרסים" />
}
