// Everything before a home: which step to show, by who is signed in and what became of them.
import { useEffect, useRef, useState } from 'preact/hooks'
import { api } from '../api'
import { forgetCode, noteCode, pendingCode, type EmailAccount, type PendingCode } from '../email'
import type { GoogleReturn } from '../google'
import { signOut as leave } from '../push'
import type { OutsideState } from '../types'
import { insideApp, linkCode } from '../inapp'
import { Button, EmptyState, PrivacyLink } from '../ui'
import { AskCode, BETWEEN, Choose, CreateUser, EnterCode, Join, Open, SignIn } from './Enter'
import { InstallButton, InstallSteps, mustInstallFirst, OpenOutside } from './Install'

/** Whoever is signed in with a confirmed email, null if nobody is, undefined until it is known. Read
 * again with every state, since another tab may have changed it. */
function useAccount(state: OutsideState) {
  const [account, setAccount] = useState<EmailAccount | null>()
  const read = () => { api.account().then(setAccount, () => setAccount(null)) }
  useEffect(read, [state])
  useEffect(() => api.onAuthChange(read), [])
  return account
}

/** How a trip to Google ended that brought nobody, until `view` changes. */
function useReturned(view: string) {
  const [returned, setReturned] = useState<Exclude<GoogleReturn, 'ok'> | null>(null)
  const before = useRef(view)
  useEffect(() => { void api.googleReturn().then(how => { if (how && how !== 'ok') setReturned(how) }) }, [])
  useEffect(() => {
    if (view !== before.current) setReturned(null)
    before.current = view
  }, [view])
  return { returned, onPress: () => setReturned(null) }
}

/** The code that somebody asked for before the app was closed or reloaded: it opens on its screen,
 * with the join code that was in the address. */
function resume(): PendingCode | null {
  const pending = pendingCode()
  // Back from Google with nobody, they see how that ended, where they left.
  if (!pending || history.state?.returned) return pending
  const join = !linkCode() && pending.join
  const state = history.state?.view === 'code' ? history.state : { view: 'code' }
  history.replaceState(state, '', join ? `${location.pathname}?join=${encodeURIComponent(join)}` : undefined)
  return pending
}

const VIEWS = ['start', 'new', 'mail', 'code', 'choose', 'join', 'open', 'signin'] as const
type View = (typeof VIEWS)[number]

/** Kept in the history, so that the phone's back button goes one step back. */
function useView() {
  const read = (): View => VIEWS.find(v => v === history.state?.view) ?? 'start'
  const [view, setView] = useState(read)
  useEffect(() => {
    const onPop = () => setView(read())
    addEventListener('popstate', onPop)
    return () => removeEventListener('popstate', onPop)
  }, [])
  /** In place of this view. A url replaces the address too. */
  const replace = (to: View, url?: string) => {
    history.replaceState({ view: to }, '', url)
    setView(to)
  }
  return {
    view,
    go(to: View) {
      history.pushState({ view: to, pushed: true }, '')
      setView(to)
    },
    replace,
    /** To the view before this one, or to `first` if the app was opened here. */
    back(first: View = 'start') {
      if (history.state?.pushed) history.back()
      else replace(first)
    }
  }
}

const OUTSIDE = {
  rejected: {
    title: 'הבקשה לא אושרה', again: 'לבקש שוב',
    text: 'אולי זו טעות, או שעוד לא זיהו אותך. כדאי לדבר עם ההורים ולבקש שוב.'
  },
  removed: {
    title: 'כבר לא מחוברים לבית', again: 'להצטרף שוב',
    text: 'המטבעות וההיסטוריה שמורים. כדי לחזור אליהם, מבקשים מההורים את קוד ההצטרפות ומצטרפים שוב.'
  }
}

/** Moves the focus to the screen's own heading when the screen changes, for screen readers. */
function useHeadingFocus(screen: string) {
  const ref = useRef<HTMLDivElement>(null)
  const before = useRef(screen)
  useEffect(() => {
    if (screen === before.current) return
    before.current = screen
    // The first screen has no heading of its own, only the app's name above it.
    const heading = ref.current?.querySelector<HTMLElement>('h2:not(.outside h2)') ?? document.querySelector('h1')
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
  onExisting: (username: string) => void
}

export function Welcome({ state, stale, refresh, onExisting }: WelcomeProps) {
  // Before the view, which it decides.
  const [pending, setPending] = useState(resume)
  // The same, at once: an answer that comes late looks here whether anyone still waits for it.
  const waiting = useRef(pending)
  const wait = (next: PendingCode | null) => {
    waiting.current = next
    setPending(next)
  }
  const { view, go, replace, back } = useView()
  const account = useAccount(state)
  const returned = useReturned(view)
  // Google refuses to sign anybody in inside another app.
  const google = insideApp() ? undefined : returned
  // Set once the server has taken what was sent. Until a refresh succeeds, what shows is out of date.
  const [sent, setSent] = useState(false)
  useEffect(() => { if (!stale) setSent(false) }, [sent, stale])

  // Signing in from one of the forms, which stays up until it is known what the user has.
  const [entering, setEntering] = useState<'signin' | 'code' | null>(null)

  const status = state.me?.status
  const { username } = state
  const screen = pick()
  const ref = useHeadingFocus(screen)

  function pick() {
    if (sent && stale) return 'waiting'
    if (status === 'pending') return 'pending'
    if (mustInstallFirst()) return 'install'
    if (entering) return entering
    if (username) {
      if (status) return view === 'join' ? 'join' : status
      return view === 'join' || view === 'open' ? view : 'choose'
    }
    if (account === undefined) return 'loading'
    // Someone who entered a code or came from Google, and has not finished the form, now or an earlier time.
    if (account) return 'create'
    if (view === 'code') return pending ? 'code' : 'start'
    return view === 'new' || view === 'mail' || view === 'signin' ? view : 'start'
  }

  /** The server took it. A url replaces the address, once the link's join code has done its job. */
  const done = async (url?: string) => {
    await refresh()
    setSent(true)
    replace('start', url)
  }
  const inHome = () => done(location.pathname)
  const enter = async (form: 'signin' | 'code', signIn: () => Promise<void>) => {
    setEntering(form)
    try {
      await signIn()
      forgetCode()
      waiting.current = null
      await done()
      setPending(null)
    } finally {
      setEntering(null)
    }
  }

  const toCode = (from: PendingCode['view'], email: string) => {
    wait(noteCode({ email, view: from, join: linkCode() }))
    go('code')
  }
  const askCode = async (from: PendingCode['view'], email: string) => {
    // Back from the code screen, and on again.
    if (pending?.email === email && Date.now() - pending.sentAt < BETWEEN * 1000) return go('code')
    await api.sendCode(email)
    // Unless they have gone elsewhere meanwhile.
    if (history.state?.view === from) toCode(from, email)
  }
  const resend = async () => {
    const asked = waiting.current!
    await api.sendCode(asked.email)
    if (waiting.current === asked) wait(noteCode(asked))
  }
  const otherAddress = () => {
    const from = pending!.view
    forgetCode()
    wait(null)
    back(from)
  }

  const [leaving, setLeaving] = useState(false)
  const signOut = async () => {
    setLeaving(true)
    await leave()
    setLeaving(false)
    setSent(false)
    wait(null)
    replace('start')
  }

  const signedInAs = (name: string) => (
    <div class="links">
      <span>מחוברים בתור <strong><bdi>{name}</bdi></strong></span>
      <button type="button" class="link" aria-disabled={leaving} onClick={() => { void signOut() }}>
        {leaving ? 'רק רגע...' : 'התנתקות'}
      </button>
    </div>
  )

  return <div ref={ref}>{content()}</div>

  function content() {
    switch (screen) {
      case 'loading':
        return <EmptyState icon="⏳" title="רק רגע..." />
      case 'waiting':
        return (
          <EmptyState icon="📡" title="בעיית חיבור, מנסים שוב">
            <p>הפרטים נקלטו, אין צורך לשלוח אותם שוב.</p>
            <p>המסך יתחלף לבד כשהחיבור יחזור.</p>
            <Button onClick={() => { void refresh() }}>לנסות עכשיו</Button>
          </EmptyState>
        )
      case 'pending':
        return (
          <EmptyState icon="⏳" title="ממתין לאישור">
            <p>ההורה שפתח את הבית צריך לאשר את הבקשה.</p>
            <p>המסך יתחלף לבד ברגע שזה יקרה.</p>
            <InstallButton />
            {username && signedInAs(username)}
          </EmptyState>
        )
      case 'install':
        return <><InstallSteps /><PrivacyLink /></>
      case 'rejected':
      case 'removed':
        return (
          <>
            <EmptyState icon="🏠" title={OUTSIDE[screen].title}>
              <p>{OUTSIDE[screen].text}</p>
              <Button onClick={() => go('join')}>{OUTSIDE[screen].again}</Button>
            </EmptyState>
            {signedInAs(username!)}
          </>
        )
      case 'start':
        return (
          <>
            <OpenOutside />
            <div class="intro">
              <img src="/icons/icon.svg" alt="" />
              <p>מטלות הבית במקום אחד: לוקחים, מסיימים, אוספים מטבעות ומקבלים פרסים.</p>
              {linkCode() && <p>קוד ההצטרפות שקיבלתם כבר שמור כאן. קודם יוצרים משתמש או נכנסים.</p>}
            </div>
            <div class="stack">
              <Button onClick={() => go('new')}>יצירת משתמש חדש</Button>
              <Button variant="plain" onClick={() => go('signin')}>כבר יש לי משתמש</Button>
              <InstallButton />
            </div>
            <PrivacyLink />
          </>
        )
    }

    return (
      <>
        {(screen === 'new' || screen === 'mail' || screen === 'signin') && <OpenOutside />}
        {screen !== 'create' && screen !== 'choose' && <button type="button" class="link" onClick={() => back()}>חזרה</button>}
        {(screen === 'new' || screen === 'mail') && (
          <AskCode key={screen} view={screen} email={pending?.email}
            send={email => askCode(screen, email)} skip={email => toCode(screen, email)}
            google={screen === 'new' ? google : undefined} />
        )}
        {screen === 'code' && (
          <EnterCode pending={pending!} resend={resend} onOther={otherAddress}
            enter={code => enter('code', () => api.enterCode(pending!.email, code))} />
        )}
        {screen === 'create' && (
          <CreateUser key={account!.id} account={account!} done={() => done()} onExisting={async username => {
            onExisting(username)
            await refresh()
          }} />
        )}
        {screen === 'choose' && <Choose name={state.name ?? username!} onJoin={() => go('join')} onOpen={() => go('open')} />}
        {screen === 'join' && <Join name={state.name ?? username!} done={inHome} />}
        {screen === 'open' && <Open name={state.name ?? username!} done={inHome} />}
        {screen === 'signin' && (
          <SignIn enter={(login, password) => enter('signin', () => api.signIn(login, password))} onCode={() => go('mail')} google={google} />
        )}
        {screen === 'create' && signedInAs(account!.email)}
        {(screen === 'new' || screen === 'mail' || screen === 'signin' || screen === 'create') && <PrivacyLink />}
        {username && screen !== 'signin' && screen !== 'code' && signedInAs(username)}
      </>
    )
  }
}
