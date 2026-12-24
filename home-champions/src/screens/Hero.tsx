// The card on top of the board: who I am, how far I have come, and what the coins lead to.
import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { keep, recall } from '../kept'
import { goalOf, levelOf, potOf } from '../progress'
import type { Act, ActiveState, Prize } from '../types'
import { Button, Coins, Gems, Missing, Name } from '../ui'
import { Avatar, AvatarPicker } from './Avatar'

/** To another tab. */
export type Go = (tab: string) => void

// ------------------------------------------------------------------------- the goal

// The server does not say when a prize became the goal, so the phone notes what was bought before.
const noteName = (state: ActiveState) => `hc.goal.${state.me.id}`

/** For when a prize becomes the goal, or becomes it again. */
export function noteGoal(state: ActiveState, prizeId: string) {
  const before = state.purchases.filter(p => p.prizeId === prizeId && p.requestedBy === state.me.id).map(p => p.id)
  keep(noteName(state), { prizeId, before })
}

function boughtBefore(state: ActiveState): string[] {
  const note = recall(noteName(state)) as { prizeId?: string; before?: string[] } | null
  return note?.prizeId === state.goalPrizeId && Array.isArray(note?.before) ? note.before : []
}

// ------------------------------------------------------------------------- what the coins lead to

function ToPrizes({ go, children }: { go: Go; children: ComponentChildren }) {
  return <a class="way" href="?tab=prizes" onClick={e => { e.preventDefault(); go('prizes') }}>{children}</a>
}

const Title = ({ prize }: { prize: Prize }) =>
  <span class="way-name"><span aria-hidden="true">{prize.icon}</span> <bdi>{prize.name}</bdi></span>

function GoalWay({ state, go }: { state: ActiveState; go: Go }) {
  const [, again] = useState(0)
  const goal = goalOf(state, boughtBefore(state))
  if (!goal) return null
  if (goal.is === 'none') {
    return <ToPrizes go={go}><span class="way-name">לאיזה פרס חוסכים?</span><span class="way-do">⭐ לבחור יעד</span></ToPrizes>
  }
  const { prize, missing } = goal
  if (goal.is === 'bought') {
    return (
      <div class="way">
        <span class="way-name"><span aria-hidden="true">🎉</span> היעד הושג: <bdi>{prize.name}</bdi></span>
        <Button onClick={() => go('prizes')}>לבחור יעד חדש</Button>
        <button type="button" class="link" onClick={() => { noteGoal(state, prize.id); again(n => n + 1) }}>לחסוך שוב</button>
      </div>
    )
  }
  return (
    <ToPrizes go={go}>
      <Title prize={prize} />
      <progress class="coin" max={prize.price} value={prize.price - Math.min(missing, prize.price)} aria-label="הדרך ליעד" />
      {goal.is === 'enough' ? <span class="way-do">יש מספיק! לקנות</span> : <Missing amount={missing} kind="coin" />}
    </ToPrizes>
  )
}

function PotWay({ state, go }: { state: ActiveState; go: Go }) {
  const { next, ready } = potOf(state)
  if (!next && !ready) return null
  return (
    <ToPrizes go={go}>
      {next && <>
        <Title prize={next} />
        <progress class="gem" max={next.price} value={Math.max(0, state.balances.group)} aria-label="הדרך לפרס המשפחתי" />
        <Missing amount={next.price - state.balances.group} kind="gem" />
      </>}
      {ready && (
        <span class="way-do">{state.me.role === 'child' ? 'אפשר כבר להציע: ' : 'הקופה מספיקה: '}<bdi>{ready.name}</bdi></span>
      )}
    </ToPrizes>
  )
}

// ------------------------------------------------------------------------- level and streak

function Level({ coins }: { coins: number }) {
  const { from, to, level } = levelOf(coins)
  return (
    <div class="level">
      <progress class="coin" max={to - from} value={Math.max(0, coins - from)} aria-label={`הדרך לרמה ${level + 1}`} />
      <p>עוד <span class="nowrap"><bdi>{to - coins}</bdi> <span aria-hidden="true">🪙</span><span class="sr-only">מטבעות</span></span> לרמה <bdi>{level + 1}</bdi></p>
    </div>
  )
}

/** Only approved tasks count for a streak, so whoever waits for a parent is told that theirs are on the way. */
const Waiting = ({ tasks }: { tasks: number }) => (
  <p class="hero-note"><span aria-hidden="true">⏳</span> {tasks > 1
    ? <><bdi>{tasks}</bdi> מטלות מחכות לאישור, ואז ייספרו ברצף</>
    : 'מטלה אחת מחכה לאישור, ואז תיספר ברצף'}</p>
)

// -------------------------------------------------------------------------

/** Changes whenever the card may have grown or shrunk, which moves whatever is under it. */
export const heroShape = (state: ActiveState) => {
  const goal = goalOf(state, boughtBefore(state)), { next, ready } = potOf(state)
  return [goal && [goal.is, 'prize' in goal && goal.prize], next, ready, (state.stats?.[state.me.id]?.streak ?? 0) > 0]
}

export function Hero({ state, act, go }: { state: ActiveState; act: Act; go: Go }) {
  const { me, members, tasks, balances, rankings, stats } = state
  const child = me.role === 'child'
  const children = members.filter(m => m.role === 'child' && m.status === 'active')
  // Missing in a state cached before there were streaks.
  const streak = child && stats ? stats[me.id]?.streak ?? 0 : null
  const waiting = tasks.filter(t => t.status === 'submitted' && t.assigneeId === me.id).length
  const earned = rankings.total.find(r => r.memberId === me.id)?.coins ?? 0
  return (
    <section class="hero" aria-label="הכרטיס שלי">
      <div class="hero-top">
        <AvatarPicker state={state} act={act} />
        <div class="hero-who">
          <h2>שלום, <bdi>{me.name}</bdi></h2>
          {child && <div class="pills">
            <p class="pill pill-level"><span aria-hidden="true">⭐</span> רמה <bdi>{levelOf(earned).level}</bdi></p>
            {streak !== null && (streak > 0 || !waiting) && (
              <p class="pill"><span aria-hidden="true">🔥</span> {streak > 1 ? <><bdi>{streak}</bdi> ימים ברצף</>
                : streak ? 'יום אחד ברצף' : 'המטלה הבאה פותחת רצף'}</p>
            )}
          </div>}
        </div>
      </div>
      {streak !== null && waiting > 0 && <Waiting tasks={waiting} />}
      {child && <Level coins={earned} />}
      <section class={child ? 'tiles' : 'tiles tiles-parent'} aria-label="היתרות">
        {child && (
          <div class="tile">
            <p class="tile-top">שלי <Coins pops amount={balances.personal[me.id] ?? 0} /></p>
            <GoalWay state={state} go={go} />
          </div>
        )}
        <div class="tile">
          <p class="tile-top">קופה <Gems pops amount={balances.group} /></p>
          <PotWay state={state} go={go} />
        </div>
        {!child && (children.length
          ? <ul class="tile kids">
            {children.map(c => (
              <li key={c.id}>
                <Avatar members={members} id={c.id} />
                <Name members={members} id={c.id} />
                <Coins pops amount={balances.personal[c.id] ?? 0} />
              </li>
            ))}
          </ul>
          : <p class="tile">עוד אין ילדים בבית. מי שיצטרף יופיע כאן.</p>)}
      </section>
    </section>
  )
}
