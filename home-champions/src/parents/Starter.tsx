// Setting a home up without typing: ready-made lists to tick, and the first steps that lead to them.
import { useEffect, useRef, useState } from 'preact/hooks'
import { messageFor } from '../errors'
import { SETTLE } from '../guard'
import { KINDS, READY_CHORES, READY_PRIZES, whenOf, type ReadyChore, type ReadyPrize } from '../ready-made'
import type { Act, ActiveState } from '../types'
import { Button, Coins, Dialog, Gems, Section } from '../ui'
import { prizesOf, tasksOf } from './Entry'

export type ListOf = 'chores' | 'prizes'

const LISTS = {
  chores: { title: 'מטלות מרשימה מוכנה', act: 'add_chores', arg: 'p_chores', count: tasksOf, one: 'נוספה', none: 'לא סימנתם מטלות' },
  prizes: { title: 'פרסים מרשימה מוכנה', act: 'add_prizes', arg: 'p_prizes', count: prizesOf, one: 'נוסף', none: 'לא סימנתם פרסים' }
}

type Item = ReadyChore | ReadyPrize
const isChore = (x: Item): x is ReadyChore => 'category' in x

const groupsOf = (what: ListOf): [string, Item[]][] => what === 'chores'
  ? KINDS.map(k => [k, READY_CHORES.filter(c => c.category === k)])
  : [['פרסים אישיים, מהארנק של כל ילד', READY_PRIZES.filter(p => p.kind === 'personal')],
    ['פרסים משפחתיים, מהקופה המשותפת', READY_PRIZES.filter(p => p.kind === 'family')]]

/** `onDone` is called once they are in, with what to say. */
export function Starter({ what, state, act, locked, onDone, onClose }: {
  what: ListOf; state: ActiveState; act: Act; locked: boolean; onDone: (said: string) => void; onClose: () => void
}) {
  const { title, act: name, arg, count, one, none } = LISTS[what]
  const items: Item[] = what === 'chores' ? READY_CHORES : READY_PRIZES
  const there = new Set((state[what] ?? []).map(x => x.name))
  // Something to start from for a home that has none, and nothing by itself for any other.
  const [suggested] = useState(!there.size)
  const [ticked, setTicked] = useState(() => new Set(suggested ? items.filter(x => x.start).map(x => x.name) : []))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const picked = items.filter(x => ticked.has(x.name) && !there.has(x.name))

  // The answer was lost, and the state that came after it says that they are in.
  useEffect(() => { if (error && !picked.length) onDone('כל מה שסימנתם כבר ברשימה.') }, [error, picked.length])

  // The second tap of a double tap on what opened it lands here. A click from the keyboard has no detail.
  const opened = useRef(performance.now())
  useEffect(() => { if (!locked) opened.current = performance.now() }, [locked])
  const tooSoon = (e: MouseEvent) => {
    if (!e.detail || performance.now() - opened.current > SETTLE) return
    e.preventDefault()
    e.stopPropagation()
  }

  const tick = (x: Item) => {
    const next = new Set(ticked)
    if (!next.delete(x.name)) next.add(x.name)
    setTicked(next)
    setError(null)
  }
  const add = async (e: Event) => {
    e.preventDefault()
    if (busy || !picked.length) return
    setBusy(true)
    setError(null)
    // The names that are there already are passed over, so sending it again does no harm.
    const r = await act(name, { [arg]: picked }, { quiet: code => code !== 'PARENT_LOCKED' })
    setBusy(false)
    if (!r.ok) return setError(r.code === 'PARENT_LOCKED' ? null : messageFor(r.code))
    const { added } = r.value as { added: number }
    onDone(added === 0 ? 'הם כבר היו ברשימה, ולא נוספו שוב.'
      : `${added === 1 ? one : 'נוספו'} ${count(added)}.${added < picked.length ? ' השאר כבר היו ברשימה.' : ''}`)
  }

  return (
    <Dialog open={!locked} title={title} onClose={() => { if (!locked) onClose() }}>
      <form onSubmit={add} onClickCapture={tooSoon}>
        <p>{suggested ? 'סימנו כמה להתחלה. ' : ''}מסמנים מה מתאים לבית שלכם. אחר כך אפשר לשנות כל דבר.</p>
        {groupsOf(what).map(([group, list]) => (
          <fieldset key={group} class="ticks">
            <legend>{group}</legend>
            {list.map(x => {
              const has = there.has(x.name)
              return (
                <label key={x.name} class="tick">
                  <input type="checkbox" checked={!has && ticked.has(x.name)} disabled={has} onChange={() => tick(x)} />
                  <span class="icon" aria-hidden="true">{x.icon}</span>
                  <span class="tick-text">
                    <strong>{x.name}</strong>
                    {isChore(x) && <small>{whenOf(x)}</small>}
                    {has && <small class="has">✓ כבר יש אצלכם</small>}
                  </span>
                  <span class="values">
                    {isChore(x) ? <><Coins amount={x.personalValue} /> <Gems amount={x.groupValue} /></>
                      : x.kind === 'family' ? <Gems amount={x.price} /> : <Coins amount={x.price} />}
                  </span>
                </label>
              )
            })}
          </fieldset>
        ))}
        <div class="dialog-foot">
          {error && <p class="error" role="alert">{error}</p>}
          <div class="actions">
            <Button type="submit" aria-disabled={busy || !picked.length}>
              {busy ? 'רק רגע...' : picked.length ? `להוסיף ${count(picked.length)}` : none}
            </Button>
            <Button variant="plain" onClick={onClose}>חזרה</Button>
          </div>
        </div>
      </form>
    </Dialog>
  )
}

/** What the home still lacks to be one that works, or null. Changes when the card below moves. */
export function lacks({ chores = [], prizes, members }: ActiveState) {
  const has = { chores: chores.length, prizes: prizes.length, children: members.filter(m => m.role === 'child' && m.status === 'active').length }
  return has.chores && has.prizes && has.children ? null : has
}

export function FirstSteps({ state, onList, onInvite }: { state: ActiveState; onList: (what: ListOf) => void; onInvite: () => void }) {
  const has = lacks(state)
  if (!has) return null
  // The loud button is the first one that is left.
  const steps = [
    { done: has.chores > 0 && tasksOf(has.chores), button: 'לבחור מטלות', go: () => onList('chores') },
    { done: has.prizes > 0 && prizesOf(has.prizes), button: 'לבחור פרסים', go: () => onList('prizes') },
    { done: has.children > 0 && (has.children > 1 ? `${has.children} ילדים בבית` : 'מישהו כבר הצטרף'),
      button: state.me.isOwner ? 'להזמין את הילדים' : null, go: onInvite }
  ]
  const next = steps.find(s => !s.done)
  return (
    <Section title="מתחילים כאן">
      <p class="quiet">שלושה צעדים, בלי להקליד כלום.</p>
      <ol class="rows first-steps">
        {steps.map((s, i) => (
          <li key={i}>
            <span class={s.done ? 'place step-done' : 'place'} aria-hidden="true">{s.done ? '✓' : i + 1}</span>
            {s.done ? <span class="grow">{s.done}</span>
              : s.button ? <Button variant={s === next ? 'go' : 'plain'} onClick={s.go}>{s.button}</Button>
                : <span class="grow">ההורה שפתח את הבית מזמין את הילדים.</span>}
          </li>
        ))}
      </ol>
    </Section>
  )
}
