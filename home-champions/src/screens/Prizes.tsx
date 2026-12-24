import { useState } from 'preact/hooks'
import { useListGuard } from '../guard'
import { useRequests } from '../requests'
import type { Act, ActiveState, Prize, Purchase } from '../types'
import { Balances, Button, CoinIcon, Coins, ConfirmDialog, Gems, Missing, Section } from '../ui'
import { Who } from './Avatar'
import { noteGoal } from './Hero'

type CardProps = {
  prize: Prize
  /** What there is to pay it with; null where no one balance applies, as for a parent. */
  have: number | null
  /** The button's words; null for a parent. */
  buy: string | null
  proposed?: boolean
  onBuy: () => void
  /** Whether it is the child's goal, and how to make it so or not. Only for a prize that can be one. */
  goal?: boolean
  onGoal?: () => void
}

function PrizeCard({ prize, have, buy, proposed, onBuy, goal, onGoal }: CardProps) {
  const family = prize.kind === 'family'
  const short = have === null ? 0 : prize.price - have
  return (
    <article class={`card prize prize-${prize.kind}${goal ? ' is-goal' : ''}`} aria-label={prize.name}>
      <div class="title-row">
        <span class="task-icon" aria-hidden="true">{prize.icon}</span>
        <h3><bdi>{prize.name}</bdi></h3>
        {family ? <Gems amount={prize.price} /> : <Coins amount={prize.price} />}
      </div>
      {have !== null && short > 0 && (
        <progress class={family ? 'gem' : 'coin'} max={prize.price} value={Math.max(0, have)}
          aria-label="כמה כבר נאסף" />
      )}
      {proposed
        ? <p class="status"><span aria-hidden="true">🗳️</span> בהצבעה עכשיו, למעלה</p>
        : <>
          {short > 0 && <p><Missing amount={short} kind={family ? 'gem' : 'coin'} /></p>}
          {buy && <div class="actions compact">
            <Button disabled={short > 0} onClick={onBuy}>{buy}</Button>
            {onGoal && <button type="button" class="button button-plain goal" aria-pressed={goal} onClick={onGoal}>
              <span aria-hidden="true">{goal ? '★' : '☆'}</span> {goal ? 'היעד שלי' : 'לסמן כיעד'}
            </button>}
          </div>}
        </>}
    </article>
  )
}

function Proposal({ purchase, state, act, onNo }: { purchase: Purchase; state: ActiveState; act: Act; onNo: () => void }) {
  const { me, members, balances } = state
  const children = members.filter(m => m.role === 'child' && m.status === 'active')
  const yes = children.filter(c => purchase.votes.includes(c.id))
  const waiting = children.filter(c => !purchase.votes.includes(c.id))
  const names = (list: typeof children) =>
    list.map((c, i) => <span key={c.id}>{i > 0 && ', '}<Who members={members} id={c.id} /></span>)
  return (
    <article class="card proposal" aria-label={purchase.name}>
      <div class="title-row">
        <span class="task-icon" aria-hidden="true">{purchase.icon}</span>
        <h3><bdi>{purchase.name}</bdi></h3>
        <Gems amount={purchase.price} />
      </div>
      <p class="quiet">הצעה של <Who members={members} id={purchase.requestedBy} />. קונים רק בהסכמה מלאה.</p>
      {yes.length > 0 && <p data-testid="yes"><span aria-hidden="true">✅</span> בעד: {names(yes)}</p>}
      <p data-testid="waiting"><span aria-hidden="true">⏳</span> עוד לא הצביעו: {names(waiting)}</p>
      {balances.group < purchase.price && (
        <p class="missing">אין כרגע מספיק <CoinIcon kind="gem" /> בקופה. אם לא יהיו מספיק באישור האחרון, ההצעה תתבטל.</p>
      )}
      {me.role === 'child' && (purchase.votes.includes(me.id)
        ? <p class="status">ההצבעה שלך נרשמה. מחכים לשאר.</p>
        : <div class="actions">
          <Button onClick={() => { void act('vote_prize', { p_purchase_id: purchase.id, p_yes: true }) }}>אני בעד</Button>
          <Button variant="plain" onClick={onNo}>לא הפעם</Button>
        </div>)}
    </article>
  )
}

function Purchases({ title, list, state }: { title: string; list: Purchase[]; state: ActiveState }) {
  if (!list.length) return null
  return (
    <Section title={title}>
      <ul class="rows">
        {list.map(p => (
          <li key={p.id}>
            <span aria-hidden="true">{p.icon}</span>
            <span>
              <bdi>{p.name}</bdi>
              <small>{p.kind === 'family' ? 'לכל המשפחה' : <Who members={state.members} id={p.requestedBy} />}</small>
            </span>
          </li>
        ))}
      </ul>
    </Section>
  )
}

export function Prizes({ state, act }: { state: ActiveState; act: Act }) {
  const { me, members, balances, prizes, purchases, goalPrizeId } = state
  const child = me.role === 'child'
  const balance = balances.personal[me.id] ?? 0
  const onlyChild = members.filter(m => m.role === 'child' && m.status === 'active').length === 1
  const proposals = purchases.filter(p => p.status === 'proposed')

  // Proposals come and go above the shelves, and a line of what is missing moves what is under it.
  const guard = useListGuard(JSON.stringify([
    proposals.map(p => [p.id, p.votes.length, balances.group < p.price]),
    prizes.map(z => [z.id, z.price > (z.kind === 'family' ? balances.group : balance), z.id === goalPrizeId])
  ]), act)

  const [buying, setBuying] = useState<string | null>(null)
  const requests = useRequests(state)
  const [refusing, setRefusing] = useState<string | null>(null)
  // Each is gone once it can no longer be done, which closes its dialog.
  const buy = prizes.find(z => z.id === buying && z.price <= (z.kind === 'family' ? balances.group : balance)
    && !proposals.some(p => p.prizeId === z.id))
  const refused = proposals.find(p => p.id === refusing && !p.votes.includes(me.id))

  const setGoal = async (id: string | null) => {
    if ((await guard.act('set_goal', { p_prize_id: id })).ok && id) noteGoal(state, id)
  }

  const shelf = (kind: Prize['kind'], title: string) => {
    const list = prizes.filter(z => z.kind === kind)
    return (
      <Section title={title}>
        {list.map(z => (
          <PrizeCard key={z.id} prize={z}
            have={kind === 'family' ? balances.group : child ? balance : null}
            buy={child ? (kind === 'family' ? 'להציע לכולם' : 'לקנות') : null}
            proposed={proposals.some(p => p.prizeId === z.id)}
            onBuy={() => { requests.begin(z.id); setBuying(z.id) }}
            goal={z.id === goalPrizeId}
            onGoal={child && kind === 'personal' ? () => { void setGoal(z.id === goalPrizeId ? null : z.id) } : undefined} />
        ))}
        {!list.length && (
          <p class="blank">{child ? 'עוד אין כאן פרסים. אפשר לבקש מההורים להוסיף.' : 'עוד אין כאן פרסים. מוסיפים בלשונית ״הורים״.'}</p>
        )}
      </Section>
    )
  }

  return (
    <>
      <Balances state={state} />
      <div {...guard.props}>
      {proposals.length > 0 && (
        <Section title="הצבעה משפחתית">
          {proposals.map(p => <Proposal key={p.id} purchase={p} state={state} act={guard.act} onNo={() => setRefusing(p.id)} />)}
        </Section>
      )}
      {shelf('personal', child ? 'הפרסים שלי' : 'פרסים אישיים')}
      {shelf('family', 'פרסים משפחתיים')}
      </div>
      <Purchases title="ממתינים למסירה" list={purchases.filter(p => p.status === 'to_give')} state={state} />
      <Purchases title="ניתנו לאחרונה" list={purchases.filter(p => p.status === 'given').reverse()} state={state} />

      <ConfirmDialog open={buy !== undefined} onClose={() => setBuying(null)}
        title={buy?.kind === 'family' ? 'להציע לכולם?' : 'לקנות?'}
        confirm={buy?.kind === 'family' ? 'להציע' : 'לקנות'}
        onConfirm={() => requests.send(buy!.id, id =>
          act(buy!.kind === 'family' ? 'propose_prize' : 'buy_prize', { p_prize_id: buy!.id, p_request_id: id }))}>
        {buy && <>
          <p><span aria-hidden="true">{buy.icon}</span> <bdi>{buy.name}</bdi></p>
          {buy.kind === 'personal'
            ? <p>המחיר: <span class="nowrap"><bdi>{buy.price}</bdi> <CoinIcon kind="coin" />.</span> יישארו לך <span class="nowrap"><bdi>{balance - buy.price}</bdi> <CoinIcon kind="coin" />.</span></p>
            : <p>
              המחיר: <span class="nowrap"><bdi>{buy.price}</bdi> <CoinIcon kind="gem" /></span> מהקופה. {onlyChild
                ? 'הקנייה מתבצעת מיד.'
                : 'ההצעה היא כבר האישור שלך. הקנייה תתבצע רק בהסכמה מלאה.'}
            </p>}
        </>}
      </ConfirmDialog>

      <ConfirmDialog open={refused !== undefined} onClose={() => setRefusing(null)}
        title="לבטל את ההצעה?" confirm="לבטל את ההצעה" variant="danger"
        onConfirm={() => act('vote_prize', { p_purchase_id: refused!.id, p_yes: false })}>
        {refused && <p>״לא הפעם״ מבטל את ההצעה לקנות את <bdi>{refused.name}</bdi> לכולם.</p>}
      </ConfirmDialog>
    </>
  )
}
