// The two screens of email confirmation: waiting for the parent to click the link, and the
// page that the link opens.
import { useEffect, useRef, useState } from 'preact/hooks'
import { api } from '../api'
import type { EmailLink } from '../email-link'
import { codeOf, messageFor } from '../errors'
import { Button, Card, EmptyState } from '../ui'

/** Seconds between sendings. Supabase refuses sooner ones. */
const WAIT = 60

type Props = {
  email: string
  /** A mail has just been sent, so the next one waits. If not, nothing here says that one was. */
  justSent: boolean
  /** Signs in and goes on. Throws an AppError, email_not_confirmed before the link is clicked. */
  onContinue: () => Promise<void>
  onBack: () => void
}

export function CheckEmail({ email, justSent, onContinue, onBack }: Props) {
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  // By the clock, not by counting: a phone stops timers while the parent is in the mail app.
  const [until, setUntil] = useState(() => (justSent ? Date.now() + WAIT * 1000 : 0))
  const [now, setNow] = useState(Date.now)
  const left = Math.max(0, Math.ceil((until - now) / 1000))
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => { heading.current!.focus() }, [])
  useEffect(() => {
    if (!left) return
    const timer = setTimeout(() => setNow(Date.now()), 1000)
    return () => clearTimeout(timer)
  }, [now, until])

  async function run(task: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError(undefined)
    setSent(false)
    try {
      await task()
    } catch (e) {
      const code = codeOf(e)
      // A second try under the same address keeps the first password.
      setError(code === 'invalid_credentials'
        ? 'לאימייל הזה כבר נבחרה סיסמה אחרת. חוזרים למסך הראשון, בוחרים ״כבר יש לי משתמש״ ונכנסים עם האימייל והסיסמה שהוקלדה בפעם הראשונה.'
        : messageFor(code))
    }
    setBusy(false)
  }

  const again = () => run(async () => {
    await api.resend(email)
    setSent(true)
    setNow(Date.now())
    setUntil(Date.now() + WAIT * 1000)
  })

  return (
    <>
      <h2 ref={heading} tabIndex={-1}>בדקו את המייל</h2>
      <Card class="wide">
        {justSent
          ? <p>שלחנו קישור אל <strong><bdi dir="ltr">{email}</bdi></strong></p>
          : <p>הכתובת <strong><bdi dir="ltr">{email}</bdi></strong> עוד לא אושרה.</p>}
        <p>{justSent ? 'לוחצים על הקישור במייל וחוזרים לכאן.' : 'לוחצים על הקישור במייל שקיבלתם מאיתנו וחוזרים לכאן. אם אין מייל כזה, אפשר לשלוח חדש.'}</p>
        {error && <p class="error" role="alert">{error}</p>}
        <Button disabled={busy} onClick={() => { void run(onContinue) }}>אישרתי, להמשיך</Button>
      </Card>
      <p class="hint">לא הגיע? כדאי לבדוק גם בתיקיית הספאם.</p>
      <div class="stack">
        <Button variant="plain" disabled={busy || left > 0} onClick={() => { void again() }}>
          {left ? <>לשלוח שוב בעוד <bdi>{left}</bdi> שניות</> : 'לשלוח שוב את המייל'}
        </Button>
        <Button variant="plain" onClick={onBack}>{justSent ? 'לתקן את הכתובת' : 'חזרה'}</Button>
      </div>
      <p role="status">{sent && 'נשלח שוב.'}</p>
    </>
  )
}

const RESULT = {
  confirmed: {
    icon: '✅', title: 'האימייל אושר, אפשר לחזור לאפליקציה',
    text: 'שם לוחצים על ״אישרתי, להמשיך״, או נכנסים עם האימייל והסיסמה דרך ״כבר יש לי משתמש״.'
  },
  expired: {
    icon: '⌛', title: 'הקישור כבר לא בתוקף',
    text: 'אולי כבר לחצו עליו, ואז האימייל כבר מאושר: חוזרים לאפליקציה וממשיכים. אם לא, שולחים משם מייל חדש.'
  },
  failed: {
    icon: '⚠️', title: 'לא הצלחנו לאשר את האימייל',
    text: 'חוזרים לאפליקציה ושולחים משם מייל חדש.'
  }
}

/** `onHere` is offered only where the app can be used in this browser too. */
export function EmailLanding({ link, onHere }: { link: EmailLink; onHere?: () => void }) {
  const { icon, title, text } = RESULT[link]
  return (
    <EmptyState icon={icon} title={title}>
      <p>{text}</p>
      {onHere && <Button variant="plain" onClick={onHere}>להמשיך כאן</Button>}
    </EmptyState>
  )
}
