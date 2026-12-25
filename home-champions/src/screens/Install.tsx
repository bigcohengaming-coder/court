// Putting the app on the home screen, which an iPhone needs before anything else.
import { useEffect, useState } from 'preact/hooks'
import { isInstalled, isIOS } from '../device'
import { cleanLink, insideApp, intentTo, linkCode } from '../inapp'
import { Button, Card, copy, JoinCode, Section } from '../ui'

/** An iPhone or iPad in the browser. The installed app does not share the browser's sign-in,
 * so whoever joins here would have to join again there. Inside another app it cannot be installed,
 * and OpenOutside shows the way out instead. */
export const mustInstallFirst = () => isIOS() && !isInstalled() && !insideApp()

type InstallPrompt = Event & { prompt(): Promise<unknown> }

// Android offers this once, maybe before any screen is up, so it is caught here and kept.
let installPrompt: InstallPrompt | null = null
const installListeners = new Set<() => void>()
const setInstallPrompt = (e: InstallPrompt | null) => {
  installPrompt = e
  installListeners.forEach(f => f())
}
addEventListener('beforeinstallprompt', e => {
  e.preventDefault()
  setInstallPrompt(e as InstallPrompt)
})
addEventListener('appinstalled', () => setInstallPrompt(null))

/** Only where the browser can install; nothing waits for it. */
export function InstallButton() {
  const [, setSeen] = useState(installPrompt)
  useEffect(() => {
    const read = () => setSeen(installPrompt)
    installListeners.add(read)
    read()
    return () => { installListeners.delete(read) }
  }, [])
  if (!installPrompt) return null
  const install = () => {
    const prompt = installPrompt!
    setInstallPrompt(null)
    void prompt.prompt()
  }
  return <Button variant="plain" onClick={install}>להתקין את האפליקציה</Button>
}

/** Inside Instagram and the like: how to go on in the phone's own browser. Nothing waits for it. */
export function OpenOutside() {
  const [copied, setCopied] = useState<boolean | null>(null)
  const phone = insideApp()
  if (!phone) return null
  const address = cleanLink()
  return (
    <Section title="כדאי לפתוח בדפדפן הרגיל" class="card outside">
      <p>התקנה בטלפון, התראות וכניסה עם Google לא עובדות כאן.</p>
      {phone === 'iphone'
        ? <p>לוחצים על <bdi>•••</bdi> בפינת המסך, ואז על ״פתיחה בדפדפן חיצוני״.</p>
        : <>
            <p><a class="button button-go" href={intentTo(address)}>לפתוח ב-Chrome</a></p>
            <p>לא נפתח? לוחצים על <bdi>•••</bdi> בפינת המסך, ובוחרים לפתוח בדפדפן.</p>
          </>}
      <Button variant="plain" onClick={() => { void copy(address).then(setCopied) }}>להעתיק את הקישור</Button>
      <p role="status">{copied === true ? 'הקישור הועתק. מדביקים אותו בדפדפן.'
        : copied === false ? 'לא הצלחנו להעתיק. אפשר לסמן ולהעתיק מכאן:' : ''}</p>
      {copied === false && <p class="address-text" dir="ltr">{address}</p>}
    </Section>
  )
}

const ShareIcon = () => (
  <svg class="share-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 15V3M8 7l4-4 4 4M7 11H5v10h14V11h-2" />
  </svg>
)

export function InstallSteps() {
  const code = linkCode()
  const [copied, setCopied] = useState<boolean | null>(null)
  return (
    <>
      <h2>קודם מוסיפים למסך הבית</h2>
      <p>באייפון ובאייפד משתמשים באפליקציה מהאייקון שלה במסך הבית.</p>
      <Card>
        <ol class="steps">
          <li>לוחצים על כפתור השיתוף <ShareIcon /> של הדפדפן.</li>
          <li>בוחרים ״הוספה למסך הבית״.</li>
          <li>פותחים את האייקון החדש ״אלופי הבית״ וממשיכים שם.</li>
        </ol>
        <p class="hint">אין אפשרות כזאת? פותחים את הקישור ב-<bdi dir="ltr">Safari</bdi>.</p>
      </Card>
      {code && (
        <Card class="wide">
          <p>כדאי להעתיק את קוד ההצטרפות. אחרי שפותחים מהאייקון ויוצרים משתמש, מדביקים אותו שם.</p>
          <JoinCode code={code} />
          <Button onClick={() => { void copy(code).then(setCopied) }}>להעתיק את הקוד</Button>
          <p role="status">{copied === true ? 'הקוד הועתק' : copied === false ? 'לא הצלחנו להעתיק. רשמו את הקוד.' : ''}</p>
        </Card>
      )}
    </>
  )
}
