import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { useListGuard } from '../guard'
import { usePush } from '../push'
import { Account } from './Account'
import { PushCard, pushCard, PushSetting } from './Notifications'
import type { Act, ActiveState, Task, TaskStatus } from '../types'
import { Balances, Button, CoinIcon, Coins, ConfirmDialog, Gems, Missing, Name, Section } from '../ui'

/** A child's own tasks, the ones to act on first. */
const MINE_ORDER: TaskStatus[] = ['claimed', 'buyout_requested', 'submitted', 'with_parent']

const DOING: Partial<Record<TaskStatus, string>> = {
  claimed: 'בביצוע',
  submitted: 'מחכה לאישור',
  buyout_requested: 'בקשה שהורה יעשה',
  with_parent: 'הורה עושה'
}

function TaskCard({ task, children }: { task: Task; children?: ComponentChildren }) {
  return (
    <article class="card" aria-label={task.name}>
      <div class="title-row">
        <span class="icon" aria-hidden="true">{task.icon}</span>
        <h3><bdi>{task.name}</bdi></h3>
      </div>
      <p class="values"><Coins amount={task.personalValue} /> <Gems amount={task.groupValue} /></p>
      {children}
    </article>
  )
}

function MyTask({ task, balance, act, onBuyout }: { task: Task; balance: number; act: Act; onBuyout: () => void }) {
  const on = (name: string) => () => { void act(name, { p_task_id: task.id }) }
  const short = task.buyoutPrice - balance
  return (
    <TaskCard task={task}>
      {task.status === 'claimed' && <>
        {task.assignedByParent && <p class="quiet">ההורים ביקשו ממך</p>}
        {task.note !== null && (
          <p class="note"><strong>כמעט! עוד משהו קטן:</strong> <bdi>{task.note}</bdi></p>
        )}
        <div class="actions stack">
          <Button onClick={on('submit_task')}>בוצע!</Button>
          <Button variant="plain" disabled={short > 0} onClick={onBuyout}>
            שההורה יעשה: <span class="nowrap"><bdi>{task.buyoutPrice}</bdi> <CoinIcon kind="coin" /></span>
          </Button>
        </div>
        {short > 0 && <Missing amount={short} kind="coin" />}
        {!task.assignedByParent && <button type="button" class="link" onClick={on('release_task')}>להחזיר ללוח</button>}
      </>}
      {task.status === 'submitted' && <p class="status"><span aria-hidden="true">⏳</span> מחכה לאישור הורה</p>}
      {task.status === 'buyout_requested' && <>
        <p class="status"><span aria-hidden="true">🤝</span> ביקשת שהורה יעשה</p>
        <div class="actions"><Button variant="plain" onClick={on('cancel_buyout')}>לבטל את הבקשה</Button></div>
      </>}
      {task.status === 'with_parent' && <p class="status"><span aria-hidden="true">✅</span> הורה עושה את זה</p>}
    </TaskCard>
  )
}

export function Board({ state, act }: { state: ActiveState; act: Act }) {
  const { me, members, tasks, balances } = state
  const child = me.role === 'child'
  const balance = balances.personal[me.id] ?? 0
  const isMine = (t: Task) => child && t.assigneeId === me.id
  const mine = tasks.filter(t => isMine(t) && MINE_ORDER.includes(t.status))
    .sort((a, b) => MINE_ORDER.indexOf(a.status) - MINE_ORDER.indexOf(b.status))
  const open = tasks.filter(t => t.status === 'open')
  const others = tasks.filter(t => DOING[t.status] && !isMine(t))
  const done = tasks.filter(t => t.status === 'done')

  const push = usePush()
  const vapidKey = state.vapidPublicKey ?? null

  // A card that changes, leaves or arrives moves the buttons below it.
  const guard = useListGuard(JSON.stringify([
    mine.map(t => [t.id, t.status, t.note !== null, t.buyoutPrice > balance]), open.map(t => t.id), pushCard(push)
  ]), act)

  const [buying, setBuying] = useState<string | null>(null)
  // Gone once the task has moved on, which closes the dialog.
  const buyout = mine.find(t => t.id === buying && t.status === 'claimed' && balance >= t.buyoutPrice)

  return (
    <>
      <h2 class="greeting">שלום, <bdi>{me.name}</bdi></h2>
      <Balances state={state} />

      <PushCard push={push} vapidKey={vapidKey} />

      <div {...guard.props}>
      {child && (
        <Section title="המטלות שלי">
          {mine.map(t => <MyTask key={t.id} task={t} balance={balance} act={guard.act} onBuyout={() => setBuying(t.id)} />)}
          {!mine.length && (
            <p class="quiet">{open.length ? 'אין אצלך מטלות כרגע. אפשר לבחור אחת מהפנויות.' : 'אין אצלך מטלות כרגע.'}</p>
          )}
        </Section>
      )}

      <Section title="פנויות בלוח">
        {open.map(t => (
          <TaskCard key={t.id} task={t}>
            {child && (
              <div class="actions"><Button onClick={() => { void guard.act('claim_task', { p_task_id: t.id }) }}>אני על זה!</Button></div>
            )}
          </TaskCard>
        ))}
        {!open.length && (
          <p class="quiet">
            {child ? 'הלוח נקי! אין מטלות פנויות כרגע.' : 'אין מטלות פנויות. מוסיפים מטלות בלשונית ״הורים״.'}
          </p>
        )}
      </Section>
      </div>

      {others.length > 0 && (
        <Section title={child ? 'מה קורה בבית' : 'מה קורה עכשיו'}>
          <ul class="rows">
            {others.map(t => (
              <li key={t.id}>
                <span aria-hidden="true">{t.icon}</span>
                <span><bdi>{t.name}</bdi><small><Name members={members} id={t.assigneeId} /> · {DOING[t.status]}</small></span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {done.length > 0 && (
        <details>
          <summary>מה שהושלם בשבוע האחרון (<bdi>{done.length}</bdi>)</summary>
          <ul class="rows">
            {done.map(t => (
              <li key={t.id}>
                <span aria-hidden="true">{t.icon}</span>
                <span>
                  <bdi>{t.name}</bdi>
                  {/* A task a parent did was never submitted. */}
                  <small>
                    {t.submittedAt ? <Name members={members} id={t.assigneeId} />
                      : <>הורה עשה, לבקשת <Name members={members} id={t.assigneeId} /></>}
                  </small>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <PushSetting push={push} vapidKey={vapidKey} />
      <Account username={state.username} me={state.me} />

      <ConfirmDialog open={buyout !== undefined} title="שההורה יעשה את זה?" confirm="לבקש מההורים"
        onClose={() => setBuying(null)} onConfirm={() => act('request_buyout', { p_task_id: buyout!.id })}>
        {buyout && <>
          <p><bdi>{buyout.name}</bdi></p>
          <p>המחיר: <span class="nowrap"><bdi>{buyout.buyoutPrice}</bdi> <CoinIcon kind="coin" />.</span> אחרי שהורה יסכים, יישארו לך <span class="nowrap"><bdi>{balance - buyout.buyoutPrice}</bdi> <CoinIcon kind="coin" />.</span></p>
          <p>על המטלה הזאת לא מקבלים מטבעות, לא אישיים ולא לקופה.</p>
        </>}
      </ConfirmDialog>
    </>
  )
}
