import '@fontsource-variable/fredoka'
import '@fontsource-variable/rubik'
import './styles.css'
import { render, type ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { api, configured } from './api'
import { Celebration } from './celebrate'
import { pendingCode } from './email'
import { messageFor } from './errors'
import { rememberBought } from './goal'
import { insideApp, leaveOnce } from './inapp'
import { useKeepPush } from './push'
import { Board } from './screens/Board'
import { Champions } from './screens/Champions'
import { waitingCount } from './parents/Approvals'
import { Parents } from './screens/Parents'
import type { Go } from './screens/Hero'
import { Prizes } from './screens/Prizes'
import { Existing } from './screens/Enter'
import { newHome, NewHome } from './screens/NewHome'
import { Welcome } from './screens/Welcome'
import { useAppState } from './state'
import { isActive, type Act, type ActiveState, type OutsideState } from './types'
import { bring, Button, CurrentToast, EmptyState, Toast } from './ui'
import { keepUpToDate } from './update'

// The ids are what notification links put in ?tab= (supabase/functions/send-push/payload.ts).
type Say = (text: string) => void
type Screen = (props: { state: ActiveState; act: Act; go: Go; say: Say }) => ComponentChildren
const TABS: { id: string; label: string; icon: string; Screen: Screen }[] = [
  { id: 'board', label: 'לוח', icon: '📋', Screen: Board },
  { id: 'prizes', label: 'היכל הפרסים', icon: '🎁', Screen: Prizes },
  { id: 'champions', label: 'אלופים', icon: '🏆', Screen: Champions },
  { id: 'parents', label: 'הורים', icon: '🔑', Screen: Parents }
]

const tabInUrl = () => new URLSearchParams(location.search).get('tab')

function useTab() {
  const [tab, setTab] = useState(tabInUrl)
  useEffect(() => {
    const read = () => setTab(tabInUrl())
    addEventListener('popstate', read)
    // A tapped notification, while the app is open (public/sw.js).
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === 'open') go(new URL(e.data.url, location.origin).searchParams.get('tab') ?? 'board')
    }
    navigator.serviceWorker?.addEventListener('message', onMessage)
    return () => {
      removeEventListener('popstate', read)
      navigator.serviceWorker?.removeEventListener('message', onMessage)
    }
  }, [])
  const go: Go = (id, at) => {
    history.replaceState(null, '', `?tab=${id}`)
    setTab(id)
    scrollTo(0, 0)
    // Once the new screen has been drawn.
    if (at) requestAnimationFrame(() => bring(at))
  }
  return [tab, go] as const
}

function Tabs({ state, loaded, act, say }: { state: ActiveState; loaded: number; act: Act; say: Say }) {
  const [tab, go] = useTab()
  const tabs = TABS.filter(t => t.id !== 'parents' || state.me.role === 'parent')
  const current = tabs.find(t => t.id === tab) ?? tabs[0]
  // Shows with the area locked too, so that a parent knows there is a reason to open it.
  const waiting = state.me.role === 'parent' ? waitingCount(state) : 0
  useEffect(() => rememberBought(state), [state])
  return (
    <>
      <main><current.Screen state={state} act={act} go={go} say={say} /></main>
      <nav class="tabs" aria-label="ניווט ראשי">
        {tabs.map(t => (
          <a key={t.id} href={`?tab=${t.id}`} aria-current={t === current ? 'page' : undefined}
            onClick={e => { e.preventDefault(); go(t.id) }}>
            <span class="tab-icon" aria-hidden="true">{t.icon}</span>
            {t.label}
            {t.id === 'parents' && waiting > 0 && (
              <span class="badge"><bdi>{waiting}</bdi><span class="sr-only"> מחכים לכם</span></span>
            )}
          </a>
        ))}
      </nav>
      <Celebration key={state.me.id} state={state} loaded={loaded} />
    </>
  )
}

function Home() {
  const { state, loaded, stale, error, toast, refresh, act, say, dismissToast } = useAppState()
  // Signing in forgets the state for a moment. The welcome screen stays up meanwhile,
  // so that a form keeps what was typed in it.
  const outside = useRef<OutsideState | null>(null)
  if (state) outside.current = isActive(state) ? null : state
  const shown = state ?? outside.current
  const home = state && isActive(state) ? state : null
  useKeepPush(home?.me.id ?? null, home?.vapidPublicKey ?? null, stale)
  const [, setCodeSeen] = useState(false)
  // A username that turned up when another was asked for, until the person has read it.
  const [existing, setExisting] = useState<string | null>(null)
  return (
    <CurrentToast.Provider value={toast}>
      <header class={`top${home ? ' top-home' : ''}`}>
        <h1>{state && isActive(state) ? <bdi>{state.household.name}</bdi> : 'אלופי הבית'}</h1>
      </header>
      {state && stale && (
        <p class="stale">{messageFor(error!)}{state.me !== null && ' מוצג המידע האחרון שנשמר.'}</p>
      )}
      {shown
        ? existing !== null && existing === shown.username
          ? <main><Existing username={existing} onDone={() => setExisting(null)} /></main>
        : isActive(shown)
          ? shown.me.isOwner && newHome.pending()
            ? <main><NewHome code={shown.household.joinCode!} onDone={() => { newHome.done(); setCodeSeen(true) }} /></main>
            : <Tabs state={shown} loaded={loaded} act={act} say={say} />
          : <main><Welcome state={shown} stale={stale} refresh={refresh} onExisting={setExisting} /></main>
        : <main>
            {error
              ? <EmptyState icon="📡" title={messageFor(error)}>
                  <Button onClick={() => { void refresh() }}>לנסות שוב</Button>
                </EmptyState>
              : <EmptyState icon="⏳" title="רק רגע..." />}
          </main>}
      <Toast toast={toast} onDone={dismissToast} />
    </CurrentToast.Provider>
  )
}

function Setup() {
  return (
    <main>
      <EmptyState icon="🔧" title="האפליקציה עוד לא מחוברת לשרת">
        <p>צריך להגדיר את <bdi dir="ltr">VITE_SUPABASE_URL</bdi> ואת <bdi dir="ltr">VITE_SUPABASE_PUBLISHABLE_KEY</bdi> ולבנות מחדש.</p>
        <p>הפרטים בקובץ <bdi dir="ltr">.env.example</bdi>.</p>
      </EmptyState>
    </main>
  )
}

render(configured ? <Home /> : <Setup />, document.getElementById('app')!)

// Behind it is the screen with the same way out, for where nothing comes of this.
// Whoever has gone on from the first screen may be typing, or waiting for a code to be sent.
if (configured && insideApp() === 'android') {
  leaveOnce(() => !api.storedUserId() && !pendingCode() && (history.state?.view ?? 'start') === 'start')
}

// Built apps only: in development it would serve old files.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  keepUpToDate(navigator.serviceWorker, document, () => location.reload())
  navigator.serviceWorker.register('/sw.js').catch(() => { /* the app works without it */ })
}
