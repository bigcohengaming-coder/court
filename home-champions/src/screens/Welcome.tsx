// Everything before a home: installing, opening one, joining one, and getting back in.
import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { api } from '../api'
import { codeOf, messageFor } from '../errors'
import type { OutsideState, State } from '../types'
import { isInstalled, isIOS } from '../device'
import { CheckEmail } from './Email'
import { Button, Card, copy, EmptyState, Field, JoinCode, ShareJoinCode } from '../ui'

// ------------------------------------------------------------------------- installing

/** An iPhone or iPad in the browser. The installed app does not share the browser's sign-in,
 * so whoever joins here would have to join again there. */
export const mustInstallFirst = () => isIOS() && !isInstalled()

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
function InstallButton() {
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

const linkCode = () => new URLSearchParams(location.search).get('join')?.trim().toUpperCase() ?? ''

const ShareIcon = () => (
  <svg class="share-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 15V3M8 7l4-4 4 4M7 11H5v10h14V11h-2" />
  </svg>
)

function InstallSteps() {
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
          <p>כדאי להעתיק את קוד ההצטרפות. אחרי שפותחים מהאייקון, מדביקים אותו שם.</p>
          <JoinCode code={code} />
          <Button onClick={() => { void copy(code).then(setCopied) }}>להעתיק את הקוד</Button>
          <p role="status">{copied === true ? 'הקוד הועתק' : copied === false ? 'לא הצלחנו להעתיק. רשמו את הקוד.' : ''}</p>
        </Card>
      )}
    </>
  )
}

// ------------------------------------------------------------------------- a new home's code

const NEW_HOME = 'hc.showCode'

/** Remembers, over a reload too, that the owner has yet to see a new home's join code. */
export const newHome = {
  opening: () => localStorage.setItem(NEW_HOME, '1'),
  pending: () => localStorage.getItem(NEW_HOME) !== null,
  done: () => localStorage.removeItem(NEW_HOME)
}

export function NewHome({ code, onDone }: { code: string; onDone: () => void }) {
  return (
    <>
      <h2>הבית מוכן!</h2>
      <Card class="wide">
        <p>זה קוד ההצטרפות. שולחים אותו לבני הבית, ואז מאשרים את הבקשות.</p>
        <ShareJoinCode code={code} />
      </Card>
      <p>הקוד יחכה לכם גם באזור ההורים.</p>
      <div class="stack"><Button variant="plain" onClick={onDone}>ממשיכים</Button></div>
    </>
  )
}

// ------------------------------------------------------------------------- forms

/** What is wrong, by field name; `form` is for what belongs to no field. */
type Errors = Record<string, string>

const FIELD_OF: Record<string, string> = {
  BAD_CODE: 'code', user_already_exists: 'email', email_exists: 'email',
  email_address_invalid: 'email', email_address_not_authorized: 'email', weak_password: 'password'
}

const errorsFor = (code: string): Errors => ({ [FIELD_OF[code] ?? 'form']: messageFor(code) })

type FormProps = {
  submit: string
  /** Returns what is wrong, or throws an AppError. */
  onSubmit: (values: Record<string, string>) => Promise<Errors | void>
  children: (errors: Errors) => ComponentChildren
}

function Form({ submit, onSubmit, children }: FormProps) {
  const [errors, setErrors] = useState<Errors>({})
  const [busy, setBusy] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => { form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus() }, [errors])

  async function send(e: Event) {
    e.preventDefault()
    if (busy) return
    const values = Object.fromEntries(new FormData(form.current!)) as Record<string, string>
    setBusy(true)
    setErrors({})
    try {
      setErrors((await onSubmit(values)) ?? {})
    } catch (e) {
      setErrors(errorsFor(codeOf(e)))
    }
    setBusy(false)
  }

  return (
    // Our own messages, in Hebrew, instead of the browser's in its own language.
    <form ref={form} noValidate onSubmit={send}>
      {children(errors)}
      {errors.form && <p class="error" role="alert">{errors.form}</p>}
      <Button type="submit" disabled={busy}>{busy ? 'רק רגע...' : submit}</Button>
    </form>
  )
}

/** The errors of the checks that failed. */
const failed = (checks: [field: string, ok: boolean, message: string][]): Errors | undefined => {
  const bad = checks.filter(([, ok]) => !ok).map(([field, , message]) => [field, message])
  return bad.length ? Object.fromEntries(bad) : undefined
}

const filled = (value = '') => value.trim() !== ''
const isEmail = (value = '') => /^\S+@\S+\.\S+$/.test(value.trim())

const NameField = ({ error }: { error?: string }) =>
  <Field name="name" label="השם שלך" autocomplete="given-name" maxLength={30} error={error} />

const CodeField = ({ label, value, error }: { label: string; value?: string; error?: string }) =>
  <Field name="code" label={label} defaultValue={value} error={error} dir="ltr"
    autocomplete="off" autocapitalize="characters" spellcheck={false} />

const EmailField = ({ error }: { error?: string }) =>
  <Field name="email" label="אימייל" type="email" autocomplete="email" dir="ltr" error={error} />

// ------------------------------------------------------------------------- the views

// TODO(usernames): until these screens ask for a username, everyone gets one that nobody knows.
const someUsername = () => `user-${crypto.randomUUID().slice(0, 13)}`
async function someUser() {
  // Someone signed in already may have a membership to go back to.
  if (!await api.userId()) await api.createUser(someUsername(), crypto.randomUUID())
}

type Done = () => Promise<void>
type Answer = { ok: true } | { ok: false; reason: string }

/** BAD_STATE means that this phone already has a home, or a request. The likely reason is an
 * earlier try whose answer was lost, so it goes on to what there is. */
async function unlessDone(call: () => Promise<Answer>): Promise<Answer> {
  try {
    return await call()
  } catch (e) {
    if (codeOf(e) !== 'BAD_STATE') throw e
    return { ok: true }
  }
}

function Join({ done }: { done: Done }) {
  async function join({ code, name }: Record<string, string>) {
    const wrong = failed([
      ['code', filled(code), 'צריך את קוד ההצטרפות.'],
      ['name', filled(name), 'איך קוראים לך?']
    ])
    if (wrong) return wrong
    await someUser()
    const r = await unlessDone(() => api.rpc<Answer>('join_household', { p_code: code, p_name: name }))
    if (!r.ok) return errorsFor(r.reason)
    await done()
  }
  return (
    <>
      <h2>מצטרפים לבית</h2>
      <Form submit="לבקש להצטרף" onSubmit={join}>
        {errors => <>
          <CodeField label="קוד ההצטרפות" value={linkCode()} error={errors.code} />
          <NameField error={errors.name} />
        </>}
      </Form>
    </>
  )
}

/** The email of the account signed in here, if any. */
function useAccount() {
  const [account, setAccount] = useState<string | null>(null)
  useEffect(() => {
    const read = () => { api.account().then(setAccount, () => setAccount(null)) }
    read()
    return api.onAuthChange(read)
  }, [])
  return account
}

function Open({ done }: { done: Done }) {
  const account = useAccount()
  const [otherEmail, setOtherEmail] = useState(false)
  const signedIn = otherEmail ? null : account
  // Waiting for the emailed link. The form stays in the page, hidden, so nothing typed is lost;
  // the password is kept here in memory and nowhere else.
  const [waiting, setWaiting] = useState<Record<string, string> | null>(null)
  const sent = useRef('')

  async function create({ home, name, pin }: Record<string, string>) {
    newHome.opening()
    try {
      await api.rpc('create_household', { p_name: home, p_owner_name: name, p_pin: pin, p_username: someUsername() })
    } catch (e) {
      // It was created after all, and only the answer was lost: show it.
      if (codeOf(e) !== 'BAD_STATE') {
        newHome.done()
        throw e
      }
    }
    await done()
  }

  async function open(values: Record<string, string>) {
    const { home, name, email, password, pin, again } = values
    const asks = email !== undefined
    const wrong = failed([
      ['home', filled(home), 'איך נקרא לבית?'],
      ['name', filled(name), 'איך קוראים לך?'],
      ['email', !asks || isEmail(email), 'צריך כתובת אימייל.'],
      ['password', !asks || password.length >= 8, 'הסיסמה צריכה להיות באורך של לפחות 8 תווים.'],
      ['pin', /^\d{4,6}$/.test(pin), 'הקוד הסודי הוא 4 עד 6 ספרות.'],
      ['again', pin === again, 'שני הקודים לא זהים.']
    ])
    if (wrong) return wrong
    // Asked again here: an earlier try may have signed up and then failed to create the home.
    const current = await api.account()
    if (asks && current?.toLowerCase() !== email.trim().toLowerCase()) {
      // The same again, after a look at the address: no second mail, of which there are few.
      const mark = JSON.stringify([email.trim().toLowerCase(), password])
      if (sent.current === mark || await api.signUp(email.trim(), password) === 'confirm') {
        sent.current = mark
        setWaiting(values)
        return
      }
    }
    setOtherEmail(false)
    await create(values)
  }

  return (
    <>
      {waiting && (
        <CheckEmail email={waiting.email.trim()} justSent onBack={() => setWaiting(null)}
          onContinue={async () => {
            await api.signIn(waiting.email.trim(), waiting.password)
            // The account may have opened its home already, from another phone.
            if ((await api.rpc<State>('get_state')).me === null) await create(waiting)
            else await done()
          }} />
      )}
      <div hidden={waiting !== null}>
        <h2>פותחים בית חדש</h2>
        <Form submit="לפתוח את הבית" onSubmit={open}>
          {errors => <>
            <Field name="home" label="שם הבית" autocomplete="off" maxLength={30} hint="למשל: משפחת כהן" error={errors.home} />
            <NameField error={errors.name} />
            {signedIn
              ? <p>
                  מחוברים בתור <bdi dir="ltr">{signedIn}</bdi>.{' '}
                  <button type="button" class="link" onClick={() => setOtherEmail(true)}>להשתמש באימייל אחר</button>
                </p>
              : <>
                  <EmailField error={errors.email} />
                  <Field name="password" label="סיסמה" type="password" autocomplete="new-password" dir="ltr"
                    hint="לפחות 8 תווים" error={errors.password} />
                </>}
            <Field name="pin" label="קוד סודי להורים" type="password" inputMode="numeric" autocomplete="off" maxLength={6}
              hint="4 עד 6 ספרות, לאזור ההורים" error={errors.pin} />
            <Field name="again" label="שוב את הקוד הסודי" type="password" inputMode="numeric" autocomplete="off" maxLength={6}
              error={errors.again} />
          </>}
        </Form>
      </div>
    </>
  )
}

function LoginCode({ done }: { done: Done }) {
  async function redeem({ code }: Record<string, string>) {
    const wrong = failed([['code', filled(code), 'צריך את קוד הכניסה.']])
    if (wrong) return wrong
    await someUser()
    const r = await unlessDone(() => api.rpc<Answer>('redeem_login_code', { p_code: code }))
    if (!r.ok) return errorsFor(r.reason)
    await done()
  }
  return (
    <>
      <h2>כניסה עם קוד</h2>
      <p>ההורה שפתח את הבית יכול להוציא לכם קוד כניסה באזור ההורים, תחת ״בני הבית״. חוזרים איתו עם כל המטבעות וההיסטוריה. הקוד טוב לשעה.</p>
      <Form submit="להיכנס" onSubmit={redeem}>
        {errors => <CodeField label="קוד כניסה" error={errors.code} />}
      </Form>
    </>
  )
}

function OwnerSignIn({ done, toOpen }: { done: Done; toOpen: () => void }) {
  // Set for an account whose email is not confirmed yet.
  const [waiting, setWaiting] = useState<{ email: string; password: string } | null>(null)

  async function enter(email: string, password: string) {
    await api.signIn(email, password)
    // An account with no home: finish opening it.
    if ((await api.rpc<State>('get_state')).me === null) toOpen()
    else await done()
  }

  async function signIn({ email, password }: Record<string, string>) {
    const wrong = failed([
      ['email', isEmail(email), 'צריך כתובת אימייל.'],
      ['password', password !== '', 'צריך סיסמה.']
    ])
    if (wrong) return wrong
    try {
      await enter(email.trim(), password)
    } catch (e) {
      if (codeOf(e) !== 'email_not_confirmed') throw e
      setWaiting({ email: email.trim(), password })
    }
  }
  return (
    <>
      {waiting && (
        <CheckEmail email={waiting.email} justSent={false} onBack={() => setWaiting(null)}
          onContinue={() => enter(waiting.email, waiting.password)} />
      )}
      <div hidden={waiting !== null}>
        <h2>כניסה להורה שפתח את הבית</h2>
        <Form submit="כניסה" onSubmit={signIn}>
          {errors => <>
            <EmailField error={errors.email} />
            <Field name="password" label="סיסמה" type="password" autocomplete="current-password" dir="ltr" error={errors.password} />
          </>}
        </Form>
      </div>
    </>
  )
}

// ------------------------------------------------------------------------- the screen

type View = 'start' | 'join' | 'open' | 'code' | 'owner'

/** Kept in the history, so that the phone's back button leaves a form. */
function useView() {
  const read = (): View => (history.state?.view as View | undefined) ?? (linkCode() ? 'join' : 'start')
  const [view, setView] = useState(read)
  useEffect(() => {
    const onPop = () => setView(read())
    addEventListener('popstate', onPop)
    return () => removeEventListener('popstate', onPop)
  }, [])
  return {
    view,
    go(to: View) {
      history.pushState({ view: to }, '')
      setView(to)
    },
    /** In place of this view. A url replaces the address too. */
    replace(to: View, url?: string) {
      history.replaceState({ view: to }, '', url)
      setView(to)
    }
  }
}

const LOGIN_CODE = 'יש לי קוד כניסה'

const OUTSIDE = {
  rejected: { title: 'הבקשה לא אושרה', text: 'אולי זו טעות, או שעוד לא זיהו אותך. כדאי לדבר עם ההורים ולבקש שוב.' },
  removed: { title: 'כבר לא מחוברים לבית', text: 'המטבעות וההיסטוריה שמורים. כדי לחזור אליהם, מבקשים קוד כניסה מההורה שפתח את הבית.' }
}

/** Moves the focus to the screen's heading when the screen changes, for screen readers. */
function useHeadingFocus(screen: string) {
  const ref = useRef<HTMLDivElement>(null)
  const before = useRef(screen)
  useEffect(() => {
    if (screen === before.current) return
    before.current = screen
    // The first screen has no heading of its own, only the app's name above it.
    const heading = ref.current?.querySelector('h2') ?? document.querySelector('h1')
    if (!heading) return
    heading.tabIndex = -1
    heading.focus()
  }, [screen])
  return ref
}

type WelcomeProps = {
  state: OutsideState
  /** The last refresh failed. */
  stale: boolean
  refresh: () => Promise<boolean>
}

export function Welcome({ state, stale, refresh }: WelcomeProps) {
  const { view, go, replace } = useView()
  const status = state.me?.status
  // Set once the server has taken a request. Until a refresh succeeds, what shows is out of date.
  const [sent, setSent] = useState(false)
  useEffect(() => { if (!stale) setSent(false) }, [sent, stale])
  // Someone who is waiting may turn out to have a login code. The other forms are not for them.
  const screen = sent && stale ? 'waiting' : status === 'pending' && view !== 'code' ? 'pending' : view
  const ref = useHeadingFocus(screen)

  const done = async () => {
    await refresh()
    setSent(true)
    // The link's join code has done its job.
    replace('start', location.pathname)
  }

  return <div ref={ref}>{content()}</div>

  function content() {
    if (screen === 'waiting') {
      return (
        <EmptyState icon="📡" title="בעיית חיבור, מנסים שוב">
          <p>הפרטים נקלטו, אין צורך לשלוח אותם שוב.</p>
          <p>המסך יתחלף לבד כשהחיבור יחזור.</p>
          <Button onClick={() => { void refresh() }}>לנסות עכשיו</Button>
        </EmptyState>
      )
    }
    if (screen === 'pending') {
      return (
        <EmptyState icon="⏳" title="ממתין לאישור">
          <p>ההורה שפתח את הבית צריך לאשר את הבקשה.</p>
          <p>המסך יתחלף לבד ברגע שזה יקרה.</p>
          <InstallButton />
          <p>כבר היית בבית הזה? עם קוד כניסה חוזרים בלי לחכות לאישור.</p>
          <button type="button" class="link" onClick={() => go('code')}>{LOGIN_CODE}</button>
        </EmptyState>
      )
    }
    if (mustInstallFirst()) return <InstallSteps />

    if (view !== 'start') {
      return (
        <>
          <button type="button" class="link" onClick={() => replace('start')}>חזרה</button>
          {view === 'join' && <Join done={done} />}
          {view === 'open' && <Open done={done} />}
          {view === 'code' && <LoginCode done={done} />}
          {view === 'owner' && <OwnerSignIn done={done} toOpen={() => replace('open')} />}
        </>
      )
    }

    const links = (
      <div class="links">
        {status !== 'removed' && <button type="button" class="link" onClick={() => go('code')}>{LOGIN_CODE}</button>}
        <button type="button" class="link" onClick={() => go('owner')}>כניסה להורה שפתח את הבית</button>
      </div>
    )

    if (status === 'rejected' || status === 'removed') {
      return (
        <>
          <EmptyState icon="🏠" title={OUTSIDE[status].title}>
            <p>{OUTSIDE[status].text}</p>
            <div class="stack">
              {status === 'removed'
                ? <>
                    <Button onClick={() => go('code')}>{LOGIN_CODE}</Button>
                    <Button variant="plain" onClick={() => go('join')}>לבקש להצטרף מחדש</Button>
                  </>
                : <Button onClick={() => go('join')}>לבקש שוב</Button>}
              <Button variant="plain" onClick={() => go('open')}>פותחים בית חדש</Button>
            </div>
          </EmptyState>
          {links}
        </>
      )
    }

    return (
      <>
        <div class="intro">
          <img src="/icons/icon.svg" alt="" />
          <p>מטלות הבית במקום אחד: לוקחים, מסיימים, אוספים מטבעות ומקבלים פרסים.</p>
        </div>
        <div class="stack">
          <Button onClick={() => go('join')}>מצטרפים לבית</Button>
          <Button variant="plain" onClick={() => go('open')}>פותחים בית חדש</Button>
          <InstallButton />
        </div>
        {links}
      </>
    )
  }
}
