// The home's name and reminder times, the PIN, and a backup to keep.
import { useState } from 'preact/hooks'
import { isInstalled, isIOS } from '../device'
import type { Act, ActiveState } from '../types'
import { Button, Field, PrivacyLink, Section } from '../ui'
import { Entry } from './Entry'

function HomeForm({ state: { household }, act }: { state: ActiveState; act: Act }) {
  // Only what was changed here; the rest keeps following the home.
  const [draft, setDraft] = useState<{ name?: string; open?: string; mine?: string }>({})
  const [saved, setSaved] = useState(false)
  const [errors, setErrors] = useState<typeof draft>({})
  const name = draft.name ?? household.name
  const open = draft.open ?? household.remindOpenAt
  const mine = draft.mine ?? household.remindMineAt
  const edit = (change: typeof draft) => { setDraft({ ...draft, ...change }); setSaved(false) }

  const save = async (e: Event) => {
    e.preventDefault()
    const length = [...name.trim()].length
    const wrong: typeof draft = {}
    if (!length) wrong.name = 'איך נקרא לבית?'
    else if (length > 30) wrong.name = 'שם הבית יכול להיות עד 30 תווים.'
    if (!open) wrong.open = 'צריך לבחור שעה.'
    if (!mine) wrong.mine = 'צריך לבחור שעה.'
    setErrors(wrong)
    setSaved(false)
    if (Object.keys(wrong).length) return
    const r = await act('update_settings', { p_name: name, p_remind_open_at: open, p_remind_mine_at: mine })
    if (r.ok) { setDraft({}); setSaved(true) }
  }

  return (
    <form noValidate onSubmit={save}>
      <Field label="שם הבית" value={name} maxLength={30} autocomplete="off" error={errors.name} onInput={e => edit({ name: e.currentTarget.value })} />
      <Field label="תזכורת על מטלות פנויות" type="time" value={open} error={errors.open} onInput={e => edit({ open: e.currentTarget.value })} />
      <Field label="תזכורת על מטלה שלא הסתיימה" type="time" value={mine} error={errors.mine} onInput={e => edit({ mine: e.currentTarget.value })} />
      <Button type="submit">לשמור</Button>
      <p role="status">{saved && 'נשמר.'}</p>
    </form>
  )
}

function PinChange({ act }: { act: Act }) {
  const [pin, setPin] = useState('')
  const [again, setAgain] = useState('')
  const [errors, setErrors] = useState<{ pin?: string; again?: string }>({})
  const [saved, setSaved] = useState(false)

  const save = async (e: Event) => {
    e.preventDefault()
    setSaved(false)
    const wrong = !/^\d{4,6}$/.test(pin) ? { pin: 'הקוד הסודי הוא 4 עד 6 ספרות.' }
      : pin !== again ? { again: 'שני הקודים לא זהים.' } : {}
    setErrors(wrong)
    if (Object.keys(wrong).length) return
    if ((await act('change_pin', { p_new_pin: pin })).ok) { setPin(''); setAgain(''); setSaved(true) }
  }
  const numeric = { type: 'password', inputMode: 'numeric', autocomplete: 'off', maxLength: 6, dir: 'ltr' } as const

  return (
    <form noValidate onSubmit={save}>
      <Field {...numeric} label="קוד סודי חדש" hint="4 עד 6 ספרות" value={pin} error={errors.pin}
        onInput={e => setPin(e.currentTarget.value)} />
      <Field {...numeric} label="שוב את הקוד החדש" value={again} error={errors.again}
        onInput={e => setAgain(e.currentTarget.value)} />
      <Button type="submit">להחליף קוד סודי</Button>
      <p role="status">{saved && 'הקוד הוחלף.'}</p>
    </form>
  )
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date())

function download(file: File) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(file)
  link.download = file.name
  document.body.append(link)
  link.click()
  link.remove()
  // Some browsers read the file only after the click has returned.
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
}

function Backup({ act }: { act: Act }) {
  /** A file that is ready, but that the phone would share only on another tap. */
  const [ready, setReady] = useState<File | null>(null)

  // Downloads are unreliable in an app installed on an iPhone, so there the file is shared.
  async function save(file: File) {
    setReady(null)
    if (!(isIOS() && isInstalled() && navigator.canShare?.({ files: [file] }))) return download(file)
    try {
      await navigator.share({ files: [file] })
    } catch (e) {
      // Closing the share sheet is not a failure.
      if ((e as Error).name !== 'AbortError') setReady(file)
    }
  }

  const backup = async () => {
    const r = await act('export_household')
    if (r.ok) await save(new File([JSON.stringify(r.value, null, 2)], `champions-backup-${today()}.json`, { type: 'application/json' }))
  }

  return (
    <div>
      <p>קובץ עם המטלות, הפרסים וכל ההיסטוריה. כדאי לשמור מדי פעם.</p>
      <Button variant="plain" onClick={() => { void backup() }}>להוריד גיבוי</Button>
      {ready && <p><Button onClick={() => { void save(ready) }}>לשמור את הקובץ</Button></p>}
    </div>
  )
}

export function Settings({ state, act }: { state: ActiveState; act: Act }) {
  const { name, remindOpenAt, remindMineAt } = state.household
  return (
    <Section title="הגדרות">
      <div class="entries">
        <Entry label="פרטים ותזכורות" icon="🏠" about={<><span><bdi>{name}</bdi></span> <span>תזכורות: <bdi>{remindOpenAt}</bdi>, <bdi>{remindMineAt}</bdi></span></>}>
          <HomeForm state={state} act={act} />
        </Entry>
        <Entry label="הקוד הסודי" icon="🔑" about={<span>להחליף את הקוד של האזור הזה</span>}><PinChange act={act} /></Entry>
        <Entry label="גיבוי" icon="💾" about={<span>לשמור עותק של הנתונים</span>}><Backup act={act} /></Entry>
      </div>
      <PrivacyLink />
    </Section>
  )
}
