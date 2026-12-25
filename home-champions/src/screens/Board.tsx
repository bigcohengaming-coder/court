import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { useListGuard } from '../guard'
import { usePush } from '../push'
import { kindColor } from '../progress'
import { Account } from './Account'
import { Avatar, Who } from './Avatar'
import { Hero, heroShape, type Go } from './Hero'
import { PhotoSubmit, useCamera } from './PhotoSubmit'
import { PushCard, pushCard, PushSetting } from './Notifications'
import type { Act, ActiveState, Task, TaskStatus } from '../types'
import { Blank, Button, CoinIcon, Coins, ConfirmDialog, Gems, Missing, Section } from '../ui'

/** A child's own tasks, the ones to act on first. */
const MINE_ORDER: TaskStatus[] = ['claimed', 'buyout_requested', 'submitted', 'with_parent']

/** With a child, and not done yet. Such a task is still on the board, for all to see. */
const TAKEN: TaskStatus[] = ['claimed', 'buyout_requested']

const DOING: Partial<Record<TaskStatus, string>> = {
  submitted: 'מחכה לאישור',
  with_parent: 'הורה עושה'
}

/** `beside`: what to press, on the same line where there is room. */
function TaskCard({ task, beside, children }: { task: Task; beside?: ComponentChildren; children?: ComponentChildren }) {
  const { ink, tint } = kindColor(task.category)
  return (
    <article class="card task" aria-label={task.name} style={{ '--kind': ink, '--tint': tint }}>
      <div class="task-row">
        <span class="task-icon" aria-hidden="true">{task.icon}</span>
        <div class={task.name.length > 16 ? 'task-text long' : 'task-text'}>
          <h3><bdi>{task.name}</bdi></h3>
          <p class="kind"><bdi>{task.category}</bdi></p>
          <p class="values"><Coins amount={task.personalValue} /> <Gems amount={task.groupValue} /></p>
        </div>
        {beside}
      </div>
      {children}
    </article>
  )
}

function MyTask({ task, balance, act, onBuyout, onCamera }: {
  task: Task; balance: number; act: Act; onBuyout: () => void; onCamera: () => void
}) {
  const on = (name: string) => () => { void act(name, { p_task_id: task.id }) }
  const short = task.buyoutPrice - balance
  // What is out of the child's hands takes one line.
  const status = task.status === 'submitted' ? <><span aria-hidden="true">⏳</span> מחכה לאישור הורה</>
    : task.status === 'with_parent' ? <><span aria-hidden="true">✅</span> הורה עושה את זה</> : null
  return (
    <TaskCard task={task} beside={status && <p class="task-status">{status}</p>}>
      {task.status === 'claimed' && <>
        {task.assignedByParent && <p class="asked">ההורים ביקשו ממך</p>}
        {task.note !== null && (
          <p class="note"><strong>כמעט! עוד משהו קטן:</strong> <bdi>{task.note}</bdi></p>
        )}
        {task.needsPhoto && <p class="asked">ההורים ביקשו תמונה של התוצאה</p>}
        <div class="actions wide done-row">
          {!task.needsPhoto && <Button onClick={on('submit_task')}><span aria-hidden="true">✓</span> בוצע!</Button>}
          <Button variant={task.needsPhoto ? 'go' : 'plain'} onClick={onCamera}><span aria-hidden="true">📷</span> בוצע, עם תמונה</Button>
        </div>
        <div class="actions minor">
          {task.assignedByParent
            ? <Button variant="plain" disabled={short > 0} onClick={onBuyout}>
              שההורה יעשה: <span class="nowrap"><bdi>{task.buyoutPrice}</bdi> <CoinIcon kind="coin" /></span>
            </Button>
            : <button type="button" class="link" onClick={on('release_task')}>להחזיר ללוח</button>}
        </div>
        {task.assignedByParent && short > 0 && <p><Missing amount={short} kind="coin" /></p>}
      </>}
      {task.status === 'buyout_requested' && <>
        <p class="status"><span aria-hidden="true">🤝</span> ביקשת שהורה יעשה</p>
        <div class="actions"><Button variant="plain" onClick={on('cancel_buyout')}>לבטל את הבקשה</Button></div>
      </>}
    </TaskCard>
  )
}

export function Board({ state, act, go, say }: { state: ActiveState; act: Act; go: Go; say: (text: string) => void }) {
  const { me, members, tasks, balances } = state
  const child = me.role === 'child'
  const balance = balances.personal[me.id] ?? 0
  const isMine = (t: Task) => child && t.assigneeId === me.id
  const mine = tasks.filter(t => isMine(t) && MINE_ORDER.includes(t.status))
    .sort((a, b) => MINE_ORDER.indexOf(a.status) - MINE_ORDER.indexOf(b.status))
  const open = tasks.filter(t => t.status === 'open')
  const taken = tasks.filter(t => TAKEN.includes(t.status))
  const others = tasks.filter(t => DOING[t.status] && !isMine(t))
  const done = tasks.filter(t => t.status === 'done')

  // Nothing of theirs yet: whoever has just joined is told how it goes.
  const fresh = child && !mine.length && state.stats !== undefined && !state.stats[me.id]?.done

  const push = usePush()
  const vapidKey = state.vapidPublicKey ?? null

  // To save for the same prize again is only noted on the phone, and still changes the hero's card.
  const [, setAgain] = useState(0)
  // A card that changes, leaves or arrives, the hero's too, moves the buttons below it.
  const guard = useListGuard(JSON.stringify([
    mine.map(t => [t.id, t.status, t.note !== null, t.assignedByParent, t.buyoutPrice > balance, !!t.needsPhoto]), open.map(t => t.id), pushCard(push), heroShape(state), fresh
  ]), act)

  const [buying, setBuying] = useState<string | null>(null)
  // Gone once the task has moved on, which closes the dialog.
  const buyout = mine.find(t => t.id === buying && t.status === 'claimed' && t.assignedByParent && balance >= t.buyoutPrice)

  // The task that the camera was opened for, and then the photo of it.
  const aim = useRef<string | null>(null)
  const [shot, setShot] = useState<{ task: string; file: File; sending?: boolean } | null>(null)
  const camera = useCamera(file => { if (aim.current) setShot({ task: aim.current, file }) })
  const pictured = mine.find(t => t.id === shot?.task && t.status === 'claimed')
  // It may have moved on, also while the camera was open. The photo must not wait for its return.
  // While it is being sent that is most likely why, and the answer is on its way.
  useEffect(() => {
    if (!shot || pictured || shot.sending) return
    setShot(null)
    const now = mine.find(t => t.id === shot.task)
    say(now?.hasPhoto ? 'התמונה כבר נשלחה'
      : now ? 'המטלה כבר לא מחכה לתמונה.' : 'המטלה כבר לא אצלך, אז התמונה לא נחוצה.')
  }, [shot, pictured])
  /** Of that photo only: another may have taken its place. */
  const sent = (file: File, how: 'sending' | 'ok' | 'failed') => setShot(s =>
    s?.file !== file ? s : how === 'ok' ? null : { ...s, sending: how === 'sending' })

  return (
    <>
      <Hero state={state} act={act} go={go} onAgain={() => setAgain(n => n + 1)} />

      <PushCard push={push} vapidKey={vapidKey} />

      <div {...guard.props}>
      {mine.length > 0 && (
        <Section title="המטלות שלי">
          {mine.map(t => <MyTask key={t.id} task={t} balance={balance} act={guard.act} onBuyout={() => setBuying(t.id)}
            onCamera={() => { aim.current = t.id; camera.open() }} />)}
        </Section>
      )}

      <Section title="הלוח">
        {open.length > 0 && fresh && <p class="quiet">בוחרים מטלה, עושים אותה, והורה מאשר. ככה מרוויחים מטבעות!</p>}
        {open.map(t => (
          <TaskCard key={t.id} task={t} beside={child &&
            <Button onClick={() => { void guard.act('claim_task', { p_task_id: t.id }) }}>אני על זה!</Button>} />
        ))}
        {!open.length && taken.length > 0 && <p class="quiet">אין מטלות פנויות כרגע.</p>}
        {!open.length && !taken.length && (fresh && !tasks.length
          ? <Blank icon="🌱" title="עוד אין מטלות בלוח">
            <p>ברגע שההורים יוסיפו מטלה, היא תופיע כאן. על כל מטלה מקבלים מטבעות, ובמטבעות קונים פרסים.</p>
            {!members.find(m => m.id === me.id)?.avatar && <p>בינתיים אפשר לבחור תמונה: לוחצים על העיגול למעלה.</p>}
          </Blank>
          : child
            ? <Blank icon="✨" title="הלוח נקי!"><p>אין מטלות פנויות כרגע.</p></Blank>
            : <Blank icon="📋" title="אין מטלות פנויות"><p>מוסיפים מטלות בלשונית ״הורים״.</p></Blank>
        )}
        {taken.length > 0 && (
          <ul class="rows" aria-label="מטלות שכבר נלקחו">
            {taken.map(t => (
              <li key={t.id}>
                <span aria-hidden="true">{t.icon}</span>
                <span>
                  <bdi>{t.name}</bdi>
                  <small>{isMine(t)
                    ? <span class="who"><Avatar members={members} id={me.id} size="small" /> אצלך</span>
                    : <Who members={members} id={t.assigneeId} />}</small>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      </div>

      {others.length > 0 && (
        <Section title={child ? 'מה קורה בבית' : 'מה קורה עכשיו'}>
          <ul class="rows">
            {others.map(t => (
              <li key={t.id}>
                <span aria-hidden="true">{t.icon}</span>
                <span><bdi>{t.name}</bdi><small><Who members={members} id={t.assigneeId} /> · {DOING[t.status]}</small></span>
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
                    {t.submittedAt ? <Who members={members} id={t.assigneeId} />
                      : <>הורה עשה, לבקשת <Who members={members} id={t.assigneeId} /></>}
                  </small>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <PushSetting push={push} vapidKey={vapidKey} />
      <Account username={state.username} me={state.me} />

      {camera.input}
      <PhotoSubmit task={pictured} file={shot?.file} act={act} sending={!!shot?.sending} onSent={sent}
        // Closed by the task itself, it is left to the effect above.
        onClose={() => { if (pictured) setShot(null) }}
        onPhoto={file => setShot({ task: pictured!.id, file })} />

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
