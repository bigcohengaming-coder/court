// A page for toast.spec.ts, served by the dev server only: a dialog whose button raises a toast.
import '../../../src/styles.css'
import { render } from 'preact'
import { useState } from 'preact/hooks'
import { Button, CurrentToast, Dialog, Toast } from '../../../src/ui'

function Harness() {
  const [open, setOpen] = useState(false)
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null)
  return (
    <CurrentToast.Provider value={toast}>
      <Button onClick={() => setOpen(true)}>פתיחה</Button>
      <Dialog open={open} title="חלון" onClose={() => setOpen(false)}>
        <Button onClick={() => setToast({ id: 1, text: 'משהו השתבש' })}>שגיאה</Button>
        <Button onClick={() => setOpen(false)}>סגירה</Button>
      </Dialog>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </CurrentToast.Provider>
  )
}

render(<Harness />, document.getElementById('app')!)
