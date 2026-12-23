// The page that the link in a confirmation email opens. Nobody is sent one any more.
// TODO(google): delete this, src/email-link.ts and what is left of test/e2e/confirm.spec.ts.
import type { EmailLink } from '../email-link'
import { Button, EmptyState } from '../ui'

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
