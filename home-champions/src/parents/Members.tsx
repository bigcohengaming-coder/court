// Who is in the home. Every parent sees the usernames and sets new passwords; the rest is the owner's.
import { useEffect, useRef, useState } from 'preact/hooks'
import { useListGuard } from '../guard'
import { Avatar } from '../screens/Avatar'
import { errorsFor, fieldOf, Form, mistakes, NewPasswordField, type Errors, type Values } from '../screens/Form'
import type { Act, ActiveState, Member } from '../types'
import { Button, CoinIcon, ConfirmDialog, Dialog, Section, ShareJoinCode } from '../ui'
import { Entry } from './Entry'

/** What a member can be: the role, with a child's gender. */
export const MEMBER_KINDS = [
  { label: 'ילד', role: 'child', gender: 'male' },
  { label: 'ילדה', role: 'child', gender: 'female' },
  { label: 'הורה', role: 'parent', gender: null }
] as const

type Kind = (typeof MEMBER_KINDS)[number]

const isKind = (m: Member, k: Kind) => m.role === k.role && m.gender === k.gender
const setKind = (act: Act, m: Member, k: Kind) =>
  act('set_member_role', { p_member_id: m.id, p_role: k.role, p_gender: k.gender })

// Only letters and digits count, so that a space, a point or an emoji does not hide a match.
const bare = (name: string) => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') || name

/** Those who are, or were, in the home under the name of someone who asks to join. */
export const namesakes = (members: Member[], asking: Member) =>
  members.filter(m => (m.status === 'active' || m.status === 'removed') && bare(m.name) === bare(asking.name))

const Username = ({ of }: { of: Member }) => <span class="username">שם המשתמש: <bdi>{of.username}</bdi></span>

/** Said in place of the form, which had the focus. */
function PasswordSet({ of, mine }: { of: Member; mine: boolean }) {
  const ref = useRef<HTMLParagraphElement>(null)
  useEffect(() => ref.current!.focus(), [])
  return (
    <>
      <p ref={ref} role="status" tabIndex={-1}><strong>הסיסמה הוחלפה.</strong></p>
      <p>{mine ? 'מעכשיו נכנסים איתה.' : <>עכשיו צריך למסור את הסיסמה החדשה ל<bdi>{of.name}</bdi>.</>}</p>
      <p><Username of={of} /></p>
    </>
  )
}

/** The content of the dialog that sets a new password. */
function NewPassword({ of, mine, act, onClose }: { of: Member; mine: boolean; act: Act; onClose: () => void }) {
  const [done, setDone] = useState(false)
  async function save({ password }: Values): Promise<Errors | void> {
    const wrong = mistakes({ password })
    if (wrong) return wrong
    const r = await act('reset_password',
      { p_member_id: of.id, p_password: password, p_own: mine ? of.username : null },
      { quiet: code => fieldOf(code) !== undefined })
    if (r.ok) setDone(true)
    // What is not about the field is in the toast, as for all that parents do.
    else if (fieldOf(r.code)) return errorsFor(r.code)
  }
  return (
    <>
      {done ? <PasswordSet of={of} mine={mine} /> : <>
        <p><Username of={of} /></p>
        <p>{mine
          ? 'הסיסמה הישנה תפסיק לעבוד. כדאי לשמור את החדשה במקום בטוח.'
          : <>הסיסמה הישנה תפסיק לעבוד. את החדשה צריך למסור ל<bdi>{of.name}</bdi>.</>}</p>
        <p>תוך שעה בערך יהיה צריך להיכנס איתה מחדש בכל טלפון {mine ? 'אחר ' : ''}שמחובר למשתמש הזה.</p>
        <Form submit="להחליף סיסמה" onSubmit={save}>
          {errors => <NewPasswordField error={errors.password} />}
        </Form>
      </>}
      <div class="actions"><Button variant="plain" onClick={onClose}>{done ? 'סגירה' : 'חזרה'}</Button></div>
    </>
  )
}

export function Members({ state: { me, members, household, balances }, act, locked, shown }: {
  state: ActiveState; act: Act; locked: boolean
  /** False while another part of the area shows. */
  shown: boolean
}) {
  const active = members.filter(m => m.status === 'active')
  const removed = members.filter(m => m.status === 'removed')
  const [changing, setChanging] = useState<{ id: string; to: Kind } | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [rotating, setRotating] = useState(false)
  const [resetting, setResetting] = useState<string | null>(null)
  const change = active.find(m => m.id === changing?.id && !isKind(m, changing.to))
  const remove = active.find(m => m.id === removing)
  const reset = active.find(m => m.id === resetting)
  const guard = useListGuard(JSON.stringify([active, locked, shown]), act, { replaces: true })

  // A dialog also closes when the area locks; only a parent's own closing forgets it.
  const unlessLocked = (close: () => void) => () => { if (!locked) close() }

  return (
    <Section title="בני הבית">
      <p class="quiet">לוחצים על שם כדי לקבוע סיסמה חדשה{me.isOwner && ', לשנות תפקיד או להסיר'}.</p>
      <div class="entries" {...guard.props}>
      {active.map(m => (
        <Entry key={m.id} label={m.name} icon={<Avatar members={members} id={m.id} />}
          about={<><span>{MEMBER_KINDS.find(k => isKind(m, k))?.label}{m.isOwner && ' · החשבון שפתח את הבית'}</span> <Username of={m} /></>}>
          {me.isOwner && !m.isOwner && (
            <div class="switch" role="group" aria-label={`התפקיד של ${m.name}`}>
              {MEMBER_KINDS.map(k => (
                <Button key={k.label} variant="plain" aria-pressed={isKind(m, k)} onClick={() => {
                  if (isKind(m, k)) return
                  // Moving between child and parent changes much more than a word, so it asks.
                  if (k.role === m.role) void setKind(guard.act, m, k)
                  else setChanging({ id: m.id, to: k })
                }}>{k.label}</Button>
              ))}
            </div>
          )}
          <div class="actions compact">
            <Button variant="plain" onClick={() => setResetting(m.id)}>סיסמה חדשה</Button>
            {me.isOwner && !m.isOwner && <button type="button" class="link" onClick={() => setRemoving(m.id)}>להסיר</button>}
          </div>
        </Entry>
      ))}
      </div>

      {me.isOwner && (
        <div class="card invite" id="join-code" tabIndex={-1}>
          <h3>להזמין לבית: קוד הצטרפות</h3>
          <ShareJoinCode code={household.joinCode!} />
          <button type="button" class="link" onClick={() => setRotating(true)}>להחליף קוד</button>
        </div>
      )}

      {removed.length > 0 && (
        <details>
          <summary>הוסרו מהבית (<bdi>{removed.length}</bdi>)</summary>
          <p class="quiet">המטבעות וההיסטוריה שמורים. כדי לחזור, נכנסים עם אותו שם משתמש, מצטרפים שוב עם קוד ההצטרפות, ומחכים לאישור שלכם.</p>
          <ul class="rows">
            {removed.map(m => (
              <li key={m.id}>
                <span class="grow"><bdi>{m.name}</bdi><small>{MEMBER_KINDS.find(k => isKind(m, k))?.label} · <Username of={m} /></small></span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <ConfirmDialog open={change !== undefined && !locked} title="לשנות תפקיד?" confirm="לשנות"
        onClose={unlessLocked(() => setChanging(null))} onConfirm={() => setKind(act, change!, changing!.to)}>
        {change && (changing!.to.role === 'parent'
          ? <p><bdi>{change.name}</bdi>: תהיה גישה לאזור ההורים עם הקוד הסודי, ומטלות שלא הסתיימו יחזרו ללוח.</p>
          : <p><bdi>{change.name}</bdi>: מעכשיו {changing!.to.label}. לא תהיה יותר גישה לאזור ההורים.</p>)}
      </ConfirmDialog>

      <ConfirmDialog open={remove !== undefined && !locked} title="להסיר מהבית?" confirm="להסיר" variant="danger"
        onClose={unlessLocked(() => setRemoving(null))} onConfirm={() => act('remove_member', { p_member_id: remove!.id })}>
        {remove && <>
          <p><bdi>{remove.name}</bdi>: החיבור לבית ינותק{remove.role === 'child' && ', ומטלות שלא הסתיימו יחזרו ללוח'}.</p>
          {remove.role === 'child' && (
            <p>המטבעות לא נמחקים: <span class="nowrap"><bdi>{balances.personal[remove.id] ?? 0}</bdi> <CoinIcon kind="coin" /></span> נשמרים, וגם ההיסטוריה.</p>
          )}
          <p>אפשר לחזור בכל זמן: נכנסים עם אותו שם משתמש, ומצטרפים שוב עם קוד ההצטרפות.</p>
        </>}
      </ConfirmDialog>

      <ConfirmDialog open={rotating && !locked} title="להחליף את קוד ההצטרפות?" confirm="להחליף"
        onClose={unlessLocked(() => setRotating(false))} onConfirm={() => act('rotate_join_code')}>
        <p>הקוד הישן יפסיק לעבוד. זה לא משפיע על מי שכבר בבית.</p>
      </ConfirmDialog>

      <Dialog open={reset !== undefined && !locked} title="סיסמה חדשה" onClose={unlessLocked(() => setResetting(null))}>
        {reset && <NewPassword key={reset.id} of={reset} mine={reset.id === me.id} act={act} onClose={() => setResetting(null)} />}
      </Dialog>
    </Section>
  )
}
