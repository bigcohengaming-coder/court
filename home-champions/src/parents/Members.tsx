// Who is in the home. For the owner only.
import { useState } from 'preact/hooks'
import { useListGuard } from '../guard'
import type { Act, ActiveState, Member } from '../types'
import { Button, CoinIcon, ConfirmDialog, Dialog, JoinCode, Section, ShareJoinCode } from '../ui'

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

/** Makes a login code and shows it in a dialog, which the caller puts in the page. */
export function useLoginCode(members: Member[], act: Act, locked: boolean) {
  const [login, setLogin] = useState<{ id: string; code: string } | null>(null)
  const member = members.find(m => m.id === login?.id)
  const issue = async (m: Member) => {
    const r = await act('create_login_code', { p_member_id: m.id })
    if (r.ok) setLogin({ id: m.id, code: r.value as string })
  }
  const close = () => setLogin(null)
  const dialog = (
    <Dialog open={member !== undefined && !locked} title="קוד כניסה" onClose={() => { if (!locked) close() }}>
      {member && <>
        <p>הקוד של <bdi>{member.name}</bdi>{member.status === 'removed' && ', לחזרה לבית'}:</p>
        <JoinCode code={login!.code} />
        <p>בטלפון של <bdi>{member.name}</bdi> פותחים את האפליקציה, בוחרים ״יש לי קוד כניסה״ ומקלידים אותו. הקוד טוב לשעה אחת ולשימוש אחד.</p>
      </>}
      <div class="actions"><Button variant="plain" onClick={close}>סגירה</Button></div>
    </Dialog>
  )
  return { issue, dialog }
}

export function Members({ state: { members, household, balances }, act, locked, shape }: {
  state: ActiveState; act: Act; locked: boolean
  /** Changes whenever something above or in this section moves. */
  shape: string
}) {
  const active = members.filter(m => m.status === 'active')
  const removed = members.filter(m => m.status === 'removed')
  const [changing, setChanging] = useState<{ id: string; to: Kind } | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [rotating, setRotating] = useState(false)
  const change = active.find(m => m.id === changing?.id && !isKind(m, changing.to))
  const remove = active.find(m => m.id === removing)
  const guard = useListGuard(shape, act, { replaces: true })
  const login = useLoginCode(members, guard.act, locked)

  // A dialog also closes when the area locks; only a parent's own closing forgets it.
  const unlessLocked = (close: () => void) => () => { if (!locked) close() }

  return (
    <Section title="בני הבית">
      <div {...guard.props}>
      {active.map(m => (
        <article key={m.id} class="card" aria-label={m.name}>
          <h3><bdi>{m.name}</bdi></h3>
          {m.isOwner
            ? <p class="quiet">הורה · החשבון שפתח את הבית</p>
            : <>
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
              <div class="actions compact">
                <Button variant="plain" onClick={() => { void login.issue(m) }}>קוד כניסה</Button>
                <Button variant="plain" onClick={() => setRemoving(m.id)}>להסיר</Button>
              </div>
            </>}
        </article>
      ))}
      </div>

      <div class="card wide">
        <h3>קוד הצטרפות</h3>
        <ShareJoinCode code={household.joinCode!} />
        <button type="button" class="link" onClick={() => setRotating(true)}>להחליף קוד</button>
      </div>

      {removed.length > 0 && (
        <details>
          <summary>הוסרו מהבית (<bdi>{removed.length}</bdi>)</summary>
          <p class="quiet">המטבעות וההיסטוריה שמורים. כדי להחזיר, מוציאים קוד כניסה ומקלידים אותו בטלפון שחוזר לבית.</p>
          <ul class="rows">
            {removed.map(m => (
              <li key={m.id}>
                <span class="grow"><bdi>{m.name}</bdi><small>{MEMBER_KINDS.find(k => isKind(m, k))?.label}</small></span>
                <Button variant="plain" aria-label={`קוד כניסה: ${m.name}`} onClick={() => { void login.issue(m) }}>קוד כניסה</Button>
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
          <p>אפשר להחזיר בכל זמן: בתחתית ״בני הבית״, תחת ״הוסרו מהבית״, מוציאים קוד כניסה.</p>
        </>}
      </ConfirmDialog>

      <ConfirmDialog open={rotating && !locked} title="להחליף את קוד ההצטרפות?" confirm="להחליף"
        onClose={unlessLocked(() => setRotating(false))} onConfirm={() => act('rotate_join_code')}>
        <p>הקוד הישן יפסיק לעבוד. זה לא משפיע על מי שכבר בבית.</p>
      </ConfirmDialog>

      {login.dialog}
    </Section>
  )
}
