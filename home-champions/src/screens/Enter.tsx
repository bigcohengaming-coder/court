// The steps on the way into a home: a new user, then joining or opening; or signing in.
// A new user is made only with the last step, so what is typed waits in memory until then.
import { useEffect, useRef, useState } from 'preact/hooks'
import { api } from '../api'
import { codeOf, messageFor } from '../errors'
import type { State } from '../types'
import { Button, Field, PasswordField } from '../ui'
import { cleanUsername } from '../username'
import { CheckEmail } from './Email'
import {
  CodeField, EmailField, errorsFor, fieldOf, filled, Form, mistakes, NameField, NewPasswordField, PinFields, UsernameField,
  type Errors, type Values
} from './Form'
import { linkCode } from './Install'
import { newHome } from './NewHome'

/** Someone who is signing up. The password is kept nowhere but here. */
export type NewUser = { name: string; username: string; password: string }

/** Whether the person has gone back from the form, whose answer then must not move them on. */
function useGone() {
  const gone = useRef(false)
  useEffect(() => () => { gone.current = true }, [])
  return gone
}

type CreateUserProps = {
  user: NewUser | null
  onReady: (user: NewUser) => void
  /** Signs in as this user, if they exist, and goes on from there. */
  onExisting: (user: NewUser) => Promise<void>
}

export function CreateUser({ user, onReady, onExisting }: CreateUserProps) {
  const gone = useGone()
  async function check(values: Values) {
    const wrong = mistakes(values)
    if (wrong) return wrong
    const { name, password } = values
    const username = cleanUsername(values.username)!
    const typed = { name, username, password }
    // Not twice for the same: an answer that was lost further on may have made this very user.
    if (user?.username !== username || user.password !== password) {
      try {
        await api.checkUsername(username)
      } catch (e) {
        if (codeOf(e) !== 'USERNAME_TAKEN') throw e
        // The page may have been reloaded after such an answer. Then the password fits.
        if (!gone.current) return existing(typed)
      }
    }
    if (!gone.current) onReady(typed)
  }

  async function existing(typed: NewUser): Promise<Errors | void> {
    try {
      await onExisting(typed)
    } catch (e) {
      // The limit is on guesses at this username, so it does exist.
      if (!['invalid_credentials', 'over_request_rate_limit'].includes(codeOf(e))) throw e
      return { username: `${messageFor('USERNAME_TAKEN')} אם הוא שלכם, חוזרים ונכנסים דרך ״כבר יש לי משתמש״.` }
    }
  }
  return (
    <>
      <h2>יצירת משתמש חדש</h2>
      <Form submit="להמשיך" onSubmit={check}>
        {errors => <>
          <NameField value={user?.name} error={errors.name} />
          <UsernameField value={user?.username} error={errors.username} />
          <NewPasswordField value={user?.password} error={errors.password} />
        </>}
      </Form>
      <p class="hint">עם שם המשתמש והסיסמה אפשר להיכנס מכל טלפון. כדאי לזכור אותם.</p>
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

/** What of the new user has to be typed again here, because it was refused: the username may have
 * been taken since it was checked. `noting` runs what may refuse it. */
function useRefused() {
  const [refused, setRefused] = useState<string[]>([])
  async function noting<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await task()
    } catch (e) {
      const field = fieldOf(codeOf(e))
      if (field) setRefused(before => [...before, field])
      throw e
    }
  }
  return { refused, noting }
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

type JoinProps = {
  user: NewUser | null
  /** The user exists and is signed in, so that only the code is missing, and the name if `user` is. */
  signedIn: boolean
  /** Was in a home once, and may be going back to it. */
  returning: boolean
  onMade: (user: NewUser) => void
  done: () => Promise<void>
}

export function Join({ user, signedIn, returning, onMade, done }: JoinProps) {
  const { refused, noting } = useRefused()
  async function join(values: Values): Promise<Errors | void> {
    const wrong = mistakes(values)
    if (wrong) return wrong
    const who = { ...user, ...values } as NewUser
    if (!signedIn) {
      await noting(() => api.createUser(who.username, who.password))
      onMade({ name: who.name, username: cleanUsername(who.username)!, password: who.password })
    }
    const r = await unlessDone(() => api.rpc<Answer>('join_household', { p_code: values.code, p_name: who.name }))
    if (!r.ok) return errorsFor(r.reason)
    await done()
  }
  return (
    <>
      <h2>מצטרפים לבית</h2>
      <Form submit="לבקש להצטרף" onSubmit={join}>
        {errors => <>
          <CodeField value={linkCode()} error={errors.code} />
          {!user && <NameField error={errors.name}
            hint={returning ? 'בבית שכבר הייתם בו יישאר השם הקודם.' : undefined} />}
          {!signedIn && refused.includes('username') && <UsernameField value={user?.username} error={errors.username} />}
          {!signedIn && refused.includes('password') && <NewPasswordField value={user?.password} error={errors.password} />}
        </>}
      </Form>
    </>
  )
}

type Opening = NewUser & { home: string; pin: string; email?: string }
/** What was sent from the forms, for the steps after them. `mailed` is the email and password that a
 * mail went out for, `unconfirmed` the account that signing in found not to be confirmed yet. */
export type Sent = { opening?: Opening; mailed?: string; unconfirmed?: { email: string; password: string } }

/** Waiting for the emailed link is a step of its own over the form that led to it. The form stays
 * in the page, hidden, so that nothing typed is lost. */
type Checking = {
  /** Outlives the form, for whoever goes further back and returns. */
  sent: Sent
  checking: boolean
  onCheck: () => void
  onBack: () => void
}

/** Where the focus goes when the form shows again: to what is wrong in it, or to the address. */
function useFocusBack(checking: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const before = useRef(checking)
  useEffect(() => {
    if (before.current && !checking) {
      const find = (selector: string) => ref.current!.querySelector<HTMLElement>(selector)
      const target = find('[aria-invalid="true"]') ?? find('[name="email"], [name="login"]') ?? find('h2')!
      if (target.matches('h2')) target.tabIndex = -1
      target.focus()
    }
    before.current = checking
  }, [checking])
  return ref
}

/** Signs up, or in: an earlier try may have made the account, and only its answer was lost. */
async function register(email: string, password: string) {
  try {
    return await api.signUp(email, password)
  } catch (taken) {
    if (!['user_already_exists', 'email_exists'].includes(codeOf(taken))) throw taken
    try {
      await api.signIn(email, password)
      return 'in'
    } catch (e) {
      throw codeOf(e) === 'invalid_credentials' ? taken : e
    }
  }
}

/** The codes that leave open whether the server did it. */
const NO_ANSWER = ['OFFLINE', 'SERVER_DOWN', 'UNKNOWN']

type OpenProps = Checking & {
  user: NewUser | null
  /** The email of the account that is signed in, if one is. */
  account: string | null
  done: () => Promise<void>
}

export function Open({ user, account, sent, checking, onCheck, onBack, done }: OpenProps) {
  const { refused, noting } = useRefused()
  const [found, setFound] = useState<Errors>()
  const gone = useGone()
  const form = useFocusBack(checking)
  const before = sent.opening

  /** For the account that is signed in. */
  async function create({ home, name, username, pin }: Opening) {
    // It may have a home already: opened by a try whose answer was lost, or from another phone.
    if ((await api.rpc<State>('get_state')).me === null) {
      newHome.opening()
      try {
        await api.rpc('create_household', { p_name: home, p_owner_name: name, p_pin: pin, p_username: username })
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

  async function open(values: Values) {
    const wrong = mistakes(values)
    if (wrong) return wrong
    const all = { ...user, ...values } as Opening
    const email = all.email?.trim()
    sent.opening = all
    // Asked again here: an earlier try may have signed up and then failed to create the home.
    if (email && (await api.account())?.toLowerCase() !== email.toLowerCase()) {
      // The same again, after a look at the address: no second mail, of which there are few.
      const mark = JSON.stringify([email.toLowerCase(), all.password])
      if (sent.mailed === mark || await noting(() => register(email, all.password)) === 'confirm') {
        sent.mailed = mark
        if (!gone.current) onCheck()
        return
      }
    }
    await noting(() => create(all))
  }

  async function proceed(all: Opening) {
    await api.signIn(all.email!.trim(), all.password)
    try {
      await noting(() => create(all))
    } catch (e) {
      const code = codeOf(e)
      if (!fieldOf(code)) throw e
      // Someone took the username while the email waited. It is chosen again in the form.
      setFound(errorsFor(code))
      onBack()
    }
  }

  return (
    <>
      {checking && <CheckEmail email={before!.email!.trim()} justSent onBack={onBack} onContinue={() => proceed(before!)} />}
      <div ref={form} hidden={checking}>
        <h2>פותחים בית חדש</h2>
        <Form submit="לפתוח את הבית" onSubmit={open} found={found}>
          {errors => <>
            <Field name="home" label="שם הבית" autocomplete="off" maxLength={30} hint="למשל: משפחת כהן"
              defaultValue={before?.home} error={errors.home} />
            {!user && <NameField error={errors.name} />}
            {(!user || refused.includes('username')) && <UsernameField value={user?.username} error={errors.username} />}
            {!account && <EmailField value={before?.email} error={errors.email} hint="נשלח אליו קישור לאישור." />}
            {!account && refused.includes('password') && <NewPasswordField value={user?.password} error={errors.password} />}
            <PinFields value={before?.pin} errors={errors} />
          </>}
        </Form>
      </div>
    </>
  )
}

export function SignIn({ enter, sent, checking, onCheck, onBack }: Checking & {
  /** Signs in and goes on from there. */
  enter: (login: string, password: string) => Promise<void>
}) {
  const waiting = sent.unconfirmed
  const gone = useGone()
  const form = useFocusBack(checking)

  async function signIn({ login, password }: Values): Promise<Errors | void> {
    const wrong: Errors = {}
    if (!filled(login)) wrong.login = 'צריך שם משתמש או אימייל.'
    if (!password) wrong.password = 'צריך סיסמה.'
    if (wrong.login || wrong.password) return wrong
    try {
      await enter(login, password)
    } catch (e) {
      const code = codeOf(e)
      if (code !== 'email_not_confirmed') return { form: messageFor(code) }
      sent.unconfirmed = { email: login.trim(), password }
      if (!gone.current) onCheck()
    }
  }
  return (
    <>
      {checking && waiting && (
        <CheckEmail email={waiting.email} justSent={false} onBack={onBack}
          onContinue={() => enter(waiting.email, waiting.password)} />
      )}
      <div ref={form} hidden={checking}>
        <h2>כניסה</h2>
        <Form submit="כניסה" onSubmit={signIn}>
          {errors => <>
            <Field name="login" label="שם משתמש או אימייל" autocomplete="username" autocapitalize="none" spellcheck={false} dir="auto"
              hint="האימייל הוא רק להורה שפותח את הבית. אם עוד לא סיימתם לפתוח אותו, נכנסים עם האימייל ולא עם שם המשתמש." error={errors.login} />
            <PasswordField name="password" autocomplete="current-password" error={errors.password} />
          </>}
        </Form>
        <p class="hint">שכחתם את הסיסמה? אחד ההורים יכול לקבוע חדשה באזור ההורים.</p>
      </div>
    </>
  )
}
