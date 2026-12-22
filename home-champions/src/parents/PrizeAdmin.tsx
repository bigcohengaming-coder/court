// The prizes on sale.
import { useRef, useState } from 'preact/hooks'
import { useListGuard } from '../guard'
import { useRequests } from '../requests'
import type { Act, ActiveState, Prize, PrizeKind } from '../types'
import { Button, Coins, ConfirmDialog, Dialog, Field, Gems, IconPicker, Section, Starters } from '../ui'

const ICONS = [
  '🎁', '🥤', '🍦', '🍨', '🍫', '🍬', '🍩', '🧁', '🍕', '🍣', '🍔', '🍟',
  '🎬', '🍿', '🎲', '🎮', '📱', '🎳', '🎡', '🏊', '⚽', '🛍️', '💵', '🌙'
]
const KINDS = [['personal', 'אישי'], ['family', 'משפחתי']] as const

type Draft = Omit<Prize, 'id'>

const EXAMPLES: Draft[] = ([
  ['משקה ריבר', '🥤', 'personal', 30],
  ['גלידה גולדה', '🍦', 'personal', 60],
  ['יוגורט', '🍨', 'personal', 40],
  ['ערב פיצה', '🍕', 'family', 150],
  ['ערב סושי', '🍣', 'family', 250],
  ['ערב סרט', '🎬', 'family', 80],
  ['משחק קופסה', '🎲', 'family', 40]
] as const).map(([name, icon, kind, price]) => ({ name, icon, kind, price }))

const Price = ({ prize }: { prize: Draft }) =>
  prize.kind === 'family' ? <Gems amount={prize.price} /> : <Coins amount={prize.price} />

function PrizeForm({ prize, act, onDone }: { prize: Prize | null; act: Act; onDone: () => void }) {
  const [name, setName] = useState(prize?.name ?? '')
  const [icon, setIcon] = useState(prize?.icon ?? ICONS[0])
  const [kind, setKind] = useState<PrizeKind>(prize?.kind ?? 'personal')
  const [price, setPrice] = useState(String(prize?.price ?? ''))
  const [errors, setErrors] = useState<Record<string, string>>({})
  // Saving again after a lost answer does not make a second one.
  const [requestId] = useState(() => crypto.randomUUID())

  const save = async (e: Event) => {
    e.preventDefault()
    const wrong: Record<string, string> = {}
    if (!name.trim()) wrong.name = 'איך קוראים לפרס?'
    if (!icon) wrong.icon = 'צריך אייקון.'
    if (!/^\d+$/.test(price) || Number(price) < 1 || Number(price) > 100000) wrong.price = 'מספר שלם, מ-1 עד 100,000.'
    setErrors(wrong)
    if (Object.keys(wrong).length) return
    const p = { id: prize?.id, requestId, name, icon, kind, price: Number(price) }
    if ((await act('save_prize', { p })).ok) onDone()
  }

  return (
    <form noValidate onSubmit={save}>
      <Field label="שם הפרס" value={name} maxLength={60} autocomplete="off" error={errors.name}
        onInput={e => setName(e.currentTarget.value)} />
      <IconPicker icons={ICONS} value={icon} onChange={setIcon} error={errors.icon} />
      {/* A prize never changes kind. */}
      {!prize && (
        <fieldset class="field">
          <legend>למי הפרס?</legend>
          <div class="switch">
            {KINDS.map(([id, label]) => (
              <Button key={id} variant="plain" aria-pressed={kind === id} onClick={() => setKind(id)}>{label}</Button>
            ))}
          </div>
        </fieldset>
      )}
      <Field label={kind === 'family' ? 'מחיר 💎 (מהקופה)' : 'מחיר 🪙 (מהארנק)'} value={price} inputMode="numeric"
        autocomplete="off" error={errors.price} onInput={e => setPrice(e.currentTarget.value)} />
      {prize && <p class="quiet">המחיר החדש יחול מהקנייה הבאה.</p>}
      <div class="actions">
        <Button type="submit">לשמור</Button>
        <Button variant="plain" onClick={onDone}>חזרה</Button>
      </div>
    </form>
  )
}

export function PrizeAdmin({ state, act, locked, shape }: {
  state: ActiveState; act: Act; locked: boolean
  /** Changes whenever something above or in this section moves. */
  shape: string
}) {
  const { prizes } = state
  /** A prize's id, or 'new'. */
  const [editing, setEditing] = useState<string | null>(null)
  const [archiving, setArchiving] = useState<string | null>(null)
  const prize = prizes.find(p => p.id === editing) ?? null
  const archive = prizes.find(p => p.id === archiving)

  // Offered to a home that had none, and kept up while the examples are being added.
  const offering = useRef(false)
  if (!prizes.length) offering.current = true
  const examples = offering.current ? EXAMPLES.filter(x => !prizes.some(p => p.name === x.name)) : []

  const guard = useListGuard(shape, act, { replaces: true })
  const requests = useRequests(state)
  const add = (p: Draft) => {
    requests.begin(p.name)
    void requests.send(p.name, requestId => guard.act('save_prize', { p: { ...p, requestId } }))
  }

  // A dialog also closes when the area locks; only a parent's own closing forgets it.
  const unlessLocked = (close: () => void) => () => { if (!locked) close() }

  return (
    <Section title="פרסים">
      <div class="wide"><Button onClick={() => setEditing('new')}>פרס חדש</Button></div>
      <div {...guard.props}>
        <Starters items={examples.map(x => ({
          name: x.name, icon: x.icon,
          detail: `${x.kind === 'family' ? 'משפחתי' : 'אישי'} · ${x.price} ${x.kind === 'family' ? '💎' : '🪙'}`,
          add: () => add(x)
        }))} />
      </div>
      {prizes.map(p => (
        <article key={p.id} class="card" aria-label={p.name}>
          <div class="title-row">
            <span class="icon" aria-hidden="true">{p.icon}</span>
            <h3><bdi>{p.name}</bdi></h3>
            <Price prize={p} />
          </div>
          <p class="quiet">{p.kind === 'family' ? 'פרס משפחתי' : 'פרס אישי'}</p>
          <div class="actions compact">
            <Button variant="plain" onClick={() => setEditing(p.id)}>עריכה</Button>
            <Button variant="plain" onClick={() => setArchiving(p.id)}>להסיר</Button>
          </div>
        </article>
      ))}

      <Dialog open={(editing === 'new' || prize !== null) && !locked} title={editing === 'new' ? 'פרס חדש' : 'עריכת פרס'}
        onClose={unlessLocked(() => setEditing(null))}>
        {editing !== null && <PrizeForm key={editing} prize={prize} act={act} onDone={() => setEditing(null)} />}
      </Dialog>

      <ConfirmDialog open={archive !== undefined && !locked} title="להסיר את הפרס?" confirm="להסיר" variant="danger"
        onClose={unlessLocked(() => setArchiving(null))} onConfirm={() => act('archive_prize', { p_id: archive!.id })}>
        {archive && <p><bdi>{archive.name}</bdi> יוסר מהיכל הפרסים. מה שכבר נקנה עדיין מחכה למסירה, והצבעה פתוחה תתבטל.</p>}
      </ConfirmDialog>
    </Section>
  )
}
