// Finishing a chore with a photo: the phone's camera, and then the photo, to look at before it goes.
import { useEffect, useRef, useState } from 'preact/hooks'
import { codeOf, messageFor } from '../errors'
import { shownAs, shrink } from '../photo'
import type { Act, Task } from '../types'
import { Button, Dialog } from '../ui'

/**
 * `open` must be called in the tap itself, with nothing to wait for before it: an iPhone opens the
 * camera only then. `input` goes where a list that moves cannot take it away, since the photo comes
 * back to it. While the camera is open it is marked, so that no new version is loaded over it
 * (src/update.ts).
 */
export function useCamera(onPhoto: (file: File) => void) {
  const ref = useRef<HTMLInputElement>(null)
  const closed = () => ref.current?.removeAttribute('data-open')
  return {
    open() {
      const input = ref.current!
      input.setAttribute('data-open', '')
      // Safari before 16.4 does not say that the camera was closed. A tap in the page does.
      for (const type of ['pointerdown', 'keydown']) addEventListener(type, closed, { once: true, capture: true })
      input.click()
    },
    input: <input ref={ref} type="file" accept="image/*" capture="environment" hidden onCancel={closed} onChange={e => {
      closed()
      const file = e.currentTarget.files?.[0]
      // The input lets go of it, and takes the same one again.
      e.currentTarget.value = ''
      if (file) onPhoto(file)
    }} />
  }
}

/** Open while there is a task: once that has moved on, the photo is gone with it. */
export function PhotoSubmit({ task, file, sending, act, onSent, onPhoto, onClose }: {
  task: Task | undefined; file: File | undefined; sending: boolean; act: Act
  onSent: (file: File, how: 'sending' | 'ok' | 'failed') => void
  /** Another one, in place of this. */
  onPhoto: (file: File) => void
  onClose: () => void
}) {
  /** Null while it is being made. */
  const [photo, setPhoto] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const camera = useCamera(onPhoto)
  useEffect(() => {
    let current = true
    setPhoto(null)
    setError(null)
    if (file) shrink(file).then(p => { if (current) setPhoto(p) }, e => { if (current) setError(codeOf(e)) })
    return () => { current = false }
  }, [file])
  // Whichever file is shown when the answer comes.
  const shown = useRef(file)
  shown.current = file

  const send = async () => {
    if (sending || !photo) return
    setError(null)
    onSent(file!, 'sending')
    // Said here, or by the board if the task has moved on.
    const r = await act('submit_with_photo', { p_task_id: task!.id, p_photo: photo }, { quiet: true })
    if (!r.ok && shown.current === file) setError(r.code)
    onSent(file!, r.ok ? 'ok' : 'failed')
  }
  const unreadable = error !== null && !photo

  return (
    <Dialog open={task !== undefined} title={unreadable ? 'לא הצלחנו לקרוא את התמונה' : 'לשלוח את התמונה?'} stay={sending} onClose={onClose}>
      {task && <>
        <p><bdi>{task.name}</bdi></p>
        {!unreadable && (photo
          ? <img class="photo photo-send" src={shownAs(photo)} alt="התמונה שצילמת" />
          : <p class="photo photo-send photo-wait" role="status">רק רגע...</p>)}
        {error && <p class="error" role="alert">{messageFor(error)}</p>}
        <p class="photo-about"><strong>רק ההורים רואים, והתמונה נמחקת אחרי האישור.</strong> כדאי לצלם את המטלה, לא אנשים.</p>
        <div class="actions">
          {!unreadable && <Button aria-disabled={sending || !photo} onClick={() => { void send() }}>{sending ? 'רק רגע...' : 'לשלוח'}</Button>}
          <Button variant={unreadable ? 'go' : 'plain'} aria-disabled={sending} onClick={() => { if (!sending) camera.open() }}>לצלם שוב</Button>
        </div>
        <button type="button" class="link photo-back" aria-disabled={sending} onClick={() => { if (!sending) onClose() }}>חזרה</button>
        {camera.input}
      </>}
    </Dialog>
  )
}
