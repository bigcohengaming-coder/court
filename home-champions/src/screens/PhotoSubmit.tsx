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
  const closed = () => ref.current!.removeAttribute('data-open')
  return {
    open() {
      const input = ref.current!
      input.setAttribute('data-open', '')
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

function Photo({ task, file, act, onPhoto, onClose }: { task: Task; file: File; act: Act; onPhoto: (file: File) => void; onClose: () => void }) {
  /** Null while it is being made. */
  const [photo, setPhoto] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const camera = useCamera(onPhoto)
  useEffect(() => {
    let current = true
    setPhoto(null)
    setError(null)
    shrink(file).then(p => { if (current) setPhoto(p) }, e => { if (current) setError(codeOf(e)) })
    return () => { current = false }
  }, [file])

  const send = async () => {
    if (busy || !photo) return
    setBusy(true)
    setError(null)
    // That the task has moved on is said by a toast, which outlives this.
    const movedOn = (code: string) => code === 'BAD_STATE' || code === 'NOT_ALLOWED'
    const r = await act('submit_with_photo', { p_task_id: task.id, p_photo: photo }, { quiet: code => !movedOn(code) })
    setBusy(false)
    if (r.ok) onClose()
    else if (!movedOn(r.code)) setError(r.code)
  }
  const unreadable = error !== null && !photo

  return (
    <>
      <p><bdi>{task.name}</bdi></p>
      {!unreadable && (photo
        ? <img class="photo photo-send" src={shownAs(photo)} alt="התמונה שצילמת" />
        : <p class="photo photo-send photo-wait" role="status">רק רגע...</p>)}
      {error && <p class="error" role="alert">{messageFor(error)}</p>}
      <p class="photo-about"><strong>רק ההורים רואים, והתמונה נמחקת אחרי האישור.</strong> כדאי לצלם את המטלה, לא אנשים.</p>
      <div class="actions">
        {!unreadable && <Button aria-disabled={busy || !photo} onClick={() => { void send() }}>{busy ? 'רק רגע...' : 'לשלוח'}</Button>}
        <Button variant={unreadable ? 'go' : 'plain'} aria-disabled={busy} onClick={() => { if (!busy) camera.open() }}>לצלם שוב</Button>
      </div>
      <button type="button" class="link photo-back" onClick={onClose}>חזרה</button>
      {camera.input}
    </>
  )
}

/** Open while there is a task: once that has moved on, the photo is gone with it. */
export function PhotoSubmit({ task, file, ...rest }: {
  task: Task | undefined; file: File | undefined; act: Act
  /** Another one, in place of this. */
  onPhoto: (file: File) => void
  onClose: () => void
}) {
  return (
    <Dialog open={task !== undefined} title="לשלוח את התמונה?" onClose={rest.onClose}>
      {task && file && <Photo task={task} file={file} {...rest} />}
    </Dialog>
  )
}
