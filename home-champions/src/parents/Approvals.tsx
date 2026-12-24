// Everything that waits for a parent, in one list, each answered in a tap.
import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { messageFor } from '../errors'
import { useListGuard } from '../guard'
import { kindColor } from '../progress'
import type { Act, ActiveState, Purchase, Task } from '../types'
import { Button, CoinIcon, Coins, ConfirmDialog, Dialog, Gems, Section } from '../ui'
import { Who } from '../screens/Avatar'
import { Said, tasksOf } from './Entry'
import { PhotoView } from './PhotoView'
import { MEMBER_KINDS, namesakes } from './Members'
import { lacks } from './Starter'

/** Join requests reach the owner only, so for another parent that list is empty. */
export function waitingFor({ members, tasks, purchases }: ActiveState) {
  const inStatus = (status: Task['status']) => tasks.filter(t => t.status === status)
  return {
    joins: members.filter(m => m.status === 'pending'),
    submitted: inStatus('submitted'),
    asked: inStatus('buyout_requested'),
    ours: inStatus('with_parent'),
    prizes: purchases.filter(p => p.status === 'to_give')
  }
}

export const waitingCount = (state: ActiveState) =>
  Object.values(waitingFor(state)).reduce((n, list) => n + list.length, 0)

/** `who`: whose it is, and what they ask. `beside`: what to answer. */
function Item({ label, icon, category, title, who, beside, children }: {
  label: string; icon: string; category?: string; title: ComponentChildren
  who?: ComponentChildren; beside?: ComponentChildren; children?: ComponentChildren
}) {
  return (
    <article class="card task" aria-label={label} style={{ '--tint': category === undefined ? '#E3ECFC' : kindColor(category).tint }}>
      <div class="task-row">
        <span class="task-icon" aria-hidden="true">{icon}</span>
        <div class={`task-text${label.length > 16 ? ' long' : ''}`}>
          <h3>{title}</h3>
          {who && <p class="asks">{who}</p>}
        </div>
        {beside && <div class="answers">{beside}</div>}
      </div>
      {children}
    </article>
  )
}

/** Approving another user of someone who is, or was, in the home would leave their coins behind. */
function SameName() {
  return (
    <div class="note" role="note">
      <p><strong>השם הזה כבר מוכר בבית.</strong> אם זה אותו אדם, לא מאשרים כאן: אישור מתחיל מאפס, בלי המטבעות וההיסטוריה.</p>
      <p>במקום זה דוחים את הבקשה. בטלפון ההוא לוחצים על ״התנתקות״, ואז נכנסים דרך ״כבר יש לי משתמש״ עם שם המשתמש הקודם.</p>
    </div>
  )
}

/** What the server takes in one call. */
const AT_ONCE = 50
const LOCKED = 'PARENT_LOCKED'
/** How long the server keeps a photo that nobody answers (migration 013). */
const PHOTO_KEPT = 14 * 86400_000

/** All that were on the screen when "approve all" was pressed, and how it ended. */
type Batch = { ids: string[]; coins: number; gems: number; approved: number; code?: string; seen?: boolean }

const Undo = () => <small>לביטול: ״אושרו בשבוע האחרון״</small>

/** What really happened, which is not always what was asked for. */
function BatchSaid({ batch: { ids, coins, gems, approved, code, seen }, tasks }: { batch: Batch; tasks: Task[] }) {
  const some = `${approved === 1 ? 'אושרה' : 'אושרו'} ${tasksOf(approved)} מתוך ${ids.length}.`
  if (code) {
    const left = tasks.some(t => t.status === 'submitted' && ids.includes(t.id))
    return <span>{seen && !left ? 'התשובה לא הגיעה, אבל המטלות האלה כבר לא מחכות לאישור.' : `${approved ? some : ''} ${code === LOCKED ? '' : messageFor(code)}`}</span>
  }
  if (!approved) return <span>המטלות האלה כבר לא חיכו לאישור. שום דבר לא אושר שוב.</span>
  if (approved < ids.length) return <span>{some} השאר כבר לא חיכו לאישור.<Undo /></span>
  return <span>אושרו {tasksOf(approved)}: <Coins amount={coins} /> <Gems amount={gems} /><Undo /></span>
}

const total = (list: Task[], value: 'personalValue' | 'groupValue') => list.reduce((n, t) => n + t[value], 0)

export function Approvals({ state, act, locked, shown, steps }: {
  state: ActiveState; act: Act; locked: boolean
  /** False while another part of the area shows. */
  shown: boolean
  /** The first steps of a new home, until they are done. */
  steps: ComponentChildren
}) {
  const { members, tasks, balances } = state
  const { joins, submitted, asked, ours, prizes } = waitingFor(state)
  // A task a parent did was never submitted, and has no approval to undo.
  const approved = tasks.filter(t => t.status === 'done' && t.submittedAt &&
    members.some(m => m.id === t.assigneeId && m.role === 'child' && m.status === 'active'))
  const proposals = state.purchases.filter(p => p.status === 'proposed')

  const many = submitted.length > 1
  const photos = submitted.filter(t => t.hasPhoto).length

  const [justApproved, setJustApproved] = useState<string | null>(null)
  const [batch, setBatch] = useState<Batch | null>(null)
  const [busy, setBusy] = useState(false)
  const [rejecting, setRejecting] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [cancelling, setCancelling] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const [undoing, setUndoing] = useState<string | null>(null)
  const [closing, setClosing] = useState<string | null>(null)
  const [looking, setLooking] = useState<string | null>(null)
  // Each is gone once it can no longer be done, which closes its dialog.
  const reject = submitted.find(t => t.id === rejecting)
  const look = submitted.find(t => t.id === looking && t.hasPhoto)
  const cancel = prizes.find(p => p.id === cancelling)
  const undo = approved.find(t => t.id === undoing)
  const close = proposals.find(p => p.id === closing)
  const fresh = approved.find(t => t.id === justApproved)

  // One that was finished before the photo was asked for never had any.
  const photoGone = (t: Task) => !!t.needsPhoto && !t.hasPhoto && Date.now() - Date.parse(t.submittedAt!) > PHOTO_KEPT

  // All that can move a button here: what waits, a warning that appears, and the bar.
  const guard = useListGuard(JSON.stringify([
    [...joins, ...submitted, ...asked, ...ours, ...prizes].map(x => x.id),
    submitted.map(t => [t.submittedAt, !!t.hasPhoto, photoGone(t)]),
    asked.map(t => (balances.personal[t.assigneeId!] ?? 0) < t.buyoutPrice),
    joins.map(m => namesakes(members, m).map(x => [x.id, x.status])),
    proposals.map(p => p.id), approved.length > 0, fresh?.id, batch !== null, lacks(state), locked, shown
  ]), act, { replaces: true })

  const approve = async (t: Task) => {
    setBatch(null)
    if ((await guard.act('approve_task', { p_task_id: t.id, p_submitted_at: t.submittedAt })).ok) {
      setLooking(null)
      setJustApproved(t.id)
    }
  }
  /** Those that this screen shows, and no other that arrives meanwhile. */
  const approveAll = async () => {
    if (busy) return
    const b: Batch = { ids: submitted.map(t => t.id), coins: total(submitted, 'personalValue'), gems: total(submitted, 'groupValue'), approved: 0 }
    setBusy(true)
    setJustApproved(null)
    setBatch(null)
    for (let i = 0; i < b.ids.length && !b.code; i += AT_ONCE) {
      const r = await guard.act('approve_tasks', { p_task_ids: b.ids.slice(i, i + AT_ONCE) }, { quiet: code => code !== LOCKED })
      if (r.ok) b.approved += (r.value as { approved: number }).approved
      else Object.assign(b, { code: r.code, seen: r.seen })
    }
    setBusy(false)
    // The locked area says so by itself.
    setBatch(b.code === LOCKED && !b.approved ? null : b)
  }
  const closeReject = () => { setRejecting(null); setNote('') }
  const sendBack = async (e: Event) => {
    e.preventDefault()
    if ((await act('reject_task', { p_task_id: reject!.id, p_note: note })).ok) closeReject()
  }
  // A dialog also closes when the area locks; only a parent's own closing forgets it.
  const unlessLocked = (close: () => void) => () => { if (!locked) close() }
  const who = (id: string | null) => <Who members={members} id={id} />
  const forWhom = (p: Purchase) => p.kind === 'family' ? 'לכל המשפחה' : who(p.requestedBy)
  // Its button is gone with the tasks, and with it the place of whoever goes by the keyboard or by ear.
  useEffect(() => {
    if (!batch || busy || many || locked || document.activeElement !== document.body) return
    heading.current?.focus({ preventScroll: true })
  }, [batch, busy, many, locked])
  // The one main button: the only thing that waits, or all of the finished tasks.
  const main = waitingCount(state) === 1 ? 'go' : 'plain'

  return (
    <Section title="מחכה לכם" headingRef={heading} class={!waitingCount(state) && lacks(state) ? 'untitled' : ''}>
      <div {...guard.props}>
      {joins.map(m => {
        const others = namesakes(members, m)
        return <Item key={m.id} label={`בקשת הצטרפות: ${m.name}`} icon="👋" title={<><bdi>{m.name}</bdi> רוצה להצטרף</>}
          who={!others.length && 'איך לצרף?'}>
          {others.length > 0 && <>
            <SameName />
            <p class="quiet">זה מישהו אחר? איך לצרף?</p>
          </>}
          <div class="switch join">
            {MEMBER_KINDS.map(k => (
              <Button key={k.label} variant="plain" onClick={() => {
                void guard.act('decide_member', { p_member_id: m.id, p_approve: true, p_role: k.role, p_gender: k.gender })
              }}>{k.label}</Button>
            ))}
            <button type="button" class="link" onClick={() => {
              void guard.act('decide_member', { p_member_id: m.id, p_approve: false, p_role: null })
            }}>לדחות</button>
          </div>
        </Item>
      })}

      {many && <>
        <div class="approve-all" role="group" aria-label="כל המטלות שהסתיימו">
          <p><strong>{tasksOf(submitted.length)} מחכות לאישור.</strong></p>
          <p class="values"><Coins amount={total(submitted, 'personalValue')} /> לילדים, <Gems amount={total(submitted, 'groupValue')} /> לקופה</p>
          {photos > 0 && <p class="photos"><span aria-hidden="true">📷</span> {photos === submitted.length ? 'כולן' : photos === 1 ? 'אחת מהן' : `${photos} מהן`} עם תמונה. כדאי להסתכל לפני שמאשרים.</p>}
          <Button aria-disabled={busy} onClick={() => { void approveAll() }}>{busy ? 'רק רגע...' : `לאשר את כל ה-${submitted.length}`}</Button>
        </div>
        <p class="quiet one-by-one">או אחת אחת:</p>
      </>}
      {submitted.map(t => (
        <Item key={t.id} label={t.name} icon={t.icon} category={t.category} title={<bdi>{t.name}</bdi>}
          who={<>{who(t.assigneeId)} <span class="values"><Coins amount={t.personalValue} /> <Gems amount={t.groupValue} /></span>
            {photoGone(t) && <span>התמונה כבר נמחקה</span>}</>}
          beside={<>
            {t.hasPhoto && <Button variant="plain" onClick={() => setLooking(t.id)}><span aria-hidden="true">📷</span> לראות<span class="sr-only"> את התמונה</span></Button>}
            <Button variant={main} onClick={() => { void approve(t) }}>לאשר</Button>
            <button type="button" class="link" onClick={() => setRejecting(t.id)}>לדחות</button>
          </>} />
      ))}

      {asked.map(t => (
        <Item key={t.id} label={t.name} icon={t.icon} category={t.category} title={<bdi>{t.name}</bdi>}
          who={<>{who(t.assigneeId)} <span>בקשה שהורה יעשה, תמורת <Coins amount={t.buyoutPrice} /></span></>}>
          {(balances.personal[t.assigneeId!] ?? 0) < t.buyoutPrice &&
            <p class="missing">אין כרגע מספיק <CoinIcon kind="coin" /> בארנק.</p>}
          <div class="answers">
            <Button variant={main} onClick={() => { void guard.act('decide_buyout', { p_task_id: t.id, p_accept: true }) }}>אני אעשה את זה</Button>
            <button type="button" class="link" onClick={() => { void guard.act('decide_buyout', { p_task_id: t.id, p_accept: false }) }}>לא הפעם</button>
          </div>
        </Item>
      ))}

      {ours.map(t => (
        <Item key={t.id} label={t.name} icon={t.icon} category={t.category} title={<bdi>{t.name}</bdi>}
          who={<>אצל ההורים, לבקשת {who(t.assigneeId)}</>}
          beside={<Button variant={main} onClick={() => { void guard.act('finish_parent_task', { p_task_id: t.id }) }}>סיימתי</Button>} />
      ))}

      {prizes.map(p => (
        <Item key={p.id} label={p.name} icon={p.icon} title={<bdi>{p.name}</bdi>} who={<>פרס למסירה: {forWhom(p)}</>}
          beside={<>
            <Button variant={main} onClick={() => { void guard.act('mark_given', { p_purchase_id: p.id }) }}>נתתי</Button>
            <button type="button" class="link" onClick={() => setCancelling(p.id)}>לבטל</button>
          </>} />
      ))}

      {!waitingCount(state) && !lacks(state) && <p class="all-clear"><span aria-hidden="true">🎉</span> אין כרגע שום דבר שמחכה.</p>}
      {steps}

      {proposals.length > 0 && (
        <details>
          <summary>בהצבעה אצל הילדים (<bdi>{proposals.length}</bdi>)</summary>
          <ul class="rows">
            {proposals.map(p => (
              <li key={p.id}>
                <span aria-hidden="true">{p.icon}</span>
                <span class="grow"><bdi>{p.name}</bdi><small>הצעה של {who(p.requestedBy)}</small></span>
                <Button variant="plain" aria-label={`לבטל הצעה: ${p.name}`} onClick={() => setClosing(p.id)}>לבטל הצעה</Button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {approved.length > 0 && (
        <details>
          <summary>אושרו בשבוע האחרון (<bdi>{approved.length}</bdi>)</summary>
          <ul class="rows">
            {approved.map(t => (
              <li key={t.id}>
                <span aria-hidden="true">{t.icon}</span>
                <span class="grow"><bdi>{t.name}</bdi><small>{who(t.assigneeId)}</small></span>
                <Button variant="plain" aria-label={`לבטל אישור: ${t.name}`} onClick={() => setUndoing(t.id)}>לבטל אישור</Button>
              </li>
            ))}
          </ul>
        </details>
      )}

      <Said about={fresh ?? batch} onDone={() => { setJustApproved(null); setBatch(null) }}>
        {fresh ? <>
          <span>אושר: <bdi>{fresh.name}</bdi></span>
          <Button variant="plain" onClick={() => {
            setJustApproved(null)
            void guard.act('undo_approval', { p_task_id: fresh.id })
          }}>ביטול</Button>
        </> : batch && <BatchSaid batch={batch} tasks={tasks} />}
      </Said>
      </div>

      {/* Unlike the other dialogs, it does not come back once the area is unlocked. */}
      <PhotoView task={locked ? undefined : look} act={act} who={look && who(look.assigneeId)} onClose={() => setLooking(null)}
        onApprove={() => { void approve(look!) }} onReject={() => { setLooking(null); setRejecting(look!.id) }} />

      <Dialog open={reject !== undefined && !locked} title="להחזיר את המטלה?" onClose={unlessLocked(closeReject)}>
        <form onSubmit={sendBack}>
          {reject && <p><bdi>{reject.name}</bdi> · {who(reject.assigneeId)}</p>}
          <div class="field">
            <label for="reject-note">מה חסר? (לא חובה)</label>
            <textarea id="reject-note" maxLength={200} rows={3} value={note} onInput={e => setNote(e.currentTarget.value)} />
          </div>
          <div class="actions">
            <Button type="submit">להחזיר</Button>
            <Button variant="plain" onClick={closeReject}>חזרה</Button>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog open={cancel !== undefined && !locked} title="לבטל את הפרס?" confirm="לבטל ולהחזיר" variant="danger"
        onClose={unlessLocked(() => setCancelling(null))}
        onConfirm={() => act('cancel_purchase', { p_purchase_id: cancel!.id })}>
        {cancel && <p><bdi>{cancel.name}</bdi>: המטבעות יחזרו {cancel.kind === 'family' ? 'לקופה' : 'לארנק'}.</p>}
      </ConfirmDialog>

      <ConfirmDialog open={close !== undefined && !locked} title="לבטל את ההצעה?" confirm="לבטל את ההצעה" variant="danger"
        onClose={unlessLocked(() => setClosing(null))}
        onConfirm={() => act('cancel_purchase', { p_purchase_id: close!.id })}>
        {close && <p>ההצבעה על <bdi>{close.name}</bdi> תיסגר. לא ירדו מטבעות מהקופה, והילדים יוכלו להציע שוב.</p>}
      </ConfirmDialog>

      <ConfirmDialog open={undo !== undefined && !locked} title="לבטל את האישור?" confirm="לבטל את האישור" variant="danger"
        onClose={unlessLocked(() => setUndoing(null))}
        onConfirm={() => act('undo_approval', { p_task_id: undo!.id })}>
        {undo && <p>המטבעות על <bdi>{undo.name}</bdi> יירדו, והמטלה תחזור אל {who(undo.assigneeId)}.</p>}
      </ConfirmDialog>
    </Section>
  )
}
