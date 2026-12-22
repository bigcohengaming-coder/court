// Everything that waits for a parent, in one list, each answered in a tap.
import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { useListGuard } from '../guard'
import type { Act, ActiveState, Member, Purchase, Task } from '../types'
import { Button, CoinIcon, Coins, ConfirmDialog, Dialog, Gems, Name, Section } from '../ui'
import { MEMBER_KINDS, namesakes, useLoginCode } from './Members'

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

function Item({ label, icon, title, children }: {
  label: string; icon: string; title: ComponentChildren; children: ComponentChildren
}) {
  return (
    <article class="card" aria-label={label}>
      <div class="title-row">
        <span class="icon" aria-hidden="true">{icon}</span>
        <h3>{title}</h3>
      </div>
      {children}
    </article>
  )
}

/** Approving a second request from someone who is, or was, in the home would leave their coins behind. */
function SameName({ others, onCode }: { others: Member[]; onCode: (m: Member) => void }) {
  if (!others.length) return null
  return (
    <div class="note" role="note">
      <p><strong>השם הזה כבר מוכר בבית.</strong> אם זה אותו אדם, לא מאשרים כאן: אישור פותח משתמש חדש, בלי המטבעות וההיסטוריה.</p>
      {others.map(m => m.isOwner
        ? <p key={m.id}>במקום זה דוחים את הבקשה, ובטלפון ההוא בוחרים ״כניסה להורה שפתח את הבית״.</p>
        : <Button key={m.id} onClick={() => onCode(m)}>
            קוד כניסה ל<bdi>{m.name}</bdi>{others.length > 1 && (m.status === 'removed' ? ' (לא בבית)' : ' (בבית)')}
          </Button>)}
    </div>
  )
}

const UNDO_FOR = 8000

export function Approvals({ state, act, locked }: { state: ActiveState; act: Act; locked: boolean }) {
  const { members, tasks, balances } = state
  const { joins, submitted, asked, ours, prizes } = waitingFor(state)
  // A task a parent did was never submitted, and has no approval to undo.
  const approved = tasks.filter(t => t.status === 'done' && t.submittedAt &&
    members.some(m => m.id === t.assigneeId && m.role === 'child' && m.status === 'active'))
  const proposals = state.purchases.filter(p => p.status === 'proposed')

  const [justApproved, setJustApproved] = useState<string | null>(null)
  const [rejecting, setRejecting] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [cancelling, setCancelling] = useState<string | null>(null)
  const [undoing, setUndoing] = useState<string | null>(null)
  const [closing, setClosing] = useState<string | null>(null)
  // Each is gone once it can no longer be done, which closes its dialog.
  const reject = submitted.find(t => t.id === rejecting)
  const cancel = prizes.find(p => p.id === cancelling)
  const undo = approved.find(t => t.id === undoing)
  const close = proposals.find(p => p.id === closing)
  const fresh = approved.find(t => t.id === justApproved)

  // All that can move a button here: what waits, a warning that appears, and the bar.
  const guard = useListGuard(JSON.stringify([
    [...joins, ...submitted, ...asked, ...ours, ...prizes].map(x => x.id),
    asked.map(t => (balances.personal[t.assigneeId!] ?? 0) < t.buyoutPrice),
    joins.map(m => namesakes(members, m).map(x => [x.id, x.status])),
    proposals.map(p => p.id), approved.length > 0, fresh?.id, locked
  ]), act, { replaces: true })
  const login = useLoginCode(members, guard.act, locked)

  useEffect(() => {
    if (!justApproved) return
    const timer = setTimeout(() => setJustApproved(null), UNDO_FOR)
    return () => clearTimeout(timer)
  }, [justApproved])

  const approve = async (t: Task) => {
    if ((await guard.act('approve_task', { p_task_id: t.id })).ok) setJustApproved(t.id)
  }
  const closeReject = () => { setRejecting(null); setNote('') }
  const sendBack = async (e: Event) => {
    e.preventDefault()
    if ((await act('reject_task', { p_task_id: reject!.id, p_note: note })).ok) closeReject()
  }
  // A dialog also closes when the area locks; only a parent's own closing forgets it.
  const unlessLocked = (close: () => void) => () => { if (!locked) close() }
  const who = (id: string | null) => <Name members={members} id={id} />
  const forWhom = (p: Purchase) => p.kind === 'family' ? 'פרס משפחתי' : <>פרס של {who(p.requestedBy)}</>

  return (
    <Section title="מחכה לכם">
      <div {...guard.props}>
      {joins.map(m => {
        const others = namesakes(members, m)
        return <Item key={m.id} label={`בקשת הצטרפות: ${m.name}`} icon="👋" title={<><bdi>{m.name}</bdi> רוצה להצטרף</>}>
          <SameName others={others} onCode={x => { void login.issue(x) }} />
          <p class="quiet">{others.length ? 'זה מישהו אחר? איך לצרף?' : 'איך לצרף?'}</p>
          <div class="switch">
            {MEMBER_KINDS.map(k => (
              <Button key={k.label} variant="plain" onClick={() => {
                void guard.act('decide_member', { p_member_id: m.id, p_approve: true, p_role: k.role, p_gender: k.gender })
              }}>{k.label}</Button>
            ))}
          </div>
          <button type="button" class="link" onClick={() => {
            void guard.act('decide_member', { p_member_id: m.id, p_approve: false, p_role: null })
          }}>לדחות</button>
        </Item>
      })}

      {submitted.map(t => (
        <Item key={t.id} label={t.name} icon={t.icon} title={<bdi>{t.name}</bdi>}>
          <p>{who(t.assigneeId)} · בוצע, מחכה לאישור</p>
          <p class="values"><Coins amount={t.personalValue} /> <Gems amount={t.groupValue} /></p>
          <div class="actions">
            <Button onClick={() => { void approve(t) }}>לאשר</Button>
            <Button variant="plain" onClick={() => setRejecting(t.id)}>לדחות</Button>
          </div>
        </Item>
      ))}

      {asked.map(t => (
        <Item key={t.id} label={t.name} icon={t.icon} title={<bdi>{t.name}</bdi>}>
          <p>{who(t.assigneeId)} · בקשה שהורה יעשה, תמורת <Coins amount={t.buyoutPrice} /></p>
          {(balances.personal[t.assigneeId!] ?? 0) < t.buyoutPrice &&
            <p class="missing">אין כרגע מספיק <CoinIcon kind="coin" /> בארנק.</p>}
          <div class="actions">
            <Button onClick={() => { void guard.act('decide_buyout', { p_task_id: t.id, p_accept: true }) }}>אני אעשה את זה</Button>
            <Button variant="plain" onClick={() => { void guard.act('decide_buyout', { p_task_id: t.id, p_accept: false }) }}>לא הפעם</Button>
          </div>
        </Item>
      ))}

      {ours.map(t => (
        <Item key={t.id} label={t.name} icon={t.icon} title={<bdi>{t.name}</bdi>}>
          <p>אצל ההורים, לבקשת {who(t.assigneeId)}</p>
          <div class="actions"><Button onClick={() => { void guard.act('finish_parent_task', { p_task_id: t.id }) }}>סיימתי</Button></div>
        </Item>
      ))}

      {prizes.map(p => (
        <Item key={p.id} label={p.name} icon={p.icon} title={<bdi>{p.name}</bdi>}>
          <p>{forWhom(p)} · מחכה למסירה</p>
          <div class="actions"><Button onClick={() => { void guard.act('mark_given', { p_purchase_id: p.id }) }}>נתתי</Button></div>
          <button type="button" class="link" onClick={() => setCancelling(p.id)}>לבטל ולהחזיר מטבעות</button>
        </Item>
      ))}

      {!waitingCount(state) && <p class="quiet">אין כרגע שום דבר שמחכה. 🎉</p>}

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

      {/* Always there, so that screen readers hear what appears in it. */}
      <div class={fresh && 'undo-bar'} role="status">
        {fresh && <>
          <span>אושר: <bdi>{fresh.name}</bdi></span>
          <Button variant="plain" onClick={() => {
            setJustApproved(null)
            void guard.act('undo_approval', { p_task_id: fresh.id })
          }}>ביטול</Button>
        </>}
      </div>
      </div>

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

      {login.dialog}

      <ConfirmDialog open={undo !== undefined && !locked} title="לבטל את האישור?" confirm="לבטל את האישור" variant="danger"
        onClose={unlessLocked(() => setUndoing(null))}
        onConfirm={() => act('undo_approval', { p_task_id: undo!.id })}>
        {undo && <p>המטבעות על <bdi>{undo.name}</bdi> יירדו, והמטלה תחזור אל {who(undo.assigneeId)}.</p>}
      </ConfirmDialog>
    </Section>
  )
}
