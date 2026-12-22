// Who is in the home. For the owner only.
import { useState } from 'preact/hooks'
import type { Act, ActiveState, Member } from '../types'
import { Button, ConfirmDialog, Dialog, JoinCode, Section, ShareJoinCode } from '../ui'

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

export function Members({ state: { members, household }, act, locked }: {
  state: ActiveState; act: Act; locked: boolean
}) {
  const active = members.filter(m => m.status === 'active')
  const [changing, setChanging] = useState<{ id: string; to: Kind } | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [login, setLogin] = useState<{ id: string; code: string } | null>(null)
  const [rotating, setRotating] = useState(false)
  const change = active.find(m => m.id === changing?.id && !isKind(m, changing.to))
  const remove = active.find(m => m.id === removing)
  const loginFor = active.find(m => m.id === login?.id)

  // A dialog also closes when the area locks; only a parent's own closing forgets it.
  const unlessLocked = (close: () => void) => () => { if (!locked) close() }

  const loginCode = async (m: Member) => {
    const r = await act('create_login_code', { p_member_id: m.id })
    if (r.ok) setLogin({ id: m.id, code: r.value as string })
  }

  return (
    <Section title="בני הבית">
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
                    if (k.role === m.role) void setKind(act, m, k)
                    else setChanging({ id: m.id, to: k })
                  }}>{k.label}</Button>
                ))}
              </div>
              <div class="actions compact">
                <Button variant="plain" onClick={() => { void loginCode(m) }}>קוד כניסה</Button>
                <Button variant="plain" onClick={() => setRemoving(m.id)}>להסיר</Button>
              </div>
            </>}
        </article>
      ))}

      <div class="card wide">
        <h3>קוד הצטרפות</h3>
        <ShareJoinCode code={household.joinCode!} />
        <button type="button" class="link" onClick={() => setRotating(true)}>להחליף קוד</button>
      </div>

      <ConfirmDialog open={change !== undefined && !locked} title="לשנות תפקיד?" confirm="לשנות"
        onClose={unlessLocked(() => setChanging(null))} onConfirm={() => setKind(act, change!, changing!.to)}>
        {change && (changing!.to.role === 'parent'
          ? <p><bdi>{change.name}</bdi>: תהיה גישה לאזור ההורים עם הקוד הסודי, ומטלות שלא הסתיימו יחזרו ללוח.</p>
          : <p><bdi>{change.name}</bdi>: מעכשיו {changing!.to.label}. לא תהיה יותר גישה לאזור ההורים.</p>)}
      </ConfirmDialog>

      <ConfirmDialog open={remove !== undefined && !locked} title="להסיר מהבית?" confirm="להסיר" variant="danger"
        onClose={unlessLocked(() => setRemoving(null))} onConfirm={() => act('remove_member', { p_member_id: remove!.id })}>
        {remove && <p><bdi>{remove.name}</bdi>: החיבור לבית ינותק. מטלות שלא הסתיימו יחזרו ללוח, וההיסטוריה נשמרת.</p>}
      </ConfirmDialog>

      <ConfirmDialog open={rotating && !locked} title="להחליף את קוד ההצטרפות?" confirm="להחליף"
        onClose={unlessLocked(() => setRotating(false))} onConfirm={() => act('rotate_join_code')}>
        <p>הקוד הישן יפסיק לעבוד. זה לא משפיע על מי שכבר בבית.</p>
      </ConfirmDialog>

      <Dialog open={loginFor !== undefined && !locked} title="קוד כניסה" onClose={unlessLocked(() => setLogin(null))}>
        {loginFor && <>
          <p>הקוד של <bdi>{loginFor.name}</bdi> לטלפון חדש:</p>
          <JoinCode code={login!.code} />
          <p>בטלפון החדש בוחרים ״יש לי קוד כניסה לטלפון חדש״. הקוד טוב לשעה אחת ולשימוש אחד.</p>
        </>}
        <div class="actions"><Button variant="plain" onClick={() => setLogin(null)}>סגירה</Button></div>
      </Dialog>
    </Section>
  )
}
