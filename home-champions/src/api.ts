// The only module that talks to a server: Supabase, or test/dev-server.ts while developing.
import { createClient, isAuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js'
import { AppError, isPaused, toAppError } from './errors'

export type Api = {
  rpc<T = unknown>(name: string, args?: Record<string, unknown>): Promise<T>
  /** Null when signed out. Throws OFFLINE or SERVER_DOWN if the session cannot be checked. */
  userId(): Promise<string | null>
  /** The signed-in user as this phone remembers it: at once, offline too, without checking. */
  storedUserId(): string | null
  /** The email of the signed-in account; null when signed out or anonymous. */
  account(): Promise<string | null>
  /** Keeps the current session if there is one: a new user would lose the membership. */
  signInAnonymously(): Promise<void>
  /** 'confirm': the account is made, and signs in only after its emailed link is clicked. */
  signUp(email: string, password: string): Promise<'in' | 'confirm'>
  /** Sends the confirmation email again. */
  resend(email: string): Promise<void>
  signIn(email: string, password: string): Promise<void>
  /** Calls back with the stored user on every auth event, which may well be the same user. */
  onAuthChange(cb: (userId: string | null) => void): () => void
  /** Calls back when the home changes, and whenever the connection is (re)made. */
  onChanged(syncKey: string, cb: () => void): () => void
}

const TIMEOUT = 15_000
// Where supabase-js keeps the session, named so that storedUserId can read it.
const SESSION = 'hc.auth'

const url: string | undefined = import.meta.env.VITE_SUPABASE_URL
const key: string | undefined = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

// Spelled out, here and nowhere else: a build replaces DEV with false, which drops the dev backend.
const devUrl: string | undefined = import.meta.env.DEV ? import.meta.env.VITE_DEV_API : undefined

export const configured = Boolean(devUrl || (url && key))

// Sign-in failures keep Supabase's own code (invalid_credentials, user_already_exists, ...).
const authError = (e: { message: string; status?: number; code?: string }) => {
  const known = toAppError(e.message, e.status)
  return known.code === 'UNKNOWN' && e.code ? new AppError(e.code) : known
}

function supabaseApi(): Api {
  let made: SupabaseClient | undefined
  // The only links into the app are the confirmation emails, whose tokens are not to be used
  // (email-link.ts), so the client leaves the address alone.
  const client = () => (made ??= createClient(url!, key!, {
    global: { fetch: patientFetch },
    auth: { storageKey: SESSION, flowType: 'implicit', detectSessionInUrl: false }
  }))
  // supabase-js takes a refresh answered with 540 or 402 for a refused session, and signs the phone
  // out for good. A 503 it takes for a server in trouble: it keeps the session and tries again.
  const onPaused = new Set<() => void>()
  async function patientFetch(input: RequestInfo | URL, init?: RequestInit) {
    const answer = await fetch(input, init)
    const { pathname } = new URL(input instanceof Request ? input.url : input)
    if (!pathname.startsWith('/auth/v1/') || !isPaused(answer.status)) return answer
    onPaused.forEach(f => f())
    return new Response(null, { status: 503 })
  }
  const storedUserId = (): string | null => {
    try { return JSON.parse(localStorage.getItem(SESSION) ?? 'null')?.user?.id ?? null } catch { return null }
  }

  const userId = async () => {
    // It tries again for half a minute before giving up. A paused server is worth saying at once.
    let paused!: () => void
    const refused = new Promise<never>((_, reject) => { paused = () => reject(new AppError('SERVER_DOWN')) })
    onPaused.add(paused)
    try {
      const { data, error } = await Promise.race([client().auth.getSession(), refused])
      // An expired session that cannot be renewed for now is not a sign-out.
      if (error && isAuthRetryableFetchError(error)) throw new AppError(error.status ? 'SERVER_DOWN' : 'OFFLINE')
      return data.session?.user.id ?? null
    } finally {
      onPaused.delete(paused)
    }
  }
  const done = ({ error }: { error: Parameters<typeof authError>[0] | null }) => {
    if (error) throw authError(error)
  }

  return {
    async rpc<T>(name: string, args: Record<string, unknown> = {}) {
      // Without this, a call made while the session cannot be renewed goes out as nobody's.
      await userId()
      const { data, error, status } = await client().rpc(name, args).abortSignal(AbortSignal.timeout(TIMEOUT))
      if (error) throw toAppError(error.message, status)
      return data as T
    },
    userId,
    storedUserId,
    async account() {
      const user = (await client().auth.getSession()).data.session?.user
      return user && !user.is_anonymous ? user.email ?? null : null
    },
    async signInAnonymously() {
      if (!(await userId())) done(await client().auth.signInAnonymously())
    },
    async signUp(email, password) {
      const options = { emailRedirectTo: location.origin }
      const { data, error } = await client().auth.signUp({ email, password, options })
      done({ error })
      if (data.session) return 'in'
      // With confirmation on, a taken address is not an error: it is a user with no identities.
      if (data.user?.identities?.length === 0) throw new AppError('user_already_exists')
      return 'confirm'
    },
    resend: async email =>
      done(await client().auth.resend({ type: 'signup', email, options: { emailRedirectTo: location.origin } })),
    signIn: async (email, password) => done(await client().auth.signInWithPassword({ email, password })),
    onAuthChange(cb) {
      // Not the event's session: that is also null when an expired one cannot be renewed offline.
      // Deferred: calling Supabase from inside this callback deadlocks it.
      const { data } = client().auth.onAuthStateChange(() => { setTimeout(() => cb(storedUserId())) })
      return () => data.subscription.unsubscribe()
    },
    onChanged(syncKey, cb) {
      const channel = client().channel(`house:${syncKey}`)
        .on('broadcast', { event: 'changed' }, () => cb())
        .subscribe(status => { if (status === 'SUBSCRIBED') cb() })
      return () => { void client().removeChannel(channel) }
    }
  }
}

function devApi(base: string): Api {
  const STORE = 'hc.devUser'
  const listeners = new Set<(userId: string | null) => void>()
  const user = (): { id: string; anon: boolean; email?: string } | null => JSON.parse(localStorage.getItem(STORE) ?? 'null')
  const become = (id: string, anon: boolean, email?: string) => {
    localStorage.setItem(STORE, JSON.stringify({ id, anon, email }))
    listeners.forEach(cb => cb(id))
  }

  async function post<T>(path: string, body: unknown, headers: Record<string, string> = {}) {
    let res: Response
    try {
      res = await fetch(base + path, {
        method: 'POST', signal: AbortSignal.timeout(TIMEOUT),
        headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body)
      })
    } catch {
      throw new AppError('OFFLINE')
    }
    const json = await res.json()
    if (!res.ok) throw authError({ message: json.message, status: res.status, code: json.code })
    return json as T
  }

  const auth = async (action: 'signUp' | 'signIn' | 'resend', email: string, password?: string) => {
    const { userId } = await post<{ userId?: string }>('/auth', { action, email, password, redirectTo: location.origin })
    if (userId) become(userId, false, email)
    return userId ? 'in' as const : 'confirm' as const
  }

  return {
    async rpc<T>(name: string, args: Record<string, unknown> = {}) {
      const u = user()
      return post<T>(`/rpc/${name}`, args, u ? { 'x-dev-user': u.id, 'x-dev-anon': String(u.anon) } : {})
    },
    userId: async () => user()?.id ?? null,
    storedUserId: () => user()?.id ?? null,
    account: async () => user()?.email ?? null,
    async signInAnonymously() {
      if (!user()) become(crypto.randomUUID(), true)
    },
    signUp: (email, password) => auth('signUp', email, password),
    async resend(email) { await auth('resend', email) },
    async signIn(email, password) { await auth('signIn', email, password) },
    onAuthChange(cb) {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
    onChanged(syncKey, cb) {
      const source = new EventSource(`${base}/events?topic=${encodeURIComponent(`house:${syncKey}`)}`)
      source.onopen = () => cb()
      source.addEventListener('changed', () => cb())
      return () => source.close()
    }
  }
}

export const api: Api = devUrl ? devApi(devUrl) : supabaseApi()
