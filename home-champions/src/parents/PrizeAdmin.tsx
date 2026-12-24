// The prizes on sale.
import { useState } from 'preact/hooks'
import type { Act, ActiveState, Prize, PrizeKind } from '../types'
import { Blank, Button, Coins, ConfirmDialog, Dialog, Field, Gems, IconPicker, Section } from '../ui'
import { Entry } from './Entry'

const ICONS = [
  '🎁', '🥤', '🍦', '🍨', '🍫', '🍬', '🍩', '🧁', '🍕', '🍣', '🍔', '🍟',
  '🎬', '🍿', '🎲', '🎮', '📱', '🎳', '🎡', '🏊', '⚽', '🛍️', '💵', '🌙'
]
const KINDS = [['personal', 'אישי'], ['family', 'משפחתי']] as const

const Price = ({ prize }: { prize: Prize }) =>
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

export function PrizeAdmin({ state, act, locked, onList }: {
  state: ActiveState; act: Act; locked: boolean
  /** Opens the ready-made list. */
  onList: () => void
}) {
  const { prizes } = state
  /** A prize's id, or 'new'. */
  const [editing, setEditing] = useState<string | null>(null)
  const [archiving, setArchiving] = useState<string | null>(null)
  const prize = prizes.find(p => p.id === editing) ?? null
  const archive = prizes.find(p => p.id === archiving)

  // A dialog also closes when the area locks; only a parent's own closing forgets it.
  const unlessLocked = (close: () => void) => () => { if (!locked) close() }

  return (
    <Section title="פרסים">
      {prizes.length > 0
        ? <div class="actions add">
          <Button onClick={() => setEditing('new')}>פרס חדש</Button>
          <Button variant="plain" onClick={onList}>רשימה מוכנה</Button>
        </div>
        : <Blank icon="🎁" title="עוד אין פרסים">
          <p>הכי מהר לסמן מרשימה מוכנה, עם מחירים שמתאימים למטלות.</p>
          <div class="actions">
            <Button onClick={onList}>רשימה מוכנה</Button>
            <Button variant="plain" onClick={() => setEditing('new')}>פרס חדש</Button>
          </div>
        </Blank>}
      {prizes.length > 0 && <p class="quiet">לוחצים על פרס כדי לערוך או להסיר.</p>}
      {(['personal', 'family'] as const).map(kind => {
        const list = prizes.filter(p => p.kind === kind)
        return list.length > 0 && <div key={kind}>
          <h3 class="entries-title">{kind === 'family' ? 'פרסים משפחתיים' : 'פרסים אישיים'}</h3>
          <div class={`entries entries-${kind}`}>
            {list.map(p => (
              <Entry key={p.id} label={p.name} icon={p.icon} end={<Price prize={p} />}>
                <div class="actions compact">
                  <Button variant="plain" onClick={() => setEditing(p.id)}>עריכה</Button>
                  <button type="button" class="link" onClick={() => setArchiving(p.id)}>להסיר</button>
                </div>
              </Entry>
            ))}
          </div>
        </div>
      })}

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
