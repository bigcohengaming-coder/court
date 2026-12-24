// The parents' area: locked behind the PIN, and then everything a parent manages,
// in four parts.
import { useEffect, useState } from 'preact/hooks'
import { messageFor } from '../errors'
import { Approvals, waitingCount } from '../parents/Approvals'
import { Chores } from '../parents/Chores'
import { Said } from '../parents/Entry'
import { Members } from '../parents/Members'
import { PrizeAdmin } from '../parents/PrizeAdmin'
import { Settings } from '../parents/Settings'
import { FirstSteps, Starter, type ListOf } from '../parents/Starter'
import { Week } from '../parents/Week'
import type { Act, ActiveState, Me } from '../types'
import { bring, Button, Card, Field } from '../ui'

/**
 * True once the unlocking has run out, and renders again at that moment. The server says how long
 * is left, and only the time that has passed since is counted, so a wrong clock does no harm.
 */
function useLocked({ parentSecondsLeft, receivedAt }: Me) {
  const passed = Date.now() - (receivedAt ?? 0)
  // A clock that was set back would make time run backwards: then ask for the PIN.
  const left = parentSecondsLeft && passed > -60_000 ? parentSecondsLeft * 1000 - Math.max(0, passed) : 0
  const [, tick] = useState(0)
  useEffect(() => {
    if (left <= 0) return
    const timer = setTimeout(() => tick(n => n + 1), left + 100)
    return () => clearTimeout(timer)
  }, [receivedAt, parentSecondsLeft])
  return left <= 0
}

function PinForm({ act }: { act: Act }) {
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const unlock = async (e: Event) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    const r = await act('parent_unlock', { p_pin: pin }, { quiet: true })
    setBusy(false)
    setError(r.ok ? undefined : messageFor(r.code))
    setPin('')
  }
  return (
    <Card class="wide">
      <h2>אזור ההורים</h2>
      <form noValidate onSubmit={unlock}>
        <Field label="קוד סודי להורים" type="password" inputMode="numeric" autocomplete="off" maxLength={6} dir="ltr"
          value={pin} onInput={e => setPin(e.currentTarget.value)} />
        {error && <p class="error" role="alert">{error}</p>}
        <Button type="submit" disabled={busy || !pin}>לפתוח</Button>
      </form>
    </Card>
  )
}

const PARTS = [
  { id: 'approvals', label: 'אישורים' }, { id: 'chores', label: 'מטלות' },
  { id: 'prizes', label: 'פרסים' }, { id: 'home', label: 'בית' }
] as const
type Part = (typeof PARTS)[number]['id']

/** All four parts stay in the page, and one shows, so that what was typed in one is still there. */
function Area({ state, act, locked, onLock }: { state: ActiveState; act: Act; locked: boolean; onLock: () => void }) {
  const [part, setPart] = useState<Part>('approvals')
  /** The ready-made list that is open. */
  const [list, setList] = useState<ListOf | null>(null)
  const [said, setSaid] = useState<{ text: string } | null>(null)
  const waiting = waitingCount(state)
  const props = { state, act, locked }
  const invite = () => {
    setPart('home')
    requestAnimationFrame(() => bring('join-code'))
  }
  return (
    <>
      <div class="area-top">
        <h2>אזור ההורים</h2>
        <Button variant="plain" onClick={onLock}><span aria-hidden="true">🔒</span> לנעול</Button>
      </div>
      <div class="parts" role="group" aria-label="חלקי האזור">
        {PARTS.map(p => (
          <button key={p.id} type="button" aria-pressed={p.id === part} onClick={() => setPart(p.id)}>
            {p.label}
            {p.id === 'approvals' && waiting > 0 && (
              <span class="count"> <bdi>{waiting}</bdi><span class="sr-only"> מחכים לכם</span></span>
            )}
          </button>
        ))}
      </div>
      <div hidden={part !== 'approvals'}>
        <Approvals {...props} shown={part === 'approvals'}
          steps={<FirstSteps state={state} onList={setList} onInvite={invite} />} />
        <Week state={state} />
      </div>
      <div hidden={part !== 'chores'}><Chores {...props} onList={() => setList('chores')} /></div>
      <div hidden={part !== 'prizes'}><PrizeAdmin {...props} onList={() => setList('prizes')} /></div>
      <div hidden={part !== 'home'}>
        <Members {...props} shown={part === 'home'} />
        <Settings {...props} />
      </div>
      {list && <Starter key={list} {...props} what={list} onClose={() => setList(null)}
        onDone={text => { setList(null); setSaid({ text }) }} />}
      <Said about={said} onDone={() => setSaid(null)}>{said?.text}</Said>
    </>
  )
}

export function Parents({ state, act }: { state: ActiveState; act: Act }) {
  const locked = useLocked(state.me)
  // Once open, the area stays in the page while locked, only hidden, so that what was typed
  // in a form is still there after the PIN. Locking by hand puts it all away.
  const [opened, setOpened] = useState(!locked)
  if (!locked && !opened) setOpened(true)

  const lock = async () => {
    if ((await act('parent_lock')).ok) setOpened(false)
  }
  return (
    <>
      {locked && <PinForm act={act} />}
      {opened && <div hidden={locked}><Area state={state} act={act} locked={locked} onLock={() => { void lock() }} /></div>}
    </>
  )
}
