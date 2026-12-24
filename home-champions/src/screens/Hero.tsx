// The card on top of the board: who I am, how far I have come, and what the coins lead to.
import type { ComponentChildren } from 'preact'
import { goalNote, noteGoal } from '../goal'
import { goalOf, levelOf, potOf, type Goal } from '../progress'
import type { Act, ActiveState, Prize } from '../types'
import { Button, Coins, Gems, Missing, Name } from '../ui'
import { Avatar, AvatarPicker } from './Avatar'

/** The id of a prize's card among the prizes. */
export const prizeAt = (id: string) => `prize-${id}`

/** To another tab, and to the thing with that id in it. */
export type Go = (tab: string, at?: string) => void

// ------------------------------------------------------------------------- what the coins lead to

/** The whole of it is one link. `to`: the prize to stop at. */
function ToPrizes({ go, to, children }: { go: Go; to?: Prize; children: ComponentChildren }) {
  return <a class="way" href="?tab=prizes" onClick={e => { e.preventDefault(); go('prizes', to && prizeAt(to.id)) }}>{children}</a>
}

const Title = ({ prize }: { prize: Prize }) =>
  <span class="way-name"><span aria-hidden="true">{prize.icon}</span> <bdi>{prize.name}</bdi></span>

/** `onAgain`: the goal has changed, though the state has not. */
function GoalWay({ goal, state, go, onAgain }: { goal: Goal; state: ActiveState; go: Go; onAgain: () => void }) {
  if (goal.is === 'none') {
    return <ToPrizes go={go}><span class="way-name">לאיזה פרס חוסכים?</span><span class="button way-do">⭐ לבחור יעד</span></ToPrizes>
  }
  const { prize, missing } = goal
  if (goal.is === 'bought') {
    return (
      <div class="way">
        <p class="way-win"><span aria-hidden="true">🎉</span> היעד הושג: <bdi>{prize.name}</bdi></p>
        <div class="actions compact">
          <Button onClick={() => go('prizes')}>לבחור יעד חדש</Button>
          <button type="button" class="link" onClick={() => { noteGoal(state, prize.id); onAgain() }}>לחסוך שוב</button>
        </div>
      </div>
    )
  }
  if (goal.is === 'enough') {
    return (
      <ToPrizes go={go} to={prize}>
        <span class="way-win"><span aria-hidden="true">🎉</span> הגעת ליעד!</span>
        <Title prize={prize} />
        <span class="button button-go way-buy">לקנות</span>
      </ToPrizes>
    )
  }
  return (
    <ToPrizes go={go} to={prize}>
      <Title prize={prize} />
      <progress class="coin" max={prize.price} value={prize.price - missing} aria-label="הדרך ליעד" />
      <Missing amount={missing} kind="coin" />
    </ToPrizes>
  )
}

function PotWay({ state, go }: { state: ActiveState; go: Go }) {
  const { next, ready } = potOf(state)
  const child = state.me.role === 'child'
  if (!next && !ready) return null
  // One thing at a time: what can be done comes before what is far.
  if (child && ready) {
    return <ToPrizes go={go} to={ready}><Title prize={ready} /><span class="button way-do way-pot">להציע לכולם</span></ToPrizes>
  }
  return (
    <ToPrizes go={go} to={next ?? ready}>
      {next && <>
        <Title prize={next} />
        <progress class="gem" max={next.price} value={Math.max(0, state.balances.group)} aria-label="הדרך לפרס המשפחתי" />
        <Missing amount={next.price - state.balances.group} kind="gem" />
      </>}
      {ready && <span class="way-ready">הקופה מספיקה: <bdi>{ready.name}</bdi></span>}
    </ToPrizes>
  )
}

// ------------------------------------------------------------------------- level and streak

function Level({ coins }: { coins: number }) {
  const { from, to, level } = levelOf(coins)
  return (
    <div class="level">
      <p class="pill pill-level"><span aria-hidden="true">⭐</span> רמה <bdi>{level}</bdi></p>
      <progress class="coin" max={to - from} value={Math.max(0, coins - from)} aria-label={`הדרך לרמה ${level + 1}`} />
      <p>עוד <span class="nowrap"><bdi>{to - coins}</bdi> <span aria-hidden="true">🪙</span><span class="sr-only">מטבעות</span></span> לרמה <bdi>{level + 1}</bdi></p>
    </div>
  )
}

// -------------------------------------------------------------------------

/** Changes whenever the card may have grown or shrunk, which moves whatever is under it. */
export const heroShape = (state: ActiveState) => {
  const goal = goalOf(state, goalNote(state)), { next, ready } = potOf(state)
  return [goal && [goal.is, 'prize' in goal && goal.prize], next, ready, (state.stats?.[state.me.id]?.streak ?? 0) > 0]
}

export function Hero({ state, act, go, onAgain }: { state: ActiveState; act: Act; go: Go; onAgain: () => void }) {
  const { me, members, tasks, balances, rankings, stats } = state
  const child = me.role === 'child'
  const children = members.filter(m => m.role === 'child' && m.status === 'active')
  // Missing in a state cached before there were streaks.
  const streak = child && stats ? stats[me.id]?.streak ?? 0 : null
  const waiting = tasks.filter(t => t.status === 'submitted' && t.assigneeId === me.id).length
  const earned = rankings.total.find(r => r.memberId === me.id)?.coins ?? 0
  const goal = child ? goalOf(state, goalNote(state)) : null
  // The best moment of all gets the whole width.
  const won = goal?.is === 'enough' || goal?.is === 'bought'
  return (
    <section class="hero" aria-label="הכרטיס שלי">
      <div class="hero-top">
        <AvatarPicker state={state} act={act} />
        <div class="hero-who">
          <h2>שלום, <bdi>{me.name}</bdi></h2>
          {child && <div class="pills">
            {streak !== null && (streak > 0 || !waiting) && (
              <p class="pill"><span aria-hidden="true">🔥</span> {streak > 1 ? <><bdi>{streak}</bdi> ימים ברצף</>
                : streak ? 'יום אחד ברצף' : 'המטלה הבאה פותחת רצף'}</p>
            )}
            {/* Only approved tasks count for a streak, so whoever waits for a parent is told that beside it. */}
            {streak !== null && waiting > 0 && (
              <p class="pill"><span aria-hidden="true">⏳</span> {waiting > 1 ? <><bdi>{waiting}</bdi> מטלות מחכות לאישור</> : 'מטלה אחת מחכה לאישור'}</p>
            )}
          </div>}
        </div>
      </div>
      {child && <Level coins={earned} />}
      <section class={won ? 'tiles tiles-won' : child ? 'tiles' : 'tiles tiles-parent'} aria-label="היתרות">
        {child && (
          <div class={won ? 'tile tile-won' : 'tile'}>
            <p class="tile-top">שלי <Coins pops amount={balances.personal[me.id] ?? 0} /></p>
            {goal && <GoalWay goal={goal} state={state} go={go} onAgain={onAgain} />}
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
