// The one copy of the home's state on this phone: loaded, cached, kept fresh and acted on.
import { useEffect, useState } from 'preact/hooks'
import { api } from './api'
import { codeOf, messageFor } from './errors'
import { isActive, type ActResult, type State } from './types'

export type Snapshot = {
  /** Null until the first state arrives, if none was cached. */
  state: State | null
  /** The last refresh failed, so the state may be out of date. */
  stale: boolean
  /** Why it failed. */
  error: string | null
  toast: { id: number; text: string } | null
}

export type Deps = {
  call(name: string, args: Record<string, unknown>): Promise<unknown>
  load(): Promise<State>
  cache: { load(): State | null; save(state: State): void }
}

const sameCall = (name: string, args: Record<string, unknown>) =>
  JSON.stringify([name, Object.keys(args).sort().map(k => [k, args[k]])])

export function createStore({ call, load, cache }: Deps) {
  let snapshot: Snapshot = { state: cache.load(), stale: false, error: null, toast: null }
  const listeners = new Set<() => void>()
  const running = new Set<string>()
  let asked = 0, answered = 0, toasts = 0

  const set = (change: Partial<Snapshot>) => {
    snapshot = { ...snapshot, ...change }
    listeners.forEach(f => f())
  }

  async function refresh() {
    const n = ++asked
    let change: Partial<Snapshot>, fresh: State | undefined
    try {
      fresh = await load()
      change = { state: fresh, stale: false, error: null }
    } catch (e) {
      change = { stale: true, error: codeOf(e) }
    }
    // A later request has already answered, so this answer is old news.
    if (n < answered) return
    answered = n
    if (fresh) cache.save(fresh)
    set(change)
  }

  const toast = (text: string) => set({ toast: { id: ++toasts, text } })

  async function act(name: string, args: Record<string, unknown> = {}): Promise<ActResult> {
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
      if (!result.ok) toast(messageFor(result.code))
      await refresh()
      return result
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
    markStale: () => set({ stale: true, error: 'OFFLINE' }),
    dismissToast: () => set({ toast: null })
  }
}

const CACHE = 'hc.state.v1'

// Storage can be full or forbidden; the app then just starts without a cached state.
const localCache: Deps['cache'] = {
  load() {
    try { return JSON.parse(localStorage.getItem(CACHE) ?? 'null') } catch { return null }
  },
  save(state) {
    try { localStorage.setItem(CACHE, JSON.stringify(state)) } catch { /* see above */ }
  }
}

const createAppStore = () => createStore({
  call: (name, args) => api.rpc(name, args),
  // get_state is closed to the signed out.
  load: async () => ((await api.userId()) ? api.rpc<State>('get_state') : { me: null }),
  cache: localCache
})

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
    const offAuth = api.onAuthChange(refresh)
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
  // A pending member gets no broadcasts, so asks often to see the owner's answer.
  const every = state?.me?.status === 'pending' ? 5_000 : 30_000

  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void store.refresh() }, every)
    return () => clearInterval(timer)
  }, [store, every])

  useEffect(() => {
    if (syncKey) return api.onChanged(syncKey, () => { void store.refresh() })
  }, [store, syncKey])

  return { ...snapshot, refresh: store.refresh, act: store.act, dismissToast: store.dismissToast }
}
