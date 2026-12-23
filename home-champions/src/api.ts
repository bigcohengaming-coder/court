// The only module that talks to a server: Supabase, or test/dev-server.ts while developing.
import { createClient, isAuthRetryableFetchError } from '@supabase/supabase-js'
import { AppError, codeOf, isPaused, toAppError } from './errors'

export type Api = {
  rpc<T = unknown>(name: string, args?: Record<string, unknown>): Promise<T>
  /** Null when signed out. Throws OFFLINE or SERVER_DOWN if the session cannot be checked. */
  userId(): Promise<string | null>
  /** The signed-in user as this phone remembers it: at once, offline too, without checking. */
  storedUserId(): string | null
  /** The email of the signed-in account; null when signed out, or for a user who has only a username. */
  account(): Promise<string | null>
  /** Throws USERNAME_TAKEN or BAD_USERNAME if it cannot be had. */
  checkUsername(username: string): Promise<void>
  /** Makes a user with no email, and signs in. Safe to repeat after a lost answer. */
  createUser(username: string, password: string): Promise<void>
  /** 'confirm': the account is made, and signs in only after its emailed link is clicked. */
  signUp(email: string, password: string): Promise<'in' | 'confirm'>
  /** Sends the confirmation email again. */
  resend(email: string): Promise<void>
  /** With a username, or with an email, which only the parent who opened a home has. */
  signIn(login: string, password: string): Promise<void>
  /** For a parent with the area open: a new password for a member of the home. */
  resetPassword(memberId: string, password: string): Promise<void>
  /** On this phone only, and at once, whatever the connection. */
  signOut(): Promise<void>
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

// The address of a user with only a username is made up, by the account function.
const ownEmail = (email?: string) => (email && !email.endsWith('@user.invalid') ? email : null)

type Tokens = { access_token: string; refresh_token: string }

/** What goes through the account function (supabase/functions/account), which answers a refusal
 * with { error: CODE }. */
function usernames(base: string, { headers, token, entrance }: {
  headers: Record<string, string>
  /** The signed-in user's; null when signed out. */
  token(): Promise<string | null>
  /** Called as a sign-in starts. What it returns makes the tokens this phone's session, or throws
   * if whoever was signed in has signed out meanwhile. */
  entrance(): (tokens: Tokens) => Promise<void>
}) {
  async function call<T>(body: object, authorization: Record<string, string> = {}): Promise<T> {
    let status: number, text: string
    try {
      const res = await fetch(`${base}/functions/v1/account`, {
        method: 'POST', signal: AbortSignal.timeout(TIMEOUT),
        headers: { 'content-type': 'application/json', ...headers, ...authorization }, body: JSON.stringify(body)
      })
      status = res.status
      text = await res.text()
    } catch {
      throw new AppError('OFFLINE')
    }
    let answer: (T & { error?: string }) | null = null
    try { answer = JSON.parse(text) } catch { /* a gateway's own page */ }
    if (status !== 200 || !answer || answer.error) throw toAppError(answer?.error ?? '', status)
    return answer
  }
  const signIn = async (username: string, password: string) => {
    const enter = entrance()
    await enter(await call<Tokens>({ action: 'sign_in', username, password }))
  }

  return {
    signIn,
    async checkUsername(username: string) { await call({ action: 'check', username }) },
    async createUser(username: string, password: string) {
      let taken = false
      try {
        await call({ action: 'create', username, password })
      } catch (e) {
        // Perhaps by an earlier try, whose answer was lost: then the password fits.
        if (codeOf(e) !== 'USERNAME_TAKEN') throw e
        taken = true
      }
      try {
        await signIn(username, password)
      } catch (e) {
        throw taken && codeOf(e) === 'invalid_credentials' ? new AppError('USERNAME_TAKEN') : e
      }
    },
    async resetPassword(memberId: string, password: string) {
      const mine = await token()
      if (!mine) throw new AppError('NOT_ALLOWED')
      await call({ action: 'reset_password', memberId, password }, { authorization: `Bearer ${mine}` })
    }
  }
}

/** Where a client keeps its session: on the phone, until that session is signed out. From then on
 * the client has only a copy of its own, and can neither read nor touch who signs in next. */
function sessionStore() {
  let own: Map<string, string> | null = null
  const phone = () => { try { return localStorage } catch { return null } }
  // With no storage to be had the session lasts until the app is closed.
  if (!phone()) own = new Map()
  return {
    getItem: (k: string) => own ? own.get(k) ?? null : localStorage.getItem(k),
    setItem(k: string, v: string) { own ? own.set(k, v) : localStorage.setItem(k, v) },
    removeItem(k: string) { own ? own.delete(k) : localStorage.removeItem(k) },
    /** Takes the session off the phone. */
    detach() {
      if (own) return
      const session = localStorage.getItem(SESSION)
      own = new Map(session === null ? [] : [[SESSION, session]])
      localStorage.removeItem(SESSION)
    }
  }
}

function supabaseApi(): Api {
  const listeners = new Set<(userId: string | null) => void>()
  // The only links into the app are the confirmation emails, whose tokens are not to be used
  // (email-link.ts), so the client leaves the address alone.
  function connect() {
    const storage = sessionStore()
    const supabase = createClient(url!, key!, {
      global: { fetch: patientFetch },
      auth: { storage, storageKey: SESSION, flowType: 'implicit', detectSessionInUrl: false }
    })
    // Not the event's session: that is also null when an expired one cannot be renewed offline.
    // Deferred: calling Supabase from inside this callback deadlocks it.
    supabase.auth.onAuthStateChange(() => { setTimeout(tell) })
    let end!: () => void
    // Rejects once the session is signed out, for the calls that still wait for it.
    const ended = new Promise<never>((_, reject) => { end = () => reject(new AppError('OFFLINE')) })
    ended.catch(() => {})
    return { supabase, storage, ended, end }
  }
  /** One for each session: signing out replaces it. */
  let current: ReturnType<typeof connect> | undefined
  const connection = () => (current ??= connect())
  const client = () => connection().supabase
  const tell = () => listeners.forEach(cb => cb(storedUserId()))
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

  const userId = async (supabase = client()) => {
    // It tries again for half a minute before giving up. A paused server is worth saying at once.
    let paused!: () => void
    const refused = new Promise<never>((_, reject) => { paused = () => reject(new AppError('SERVER_DOWN')) })
    onPaused.add(paused)
    try {
      const { data, error } = await Promise.race([supabase.auth.getSession(), refused])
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

  const { signIn, ...byUsername } = usernames(url!, {
    headers: { apikey: key! },
    async token() {
      const supabase = client()
      await userId(supabase)
      return (await supabase.auth.getSession()).data.session?.access_token ?? null
    },
    entrance() {
      const at = connection()
      return async tokens => {
        if (at !== current) throw new AppError('OFFLINE')
        done(await at.supabase.auth.setSession(tokens))
      }
    }
  })

  return {
    ...byUsername,
    async rpc<T>(name: string, args: Record<string, unknown> = {}) {
      // Kept throughout, so that what was asked by one user is never sent as the next.
      const { supabase, ended } = connection()
      const answer = async () => {
        // Without this, a call made while the session cannot be renewed goes out as nobody's.
        await userId(supabase)
        return supabase.rpc(name, args).abortSignal(AbortSignal.timeout(TIMEOUT))
      }
      const { data, error, status } = await Promise.race([answer(), ended])
      if (error) throw toAppError(error.message, status)
      return data as T
    },
    userId: () => userId(),
    storedUserId,
    async account() {
      return ownEmail((await client().auth.getSession()).data.session?.user.email)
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
    signIn: async (login, password) => login.includes('@')
      ? done(await client().auth.signInWithPassword({ email: login.trim(), password }))
      : signIn(login, password),
    // supabase-js would first renew an expired session, for as long as that takes. So it is taken off
    // the phone here, and the old client ends it on the server with its own copy, whenever it can.
    async signOut() {
      const { supabase, storage, end } = connection()
      storage.detach()
      current = undefined
      end()
      tell()
      void supabase.auth.signOut({ scope: 'local' }).catch(() => {}).then(() => supabase.auth.dispose())
    },
    onAuthChange(cb) {
      listeners.add(cb)
      client()
      return () => { listeners.delete(cb) }
    },
    onChanged(syncKey, cb) {
      const supabase = client()
      const channel = supabase.channel(`house:${syncKey}`)
        .on('broadcast', { event: 'changed' }, () => cb())
        .subscribe(status => { if (status === 'SUBSCRIBED') cb() })
      return () => { void supabase.removeChannel(channel) }
    }
  }
}

function devApi(base: string): Api {
  const STORE = 'hc.devUser'
  const listeners = new Set<(userId: string | null) => void>()
  // The dev server names a session by the user's id, and what follows it after a new password.
  const user = (): { id: string; session?: string; email?: string } | null => JSON.parse(localStorage.getItem(STORE) ?? 'null')
  const become = (session: string, email: string) => {
    const [id] = session.split('.')
    localStorage.setItem(STORE, JSON.stringify({ id, session, email }))
    listeners.forEach(cb => cb(id))
  }
  const sessionNow = () => { const u = user(); return u && (u.session ?? u.id) }
  function leave() {
    localStorage.removeItem(STORE)
    listeners.forEach(cb => cb(null))
  }

  async function post<T>(path: string, body: unknown, headers: Record<string, string> = {}, onEnded = () => {}) {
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
    if (res.status === 401) onEnded()
    if (!res.ok) throw authError({ message: json.message, status: res.status, code: json.code })
    return json as T
  }

  const auth = async (action: 'signUp' | 'signIn' | 'resend', email: string, password?: string) => {
    const { userId } = await post<{ userId?: string }>('/auth', { action, email, password, redirectTo: location.origin })
    if (userId) become(userId, email)
    return userId ? 'in' as const : 'confirm' as const
  }

  // The dev server's tokens: `dev-` and the session, and the address.
  const { signIn, ...byUsername } = usernames(base, {
    headers: {},
    async token() {
      const session = sessionNow()
      return session && `dev-${session}`
    },
    entrance() {
      const before = sessionNow()
      return async tokens => {
        if (sessionNow() !== before) throw new AppError('OFFLINE')
        become(tokens.access_token.replace('dev-', ''), tokens.refresh_token)
      }
    }
  })

  return {
    ...byUsername,
    async rpc<T>(name: string, args: Record<string, unknown> = {}) {
      const session = sessionNow()
      return post<T>(`/rpc/${name}`, args, session ? { 'x-dev-user': session } : {}, () => {
        // As when Supabase will not renew a session that has ended.
        if (session === sessionNow()) leave()
      })
    },
    userId: async () => user()?.id ?? null,
    storedUserId: () => user()?.id ?? null,
    account: async () => ownEmail(user()?.email),
    signUp: (email, password) => auth('signUp', email, password),
    async resend(email) { await auth('resend', email) },
    async signIn(login, password) {
      if (login.includes('@')) await auth('signIn', login.trim(), password)
      else await signIn(login, password)
    },
    async signOut() { leave() },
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
