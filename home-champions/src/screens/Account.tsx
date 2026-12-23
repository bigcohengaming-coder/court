// Who is signed in on this phone, and the way out. On the board, which every member has.
import { useState } from 'preact/hooks'
import { signOut } from '../push'
import type { ActiveState } from '../types'
import { Button, Card, ConfirmDialog, Section } from '../ui'

export function Account({ username, me }: Pick<ActiveState, 'username' | 'me'>) {
  const [asking, setAsking] = useState(false)
  return (
    <Section title="המשתמש שלי">
      <Card class="wide">
        <p>שם המשתמש: <strong class="username"><bdi>{username}</bdi></strong></p>
        <Button variant="plain" onClick={() => setAsking(true)}>התנתקות</Button>
      </Card>
      <ConfirmDialog open={asking} title="להתנתק בטלפון הזה?" confirm="להתנתק" onClose={() => setAsking(false)}
        onConfirm={async () => {
          await signOut()
          return { ok: true, value: null }
        }}>
        <p>כדי לחזור צריך את שם המשתמש, <strong class="username"><bdi>{username}</bdi></strong>, ואת הסיסמה, או את חשבון Google שאיתו נוצר המשתמש.</p>
        <p>לא זוכרים את הסיסמה, ואין גישה לחשבון Google? לפני שמתנתקים, {me.role === 'parent'
          ? 'קובעים חדשה בלשונית ״הורים״, בחלק ״בני הבית״.'
          : 'מבקשים מאחד ההורים לקבוע חדשה.'}</p>
        <p>ההתראות בטלפון הזה ייפסקו.</p>
      </ConfirmDialog>
    </Section>
  )
}
