// The parents' area: locked behind the PIN, and then everything a parent manages.
import { useEffect, useState } from 'preact/hooks'
import { messageFor } from '../errors'
import { Approvals, waitingFor } from '../parents/Approvals'
import { Chores } from '../parents/Chores'
import { Members } from '../parents/Members'
import { PrizeAdmin } from '../parents/PrizeAdmin'
import { Settings } from '../parents/Settings'
import type { Act, ActiveState, Me } from '../types'
import { Button, Card, Field } from '../ui'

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

export function Parents({ state, act }: { state: ActiveState; act: Act }) {
  const locked = useLocked(state.me)
  // Once open, the area stays in the page while locked, only hidden, so that what was typed
  // in a form is still there after the PIN. Locking by hand puts it all away.
  const [opened, setOpened] = useState(!locked)
  if (!locked && !opened) setOpened(true)

  const lock = async () => {
    if ((await act('parent_lock')).ok) setOpened(false)
  }
  const props = { state, act, locked }
  // For the examples, which sit below lists that grow and shrink.
  const shape = JSON.stringify([
    Object.values(waitingFor(state)).map(list => list.map(x => x.id)),
    state.chores?.map(c => [c.id, state.tasks.some(t => t.choreId === c.id && t.status === 'open')]),
    state.prizes.map(p => p.id)
  ])

  return (
    <>
      {locked && <PinForm act={act} />}
      {opened && (
        <div hidden={locked}>
          <div class="lock"><Button variant="plain" onClick={() => { void lock() }}>🔒 לנעול</Button></div>
          <Approvals {...props} />
          <Chores {...props} shape={shape} />
          <PrizeAdmin {...props} shape={shape} />
          {state.me.isOwner && <Members {...props} />}
          <Settings {...props} />
        </div>
      )}
    </>
  )
}
