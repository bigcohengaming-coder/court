// The photo of a finished chore, large, with the answer under it.
import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { messageFor } from '../errors'
import { useListGuard } from '../guard'
import { shownAs } from '../photo'
import type { Act, Task } from '../types'
import { Button, Dialog } from '../ui'

type Props = { act: Act; who: ComponentChildren; onApprove: () => void; onReject: () => void; onClose: () => void }

function Photo({ task, who, act, onApprove, onReject, onClose }: Props & { task: Task }) {
  /** Null while it is on its way. */
  const [photo, setPhoto] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** It has been drawn, or never will be. */
  const [settled, setSettled] = useState(false)
  const [tries, setTries] = useState(0)
  // The buttons come with the photo, and the second tap of a double tap must not land on one.
  const guard = useListGuard(String(settled), act, { replaces: true })

  useEffect(() => {
    let current = true
    setError(null)
    void (async () => {
      for (;;) {
        const r = await act('get_photo', { p_task_id: task.id }, { quiet: code => code !== 'PARENT_LOCKED' })
        if (!current) return
        if (r.ok && r.value) return setPhoto(r.value as string)
        // The same was asked for a moment ago, before this was closed and opened again.
        if (r.ok || r.code !== 'BUSY') return setError(messageFor(r.ok ? 'BAD_STATE' : r.code))
        await new Promise(resolve => setTimeout(resolve, 200))
      }
    })()
    return () => { current = false }
  }, [tries])

  return (
    <>
      <p class="photo-of"><bdi>{task.name}</bdi> · {who}</p>
      {photo ? <img class="photo" src={shownAs(photo)} alt="התמונה של המטלה" onLoad={() => setSettled(true)}
        onError={() => { setSettled(true); setError('אי אפשר להציג את התמונה הזאת.') }} />
        : !error && <p class="photo photo-wait" role="status">רק רגע...</p>}
      {error && <p class="error" role="alert">{error}</p>}
      <div {...guard.props}>
        {settled
          ? <div class="actions">
            <Button onClick={onApprove}>לאשר</Button>
            <Button variant="plain" onClick={onReject}>לדחות</Button>
          </div>
          : error && <div class="actions"><Button onClick={() => setTries(tries + 1)}>לנסות שוב</Button></div>}
      </div>
      <button type="button" class="link photo-back" onClick={onClose}>חזרה</button>
    </>
  )
}

/**
 * Open while there is a task: once it is answered, here or elsewhere, the photo is gone. One that was
 * finished again since then has another photo, which is loaded in its place.
 */
export function PhotoView({ task, ...rest }: Props & { task: Task | undefined }) {
  return (
    <Dialog open={task !== undefined} title="התמונה" onClose={rest.onClose}>
      {task && <Photo key={`${task.id} ${task.submittedAt}`} task={task} {...rest} />}
    </Dialog>
  )
}
