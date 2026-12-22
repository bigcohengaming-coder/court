// The chores: what appears on the board, and who gets asked to do it.
import { useRef, useState } from 'preact/hooks'
import { useListGuard } from '../guard'
import { useRequests } from '../requests'
import type { Act, ActiveState, Chore, Task } from '../types'
import { Button, Coins, ConfirmDialog, Dialog, Field, Gems, IconPicker, Name, Section, Starters } from '../ui'

const ICONS = [
  '🧺', '👕', '🧦', '🍽️', '🫧', '🧽', '🗑️', '♻️', '🧹', '🪣', '🛏️', '🧸',
  '📚', '🐶', '🐱', '🐠', '🪴', '🌿', '🛒', '🍳', '🥪', '🚿', '🚽', '🚗'
]
const DAYS = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש']
const DAY_NAMES = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת']
const RECURRENCES = [['once', 'חד-פעמית'], ['daily', 'כל יום'], ['weekdays', 'בימים קבועים']] as const

type Draft = Omit<Chore, 'id'>

const EXAMPLES: Draft[] = ([
  ['קיפול כביסה', '🧺', 'כביסה', 10, 5],
  ['פינוי מדיח', '🍽️', 'מטבח', 5, 5],
  ['הוצאת זבל', '🗑️', 'ניקיון', 5, 3]
] as const).map(([name, icon, category, personalValue, groupValue]) =>
  ({ name, icon, category, personalValue, groupValue, buyoutPrice: personalValue * 2, recurrence: 'daily', weekdays: [] }))

const when = ({ recurrence, weekdays }: Draft) =>
  recurrence === 'once' ? 'חד-פעמית'
    : recurrence === 'daily' ? 'כל יום'
      : `בימים ${weekdays.map(d => DAYS[d]).join(', ')}`

const doubled = (personal: number) => Math.min(10000, Math.max(1, personal * 2))
const whole = (s: string, min: number) => /^\d+$/.test(s) && Number(s) >= min && Number(s) <= 10000

function ChoreForm({ chore, categories, act, onDone }: {
  chore: Chore | null; categories: string[]; act: Act; onDone: () => void
}) {
  const [name, setName] = useState(chore?.name ?? '')
  const [icon, setIcon] = useState(chore?.icon ?? ICONS[0])
  const [category, setCategory] = useState(chore?.category ?? '')
  const [personal, setPersonal] = useState(String(chore?.personalValue ?? 10))
  const [group, setGroup] = useState(String(chore?.groupValue ?? 5))
  // Null follows the personal value, doubled, until the price itself is edited.
  const [price, setPrice] = useState<string | null>(
    chore && chore.buyoutPrice !== doubled(chore.personalValue) ? String(chore.buyoutPrice) : null)
  const [recurrence, setRecurrence] = useState<Chore['recurrence']>(chore?.recurrence ?? 'once')
  const [days, setDays] = useState(chore?.weekdays ?? [])
  const [errors, setErrors] = useState<Record<string, string>>({})
  // Saving again after a lost answer does not make a second one.
  const [requestId] = useState(() => crypto.randomUUID())
  const form = useRef<HTMLFormElement>(null)
  const buyout = price ?? (whole(personal, 0) ? String(doubled(Number(personal))) : '')

  const save = async (e: Event) => {
    e.preventDefault()
    const wrong: Record<string, string> = {}
    if (!name.trim()) wrong.name = 'איך קוראים למטלה?'
    if (!icon) wrong.icon = 'צריך אייקון.'
    if (!category.trim()) wrong.category = 'צריך סוג, למשל כביסה.'
    if (!whole(personal, 0)) wrong.personal = 'מספר שלם, עד 10,000.'
    if (!whole(group, 0)) wrong.group = 'מספר שלם, עד 10,000.'
    if (price !== null && !whole(price, 1)) wrong.price = 'מספר שלם, מ-1 עד 10,000.'
    if (recurrence === 'weekdays' && !days.length) wrong.days = 'בוחרים לפחות יום אחד.'
    setErrors(wrong)
    if (Object.keys(wrong).length) {
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('.error')?.scrollIntoView({ block: 'center' }))
      return
    }
    const p = {
      id: chore?.id, requestId, name, icon, category, recurrence, weekdays: days,
      personalValue: Number(personal), groupValue: Number(group), buyoutPrice: price === null ? null : Number(price)
    }
    if ((await act('save_chore', { p })).ok) onDone()
  }

  return (
    <form ref={form} noValidate onSubmit={save}>
      <Field label="שם המטלה" value={name} maxLength={60} autocomplete="off" error={errors.name}
        onInput={e => setName(e.currentTarget.value)} />
      <IconPicker icons={ICONS} value={icon} onChange={setIcon} error={errors.icon} />
      <Field label="סוג" value={category} maxLength={30} autocomplete="off" error={errors.category} hint="למשל: כביסה"
        onInput={e => setCategory(e.currentTarget.value)} />
      {categories.length > 0 && (
        <div class="chips" role="group" aria-label="סוגים קיימים">
          {categories.map(c => (
            <button key={c} type="button" aria-pressed={category === c} onClick={() => setCategory(c)}><bdi>{c}</bdi></button>
          ))}
        </div>
      )}
      <div class="pair">
        <Field label="שווי אישי 🪙" value={personal} inputMode="numeric" autocomplete="off" error={errors.personal}
          onInput={e => setPersonal(e.currentTarget.value)} />
        <Field label="שווי קבוצתי 💎" value={group} inputMode="numeric" autocomplete="off" error={errors.group}
          onInput={e => setGroup(e.currentTarget.value)} />
      </div>
      <Field label="מחיר שההורה יעשה 🪙" value={buyout} inputMode="numeric" autocomplete="off" error={errors.price}
        onInput={e => setPrice(e.currentTarget.value)} />
      <fieldset class="field">
        <legend>מתי חוזרת?</legend>
        <div class="switch">
          {RECURRENCES.map(([id, label]) => (
            <Button key={id} variant="plain" aria-pressed={recurrence === id} onClick={() => setRecurrence(id)}>{label}</Button>
          ))}
        </div>
        {recurrence === 'weekdays' && (
          <div class="days">
            {DAYS.map((d, i) => (
              <button key={d} type="button" aria-label={`יום ${DAY_NAMES[i]}`} aria-pressed={days.includes(i)}
                onClick={() => setDays(days.includes(i) ? days.filter(x => x !== i) : [...days, i].sort())}>{d}</button>
            ))}
          </div>
        )}
        {errors.days && <p class="error">{errors.days}</p>}
      </fieldset>
      {chore && (
        <p class="quiet">השינויים יחולו על הפעמים הבאות, וגם על המטלה שבלוח אם היא עוד פנויה. מטלה שכבר נלקחה נשארת כמו שהייתה.</p>
      )}
      <div class="actions">
        <Button type="submit">לשמור</Button>
        <Button variant="plain" onClick={onDone}>חזרה</Button>
      </div>
    </form>
  )
}

export function Chores({ state, act, locked, shape }: {
  state: ActiveState; act: Act; locked: boolean
  /** Changes whenever something above or in this section moves. */
  shape: string
}) {
  const { chores = [], tasks, members } = state
  /** A chore's id, or 'new'. */
  const [editing, setEditing] = useState<string | null>(null)
  const [archiving, setArchiving] = useState<string | null>(null)
  const [assigning, setAssigning] = useState<{ task: string; to?: string } | null>(null)
  const [returning, setReturning] = useState<string | null>(null)
  const chore = chores.find(c => c.id === editing) ?? null
  const archive = chores.find(c => c.id === archiving)
  // What can still be given to a child, or taken back from one.
  const movable = tasks.filter(t => t.status === 'open' || t.status === 'claimed')
  const assign = movable.find(t => t.id === assigning?.task)
  const giveBack = movable.find(t => t.id === returning && t.status === 'claimed')
  const others = (t: Task) => members.filter(m => m.role === 'child' && m.status === 'active' && m.id !== t.assigneeId)
  const chosen = assign && others(assign).find(m => m.id === assigning!.to)
  // Held by a child although the chore itself was removed.
  const leftovers = movable.filter(t => t.status === 'claimed' && !chores.some(c => c.id === t.choreId))
  const who = (t: Task) => <Name members={members} id={t.assigneeId} />

  // Offered to a home that had none, and kept up while the examples are being added.
  const offering = useRef(false)
  if (!chores.length) offering.current = true
  const examples = offering.current ? EXAMPLES.filter(x => !chores.some(c => c.name === x.name)) : []

  const guard = useListGuard(shape, act, { replaces: true })
  const requests = useRequests(state)
  const add = (p: Draft) => {
    requests.begin(p.name)
    void requests.send(p.name, requestId => guard.act('save_chore', { p: { ...p, requestId } }))
  }

  // A dialog also closes when the area locks; only a parent's own closing forgets it.
  const unlessLocked = (close: () => void) => () => { if (!locked) close() }

  const giveAndTake = (t: Task) => <>
    {others(t).length > 0 && <Button onClick={() => setAssigning({ task: t.id })}>להקצות</Button>}
    {t.status === 'claimed' && <Button variant="plain" onClick={() => setReturning(t.id)}>להחזיר ללוח</Button>}
  </>

  return (
    <Section title="מטלות">
      <div class="wide"><Button onClick={() => setEditing('new')}>מטלה חדשה</Button></div>
      <div {...guard.props}>
        <Starters items={examples.map(x => ({
          name: x.name, icon: x.icon, detail: `${when(x)} · ${x.personalValue} 🪙 · ${x.groupValue} 💎`,
          add: () => add(x)
        }))} />
      </div>
      {chores.map(c => {
        const task = movable.find(t => t.choreId === c.id)
        return (
          <article key={c.id} class="card" aria-label={c.name}>
            <div class="title-row">
              <span class="icon" aria-hidden="true">{c.icon}</span>
              <h3><bdi>{c.name}</bdi></h3>
            </div>
            <p class="quiet"><bdi>{c.category}</bdi> · {when(c)}{task && (task.status === 'open' ? ' · פנויה בלוח' : <> · אצל {who(task)}</>)}</p>
            <p class="values"><Coins amount={c.personalValue} /> <Gems amount={c.groupValue} /></p>
            <div class="actions compact">
              {task && giveAndTake(task)}
              <Button variant="plain" onClick={() => setEditing(c.id)}>עריכה</Button>
              <Button variant="plain" onClick={() => setArchiving(c.id)}>להסיר</Button>
            </div>
          </article>
        )
      })}
      {leftovers.map(t => (
        <article key={t.id} class="card" aria-label={t.name}>
          <div class="title-row">
            <span class="icon" aria-hidden="true">{t.icon}</span>
            <h3><bdi>{t.name}</bdi></h3>
          </div>
          <p class="quiet">הוסרה מהרשימה · אצל {who(t)}</p>
          <div class="actions compact">{giveAndTake(t)}</div>
        </article>
      ))}

      <Dialog open={(editing === 'new' || chore !== null) && !locked} title={editing === 'new' ? 'מטלה חדשה' : 'עריכת מטלה'}
        onClose={unlessLocked(() => setEditing(null))}>
        {editing !== null && (
          <ChoreForm key={editing} chore={chore} act={act} onDone={() => setEditing(null)}
            categories={[...new Set(chores.map(c => c.category))]} />
        )}
      </Dialog>

      <Dialog open={assign !== undefined && !locked} title="למי להקצות?" onClose={unlessLocked(() => setAssigning(null))}>
        {assign && <>
          <p><span aria-hidden="true">{assign.icon}</span> <bdi>{assign.name}</bdi></p>
          {assign.status === 'claimed' && <p>המטלה עכשיו אצל {who(assign)}, ותעבור למי שתבחרו.</p>}
          <div class="stack" role="group" aria-label="למי להקצות?">
            {others(assign).map(c => (
              <Button key={c.id} variant="plain" aria-pressed={chosen === c}
                onClick={() => setAssigning({ task: assign.id, to: c.id })}><bdi>{c.name}</bdi></Button>
            ))}
          </div>
          <div class="actions">
            <Button disabled={!chosen} onClick={() => {
              void act('assign_task', { p_task_id: assign.id, p_member_id: chosen!.id }).then(r => { if (r.ok) setAssigning(null) })
            }}>להקצות</Button>
            <Button variant="plain" onClick={() => setAssigning(null)}>חזרה</Button>
          </div>
        </>}
      </Dialog>

      <ConfirmDialog open={giveBack !== undefined && !locked} title="להחזיר ללוח?" confirm="להחזיר ללוח"
        onClose={unlessLocked(() => setReturning(null))} onConfirm={() => act('return_task', { p_task_id: giveBack!.id })}>
        {giveBack && (
          <p><bdi>{giveBack.name}</bdi> כבר לא תהיה אצל {who(giveBack)}{leftovers.includes(giveBack)
            ? '. המטלה הוסרה מהרשימה, ולכן היא תתבטל ולא תופיע שוב בלוח.'
            : ', ואפשר יהיה לקחת אותה מהלוח.'} המטבעות לא משתנים.</p>
        )}
      </ConfirmDialog>

      <ConfirmDialog open={archive !== undefined && !locked} title="להסיר את המטלה?" confirm="להסיר" variant="danger"
        onClose={unlessLocked(() => setArchiving(null))} onConfirm={() => act('archive_chore', { p_id: archive!.id })}>
        {archive && <p><bdi>{archive.name}</bdi> לא תופיע יותר בלוח. מטלה שכבר נלקחה אפשר עוד לסיים.</p>}
      </ConfirmDialog>
    </Section>
  )
}
