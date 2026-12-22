// The two places for notifications on the board: a card that offers them until it is put away,
// and a quiet permanent place to turn them on or off.
import { isIOS } from '../device'
import { usePush } from '../push'
import { Button, Card, Section } from '../ui'

type Push = ReturnType<typeof usePush>

/** Which card is up, if one is. While one is, the permanent place stays out of its way. */
export const pushCard = ({ status, justOn, dismissed }: Push) =>
  justOn && status === 'on' ? 'on' : !dismissed && (status === 'off' || status === 'blocked') ? status : null

const HowToAllow = () => (
  <>
    <p>{isIOS()
      ? 'כדי לאפשר: בהגדרות של הטלפון, נכנסים אל ״עדכונים״ (Notifications), בוחרים ״אלופי הבית״ ומאשרים התראות.'
      : 'כדי לאפשר: ב-Chrome, בתפריט ⋮ נכנסים אל הגדרות, הגדרות לאתרים, התראות, ומאשרים את האתר הזה. אפשר גם בהגדרות הטלפון, בהתראות של האפליקציה.'}</p>
    <p>אחר כך חוזרים לכאן. גם בלי התראות הכול ממשיך לעבוד.</p>
  </>
)

const Failed = () => <p class="error" role="alert">לא הצלחנו להפעיל. בדקו שיש אינטרנט ונסו שוב.</p>

export function PushCard({ push, vapidKey }: { push: Push; vapidKey: string | null }) {
  const which = pushCard(push)
  if (!which) return null
  return (
    <Section title="התראות בטלפון">
      <Card class="wide">
        {which === 'on' && <>
          <p role="status">ההתראות פועלות בטלפון הזה.</p>
          <Button variant="plain" onClick={push.dismiss}>סגירה</Button>
        </>}
        {which === 'off' && <>
          <p>הודעה קצרה כשיש מטלה, אישור או תואר חדש. אפשר לכבות בכל רגע.</p>
          {push.failed && <Failed />}
          <Button disabled={push.busy} onClick={() => push.enable(vapidKey!, true)}>הפעלת התראות</Button>
          <button type="button" class="link" onClick={push.dismiss}>לא עכשיו</button>
        </>}
        {which === 'blocked' && <>
          <p class="status">ההתראות חסומות בטלפון הזה.</p>
          <HowToAllow />
          <Button variant="plain" onClick={push.dismiss}>הבנתי</Button>
        </>}
      </Card>
    </Section>
  )
}

export function PushSetting({ push, vapidKey }: { push: Push; vapidKey: string | null }) {
  const { status } = push
  if (pushCard(push) || status === 'checking' || status === 'unavailable') return null
  return (
    <Section title="ההתראות בטלפון הזה">
      <Card class="wide">
        {status === 'on' && <>
          <p>ההתראות פועלות.</p>
          <Button variant="plain" onClick={push.disable}>לכבות</Button>
        </>}
        {status === 'off' && <>
          <p>ההתראות כבויות.</p>
          {push.failed && <Failed />}
          <Button variant="plain" disabled={push.busy} onClick={() => push.enable(vapidKey!)}>הפעלת התראות</Button>
        </>}
        {status === 'blocked' && <>
          <p class="status">ההתראות חסומות בטלפון הזה.</p>
          <HowToAllow />
        </>}
        {status === 'install' && (
          <p>באייפון מקבלים התראות רק מהאפליקציה שבמסך הבית: בדפדפן לוחצים על כפתור השיתוף, בוחרים ״הוספה למסך הבית״ ופותחים מהאייקון.</p>
        )}
        {status === 'unsupported' && <p>הדפדפן הזה לא תומך בהתראות. באייפון צריך iOS 16.4 ומעלה.</p>}
      </Card>
    </Section>
  )
}
