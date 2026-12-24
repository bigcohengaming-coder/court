// The picture of a member, and where they pick one.
import { useState } from 'preact/hooks'
import { AVATARS, memberColor } from '../progress'
import type { Act, ActiveState, Member } from '../types'
import { Dialog, Name } from '../ui'

/** In the order of AVATARS. */
const NAMES = [
  'שועל', 'פנדה', 'אריה', 'טיגריס', 'קואלה', 'צפרדע', 'קוף', 'פינגווין', 'ינשוף', 'נשר', 'זאב', 'חד-קרן',
  'דרקון', 'דינוזאור', 'תמנון', 'כריש', 'דולפין', 'צב', 'פרפר', 'רובוט', 'חייזר', 'חללית', 'אוזניות', 'גיטרה'
]

const letterOf = (name: string) => [...name.trim()][0] ?? '?'

type AvatarProps = { members: Member[]; id: string | null; size?: 'small' | 'big' }

/** Only for the eye: the name is always beside it. Until a picture is picked, the first letter of
 * the name. The face is drawn by the styles, so that it is never read or copied as text. */
export function Avatar({ members, id, size }: AvatarProps) {
  const member = members.find(m => m.id === id)
  return <span class={`avatar${size ? ` avatar-${size}` : ''}`} aria-hidden="true"
    data-face={member ? member.avatar ?? letterOf(member.name) : '?'}
    style={{ background: member ? memberColor(members, member.id) : undefined }} />
}

/** The picture and the name together, on one line. */
export const Who = ({ members, id }: AvatarProps) =>
  <span class="who"><Avatar members={members} id={id} size="small" /> <Name members={members} id={id} /></span>

/** One's own picture: a button that opens the choice, where one press picks. */
export function AvatarPicker({ state: { me, members }, act }: { state: ActiveState; act: Act }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const mine = members.find(m => m.id === me.id)?.avatar ?? null
  const pick = async (avatar: string | null) => {
    if (busy) return
    setBusy(true)
    try {
      if ((await act('set_avatar', { p_avatar: avatar })).ok) setOpen(false)
    } finally {
      setBusy(false)
    }
  }
  const letter = letterOf(me.name)
  return (
    <>
      <button type="button" class="avatar-button" onClick={() => setOpen(true)}>
        <Avatar members={members} id={me.id} size="big" />
        <span class="avatar-pen" aria-hidden="true" />
        <span class="sr-only">{mine ? 'להחליף תמונה' : 'לבחור תמונה'}</span>
      </button>
      <Dialog open={open} title="איזו תמונה תייצג אותך?" onClose={() => setOpen(false)}>
        <div class="faces" aria-busy={busy}>
          <button type="button" class="letter" aria-label={`${letter}, האות הראשונה`} aria-pressed={!mine}
            style={{ background: memberColor(members, me.id) }} onClick={() => { void pick(null) }}>{letter}</button>
          {AVATARS.map((a, i) => (
            <button key={a} type="button" aria-label={NAMES[i]} aria-pressed={mine === a} onClick={() => { void pick(a) }}>{a}</button>
          ))}
        </div>
        <div class="actions"><button type="button" class="button button-plain" onClick={() => setOpen(false)}>חזרה</button></div>
      </Dialog>
    </>
  )
}
