// Everything before a home: which step to show, by who is signed in and what became of them.
import { useEffect, useRef, useState } from 'preact/hooks'
import { api } from '../api'
import type { OutsideState } from '../types'
import { Button, EmptyState } from '../ui'
import { Choose, CreateUser, Join, Open, SignIn, type NewUser } from './Enter'
import { InstallButton, InstallSteps, linkCode, mustInstallFirst } from './Install'

/** The email of the account signed in here, null if there is none, undefined until it is known. */
function useAccount() {
  const [account, setAccount] = useState<string | null>()
  useEffect(() => {
    const read = () => { api.account().then(setAccount, () => setAccount(null)) }
    read()
    return api.onAuthChange(read)
  }, [])
  return account
}

const VIEWS = ['start', 'new', 'choose', 'join', 'open', 'signin'] as const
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
    back() {
      if (history.state?.pushed) history.back()
      else replace('start')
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
  const { view, go, replace, back } = useView()
  const account = useAccount()
  // Whoever is signing up. Made: the user exists and is signed in, though perhaps in no home yet.
  const [user, setUser] = useState<NewUser | null>(null)
  const [made, setMade] = useState(false)
  // Set once the server has taken what was sent. Until a refresh succeeds, what shows is out of date.
  const [sent, setSent] = useState(false)
  useEffect(() => { if (!stale) setSent(false) }, [sent, stale])

  const status = state.me?.status
  const username = state.username ?? (made ? user!.username : null)
  const screen = pick()
  const ref = useHeadingFocus(screen)

  function pick() {
    if (sent && stale) return 'waiting'
    if (status === 'pending') return 'pending'
    if (mustInstallFirst()) return 'install'
    if (username) {
      if (view === 'signin') return 'signin'
      return !status || view === 'join' ? 'join' : status
    }
    if (account === undefined) return 'loading'
    // An account that has not opened its home yet.
    if (account) return 'open'
    // What was typed is gone after a reload, and the steps after it with it.
    return user || view === 'new' || view === 'signin' ? view : 'start'
  }

  const start = (url?: string) => {
    setUser(null)
    setMade(false)
    replace('start', url)
  }
  /** The server took it. A url replaces the address, once the link's join code has done its job. */
  const done = async (url?: string) => {
    await refresh()
    setSent(true)
    start(url)
  }
  const inHome = () => done(location.pathname)
  const signOut = async () => {
    await api.signOut()
    setSent(false)
    start()
  }

  const signedInAs = (name: string) => (
    <div class="links">
      <span>מחוברים בתור <strong><bdi>{name}</bdi></strong></span>
      <button type="button" class="link" onClick={() => { void signOut() }}>התנתקות</button>
      {username && status !== 'pending' && <p class="hint">כדי לפתוח בית חדש, מתנתקים ויוצרים משתמש חדש.</p>}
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
        return <InstallSteps />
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
          </>
        )
    }

    // Making the user signs in, with the form still open: it has to stay the same one.
    const canGoBack = screen === 'signin' || (screen === 'join' && status) || !(username || account)
    return (
      <>
        {canGoBack && <button type="button" class="link" onClick={back}>חזרה</button>}
        {screen === 'new' && <CreateUser user={user} onReady={ready => { setUser(ready); go('choose') }} />}
        {screen === 'choose' && <Choose name={user!.name} onJoin={() => go('join')} onOpen={() => go('open')} />}
        {screen === 'join' && <Join user={user} signedIn={username !== null} returning={status === 'removed'}
          onMade={ready => { setUser(ready); setMade(true) }} done={inHome} />}
        {screen === 'open' && <Open user={user} account={account ?? null} done={inHome} />}
        {screen === 'signin' && <SignIn done={done} />}
        {screen !== 'signin' && (username || account) && signedInAs((username || account)!)}
      </>
    )
  }
}
