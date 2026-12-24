// The week at a glance: what each child did, and what they have.
import { Avatar } from '../screens/Avatar'
import type { ActiveState } from '../types'
import { Coins, Section } from '../ui'
import { tasksOf } from './Entry'

export function Week({ state: { members, stats, balances } }: { state: ActiveState }) {
  const children = members.filter(m => m.role === 'child' && m.status === 'active')
  // No statistics in a state cached before there were any.
  if (!children.length || !stats) return null
  return (
    <Section title="השבוע">
      <ul class="rows week">
        {children.map(c => {
          const { doneWeek = 0, streak = 0 } = stats[c.id] ?? {}
          return (
            <li key={c.id}>
              <Avatar members={members} id={c.id} />
              <span class="grow">
                <strong><bdi>{c.name}</bdi></strong>
                <span class="week-did">
                  <span>{doneWeek ? tasksOf(doneWeek) : 'עוד לא אושרו מטלות השבוע'}</span>
                  {streak > 0 && <span><span aria-hidden="true">🔥</span> {streak > 1 ? `${streak} ימים ברצף` : 'יום אחד ברצף'}</span>}
                </span>
              </span>
              <span class="wallet"><small>בארנק</small> <Coins amount={balances.personal[c.id] ?? 0} /></span>
            </li>
          )
        })}
      </ul>
    </Section>
  )
}
