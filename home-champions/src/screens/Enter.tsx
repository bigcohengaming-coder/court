// The steps on the way into a home: a new user, then joining or opening; or signing in.
import { useEffect, useRef, useState } from 'preact/hooks'
import { api } from '../api'
import { codeOf, messageFor } from '../errors'
import type { GoogleAccount, GoogleReturn } from '../google'
import type { State } from '../types'
import { Button, Card, Field, PasswordField } from '../ui'
import {
  CodeField, errorsFor, filled, Form, mistakes, NameField, NewPasswordField, PinFields, UsernameField, type Errors, type Values
} from './Form'
import { linkCode } from './Install'
import { newHome } from './NewHome'

const RETURNED = {
  cancelled: 'לא בחרתם חשבון, והכניסה עם Google בוטלה. אפשר לנסות שוב.',
  failed: 'לא הצלחנו להיכנס עם Google. בדקו את החיבור לאינטרנט ונסו שוב.'
}

// Google's own, whose colors and proportions are not to be changed.
const GoogleLogo = () => (
  <svg viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
)

type WithGoogleProps = {
  /** How the last trip there ended, if it brought nobody. */
  returned: Exclude<GoogleReturn, 'ok'> | null
  /** Called when it is old news. */
  onPress: () => void
}

function WithGoogle({ returned, onPress }: WithGoogleProps) {
  const [error, setError] = useState<string>()
  const [leaving, setLeaving] = useState(false)
  useEffect(() => {
    // The back button may bring the page back just as it was left.
    const back = () => setLeaving(false)
    addEventListener('pageshow', back)
    return () => removeEventListener('pageshow', back)
  }, [])
  useEffect(() => {
    if (!leaving) return
    // Where Google's page opens over the app, nothing says that it was closed.
    const timer = setTimeout(() => setLeaving(false), 5_000)
    return () => clearTimeout(timer)
  }, [leaving])
  const go = async () => {
    if (leaving) return
    onPress()
    setError(undefined)
    setLeaving(true)
    try {
      await api.signInWithGoogle()
    } catch (e) {
      setError(messageFor(codeOf(e)))
      setLeaving(false)
    }
  }
  const said = error ?? (returned && RETURNED[returned])
  return (
    <>
      {said && <p class="error" role="alert">{said}</p>}
      <button type="button" class="google" aria-disabled={leaving} onClick={() => { void go() }}>
        <GoogleLogo />
        <span>{leaving ? 'רק רגע...' : 'להמשיך עם Google'}</span>
      </button>
    </>
  )
}

export function NewUser(props: WithGoogleProps) {
  return (
    <>
      <h2>יצירת משתמש חדש</h2>
      <p>בוחרים את חשבון Google שלכם, וחוזרים לכאן כדי לבחור שם משתמש וסיסמה.</p>
      <WithGoogle {...props} />
      <p class="hint">לכל אחד בבית חשבון Google משלו.</p>
    </>
  )
}

type CreateProps = {
  account: GoogleAccount
  done: () => Promise<void>
  /** Called with the username that whoever is on the phone has, if they turn out to have one. */
  onExisting: (username: string) => Promise<void>
}

export function CreateUser({ account, done, onExisting }: CreateProps) {
  async function create(values: Values) {
    const wrong = mistakes(values)
    if (wrong) return wrong
    try {
      await api.createAccount(account.id, values.username, values.name, values.password)
    } catch (e) {
      if (codeOf(e) !== 'BAD_STATE') throw e
      // Made on another phone, or by an earlier try whose answer was lost, with what was typed then;
      // or it is another user who is signed in by now.
      const { username } = await api.rpc<State>('get_state')
      if (!username) throw e
      return onExisting(username)
    }
    await done()
  }
  return (
    <>
      <h2>יצירת משתמש חדש</h2>
      <p>נשאר רק לבחור שם משתמש וסיסמה.</p>
      <Form submit="ליצור משתמש" onSubmit={create}>
        {errors => <>
          <NameField value={account.name} error={errors.name} />
          <UsernameField error={errors.username} />
          <NewPasswordField error={errors.password} />
        </>}
      </Form>
      <p class="hint">עם שם המשתמש והסיסמה אפשר להיכנס מכל טלפון. כדאי לזכור אותם.</p>
    </>
  )
}

/** In place of an account that was not made, or changed: whoever is on the phone has one. */
export function Existing({ username, onDone }: { username: string; onDone: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current!.focus() }, [])
  return (
    <>
      <h2 ref={heading} tabIndex={-1}>כבר יש כאן משתמש</h2>
      <Card class="wide">
        <p>הטלפון הזה מחובר למשתמש <strong class="username"><bdi>{username}</bdi></strong>.</p>
        <p>לא יצרנו משתמש חדש, והסיסמה של המשתמש הזה לא השתנתה.</p>
      </Card>
      <div class="stack"><Button onClick={onDone}>להמשיך</Button></div>
    </>
  )
}

export function Choose({ name, onJoin, onOpen }: { name: string; onJoin: () => void; onOpen: () => void }) {
  return (
    <>
      <h2>שלום <bdi>{name}</bdi>!</h2>
      <p>כבר יש לכם בית באפליקציה? מצטרפים אליו עם הקוד שלו. אם עוד אין, הורה פותח אותו כאן.</p>
      <div class="stack">
        <Button onClick={onJoin}>מצטרפים עם קוד</Button>
        <Button variant="plain" onClick={onOpen}>פותחים בית חדש</Button>
      </div>
    </>
  )
}

type Answer = { ok: true } | { ok: false; reason: string }

/** BAD_STATE means that this user already has a home, or a request. The likely reason is an
 * earlier try whose answer was lost, so it goes on to what there is. */
async function unlessDone(call: () => Promise<Answer>): Promise<Answer> {
  try {
    return await call()
  } catch (e) {
    if (codeOf(e) !== 'BAD_STATE') throw e
    return { ok: true }
  }
}

/** `name` is that of the account. */
type InProps = { name: string; done: () => Promise<void> }

export function Join({ name, done }: InProps) {
  async function join(values: Values): Promise<Errors | void> {
    const wrong = mistakes(values)
    if (wrong) return wrong
    const r = await unlessDone(() => api.rpc<Answer>('join_household', { p_code: values.code, p_name: name }))
    if (!r.ok) return errorsFor(r.reason)
    await done()
  }
  return (
    <>
      <h2>מצטרפים לבית</h2>
      <Form submit="לבקש להצטרף" onSubmit={join}>
        {errors => <CodeField value={linkCode()} error={errors.code} />}
      </Form>
    </>
  )
}

/** The codes that leave open whether the server did it. */
const NO_ANSWER = ['OFFLINE', 'SERVER_DOWN', 'UNKNOWN']

export function Open({ name, done }: InProps) {
  async function open(values: Values) {
    const wrong = mistakes(values)
    if (wrong) return wrong
    // They may have a home already: opened by a try whose answer was lost, or from another phone.
    if ((await api.rpc<State>('get_state')).me === null) {
      newHome.opening()
      try {
        await api.rpc('create_household', { p_name: values.home, p_owner_name: name, p_pin: values.pin })
      } catch (e) {
        const code = codeOf(e)
        // It was created after all, just now: show it.
        if (code !== 'BAD_STATE') {
          if (NO_ANSWER.includes(code)) newHome.unsure()
          else newHome.done()
          throw e
        }
      }
    }
    await done()
  }
  return (
    <>
      <h2>פותחים בית חדש</h2>
      <Form submit="לפתוח את הבית" onSubmit={open}>
        {errors => <>
          <Field name="home" label="שם הבית" autocomplete="off" maxLength={30} hint="למשל: משפחת כהן" error={errors.home} />
          <PinFields errors={errors} />
        </>}
      </Form>
    </>
  )
}

/** `enter` signs in and goes on from there. */
export function SignIn({ enter, ...google }: WithGoogleProps & { enter: (username: string, password: string) => Promise<void> }) {
  async function signIn({ login, password }: Values): Promise<Errors | void> {
    const wrong: Errors = {}
    if (!filled(login)) wrong.login = 'צריך שם משתמש.'
    if (!password) wrong.password = 'צריך סיסמה.'
    if (wrong.login || wrong.password) return wrong
    try {
      await enter(login, password)
    } catch (e) {
      return { form: messageFor(codeOf(e)) }
    }
  }
  return (
    <>
      <h2>כניסה</h2>
      <Form submit="כניסה" onSubmit={signIn}>
        {errors => <>
          <Field name="login" label="שם משתמש" autocomplete="username" autocapitalize="none" spellcheck={false} dir="auto"
            defaultValue={api.lastUsername() ?? ''} error={errors.login} />
          <PasswordField name="password" autocomplete="current-password" error={errors.password} />
        </>}
      </Form>
      <p class="or">או</p>
      <WithGoogle {...google} />
      <p class="hint">שכחתם את הסיסמה? נכנסים עם Google, או מבקשים מאחד ההורים לקבוע חדשה באזור ההורים.</p>
    </>
  )
}
