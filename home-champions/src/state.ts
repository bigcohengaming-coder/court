// The one copy of the home's state on this phone: loaded, cached, kept fresh and acted on.
import { useEffect, useState } from 'preact/hooks'
import { api, type Api } from './api'
import { codeOf, messageFor } from './errors'
import { saveAgain } from './push'
import { isActive, type Act, type ActResult, type State } from './types'

export type Snapshot = {
  /** Null until the first state arrives, if none was cached. */
  state: State | null
  /** How many states have come from the server since the app was opened. While it is 0, the state is
   * the one that was cached. */
  loaded: number
  /** The last refresh failed, so the state may be out of date. */
  stale: boolean
  /** Why it failed. */
  error: string | null
  toast: { id: number; text: string } | null
}

/** A cached state, tagged with the user it was loaded for. */
export type CacheEntry = { user: string; state: State }

export type Deps = {
  call(name: string, args: Record<string, unknown>): Promise<unknown>
  load(): Promise<State>
  /** Who is signed in on this phone, known without asking the server. */
  user(): string | null
  cache: { load(): CacheEntry | null; save(entry: CacheEntry): void; clear(): void }
}

/** Notes when a countdown arrived, so that only the time since is counted. Cached with the state. */
const stamped = (s: State): State =>
  isActive(s) && s.me.parentSecondsLeft != null ? { ...s, me: { ...s.me, receivedAt: Date.now() } } : s

const sameCall = (name: string, args: Record<string, unknown>) =>
  JSON.stringify([name, Object.keys(args).sort().map(k => [k, args[k]])])

export function createStore({ call, load, user, cache }: Deps) {
  let owner = user()
  const cached = cache.load()
  let snapshot: Snapshot = {
    state: cached && cached.user === owner ? cached.state : null, loaded: 0, stale: false, error: null, toast: null
  }
  const listeners = new Set<() => void>()
  const running = new Set<string>()
  let asked = 0, answered = 0, toasts = 0

  const set = (change: Partial<Snapshot>) => {
    snapshot = { ...snapshot, ...change }
    listeners.forEach(f => f())
  }

  /** True if what it loaded is now showing. */
  async function refresh(): Promise<boolean> {
    const n = ++asked, by = owner
    let change: Partial<Snapshot>, fresh: State | undefined
    try {
      fresh = stamped(await load())
      change = { state: fresh, loaded: snapshot.loaded + 1, stale: false, error: null }
    } catch (e) {
      change = { stale: true, error: codeOf(e) }
    }
    // A later request has already answered, or the user has changed, so this answer is old news.
    if (n < answered) return false
    answered = n
    if (fresh && by) cache.save({ user: by, state: fresh })
    set(change)
    return fresh !== undefined
  }

  /** Forgets all that was loaded, and whatever is still on its way. */
  function reset() {
    cache.clear()
    answered = ++asked
    // "No home" is nobody's secret, and clearing it would throw away a form that is being filled in.
    set({ state: snapshot.state?.me === null ? { me: null } : null, stale: false, error: null })
  }

  /** For every auth event: one that leaves the same user signed in changes nothing. */
  function userChanged(id: string | null) {
    if (id === owner) return
    const someoneLeft = owner !== null
    owner = id
    if (someoneLeft) reset()
    void refresh()
  }

  const toast = (text: string) => set({ toast: { id: ++toasts, text } })

  async function act(name: string, args: Record<string, unknown> = {}, { quiet = false }: Parameters<Act>[2] = {}): Promise<ActResult> {
    const key = sameCall(name, args)
    if (running.has(key)) return { ok: false, code: 'BUSY' }
    running.add(key)
    try {
      let result: ActResult
      try {
        const value = await call(name, args)
        const refused = value as { ok?: boolean; reason?: string } | null
        result = refused?.ok === false ? { ok: false, code: refused.reason ?? 'UNKNOWN' } : { ok: true, value }
      } catch (e) {
        result = { ok: false, code: codeOf(e) }
      }
      if (!result.ok && !(typeof quiet === 'function' ? quiet(result.code) : quiet)) toast(messageFor(result.code))
      const seen = await refresh()
      return result.ok || !seen ? result : { ...result, seen }
    } finally {
      running.delete(key)
    }
  }

  return {
    get: () => snapshot,
    subscribe(f: () => void) {
      listeners.add(f)
      return () => { listeners.delete(f) }
    },
    refresh,
    act,
    /** Tells the person something, for a moment. */
    say: toast,
    reset,
    userChanged,
    markStale: () => set({ stale: true, error: 'OFFLINE' }),
    dismissToast: () => set({ toast: null })
  }
}

const CACHE = 'hc.state.v3'

// Storage can be full or forbidden; the app then just starts without a cached state.
const localCache: Deps['cache'] = {
  load() {
    try { return JSON.parse(localStorage.getItem(CACHE) ?? 'null') } catch { return null }
  },
  save(entry) {
    try { localStorage.setItem(CACHE, JSON.stringify(entry)) } catch { /* see above */ }
  },
  clear() {
    try { localStorage.removeItem(CACHE) } catch { /* see above */ }
  }
}

/** `p_own`: the caller's username, when the password is their own. */
async function resetPassword({ p_member_id, p_password, p_own }: Record<string, unknown>) {
  const user = api.storedUserId()
  // Whoever signs out meanwhile stays out, whoever comes next.
  const left = () => api.storedUserId() !== user
  await api.resetPassword(p_member_id as string, p_password as string)
  if (!p_own || left()) return
  // The server has signed them out everywhere, here too. If this fails the password is set all the
  // same, and is asked for once the phone finds out.
  await api.signIn(p_own as string, p_password as string).catch(() => {})
  if (!left()) saveAgain()
}

export const createAppStore = () => createStore({
  // The one action that is not in the database. Named and called like the rest, so that a locked
  // area, a toast and a refresh go the same way.
  call: (name, args) => name === 'reset_password' ? resetPassword(args) : api.rpc(name, args),
  // get_state is closed to the signed out.
  load: async () => ((await api.userId()) ? api.rpc<State>('get_state') : { me: null }),
  user: () => api.storedUserId(),
  cache: localCache
})

/** Tells the store who is signed in, from now on. */
export function followUser(store: Pick<ReturnType<typeof createStore>, 'userChanged'>, auth: Pick<Api, 'onAuthChange' | 'storedUserId'>) {
  const off = auth.onAuthChange(store.userChanged)
  // Somebody can have come in before this, from another tab, and the event is gone. Without knowing
  // who, the store would take their sign-out for no change, and go on showing their home.
  store.userChanged(auth.storedUserId())
  return off
}

/** Call once, at the top of the app. */
export function useAppState() {
  const [store] = useState(createAppStore)
  const [snapshot, setSnapshot] = useState(store.get)

  useEffect(() => {
    const unsubscribe = store.subscribe(() => setSnapshot(store.get()))
    const refresh = () => { void store.refresh() }
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    addEventListener('focus', refresh)
    addEventListener('online', refresh)
    addEventListener('offline', store.markStale)
    document.addEventListener('visibilitychange', onVisible)
    const offAuth = followUser(store, api)
    refresh()
    return () => {
      unsubscribe()
      offAuth()
      removeEventListener('focus', refresh)
      removeEventListener('online', refresh)
      removeEventListener('offline', store.markStale)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [store])

  const { state } = snapshot
  const syncKey = state && isActive(state) ? state.household.syncKey : null
  // Often while the last refresh failed, and for a pending member, who gets no broadcasts.
  const every = snapshot.stale || state?.me?.status === 'pending' ? 5_000 : 30_000

  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void store.refresh() }, every)
    return () => clearInterval(timer)
  }, [store, every])

  useEffect(() => {
    if (syncKey) return api.onChanged(syncKey, () => { void store.refresh() })
  }, [store, syncKey])

  return { ...snapshot, refresh: store.refresh, act: store.act, say: store.say, dismissToast: store.dismissToast }
}
