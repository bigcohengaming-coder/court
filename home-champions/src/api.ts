// The only module that talks to a server: Supabase, or test/dev-server.ts while developing.
import { createClient, isAuthRetryableFetchError } from '@supabase/supabase-js'
import { accountOf, forgetCode, notEntered, notSent, type EmailAccount, type User } from './email'
import { AppError, isPaused, toAppError } from './errors'
import { checkGoogle, noteTrip, readArrival, type Arrival, type GoogleReturn } from './google'
import type { State } from './types'
import { cleanUsername } from './username'

export type Api = {
  rpc<T = unknown>(name: string, args?: Record<string, unknown>): Promise<T>
  /** Null when signed out. Throws OFFLINE or SERVER_DOWN if the session cannot be checked. */
  userId(): Promise<string | null>
  /** The signed-in user as this phone remembers it: at once, offline too, without checking. */
  storedUserId(): string | null
  /** Whoever is signed in with a confirmed email, with an account or before it: at once, offline too.
   * Null for anyone else. */
  account(): Promise<EmailAccount | null>
  /** Sends a code to that address, whether it has a user or not. Throws BAD_EMAIL, TOO_MANY,
   * MAIL_DOWN, OFFLINE or SERVER_DOWN. After the last two it may have been sent all the same. */
  sendCode(email: string): Promise<void>
  /** Signs in whoever the address belongs to, as a new user if there is none. Throws BAD_CODE,
   * TOO_MANY, OFFLINE or SERVER_DOWN. After the last two the code may have been used up. */
  enterCode(email: string, code: string): Promise<void>
  /** Leaves the page for Google's. Throws OFFLINE, SERVER_DOWN or GOOGLE_OFF, still here, if there
   * is no way there. */
  signInWithGoogle(): Promise<void>
  /** How the trip to Google ended that this page was opened by. Told once: null after that, and if
   * there was none, or if somebody signed in or out meanwhile, who then stays as they are. */
  googleReturn(): Promise<GoogleReturn | null>
  /** Throws USERNAME_TAKEN or BAD_USERNAME if it cannot be had. */
  checkUsername(username: string): Promise<void>
  /** Makes the account of that user, whose email is confirmed. Safe to repeat after a lost answer.
   * Throws BAD_STATE, with no password touched, if they have one already with another username, or if
   * somebody else is signed in on the phone by now. */
  createAccount(user: string, username: string, name: string, password: string): Promise<void>
  /** The username that was last signed in on this phone. */
  lastUsername(): string | null
  signIn(username: string, password: string): Promise<void>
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
/** A photo takes a while where the connection is weak. */
const timeoutOf = (rpc: string) => rpc === 'submit_with_photo' || rpc === 'get_photo' ? 60_000 : TIMEOUT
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

// Read before anything is rendered.
const arrival = typeof location === 'undefined' ? null : readArrival()

/** Stops where the form that was filled in would change the account that is there already. */
function keepAccount({ username }: State, typed: string) {
  if (username && username !== cleanUsername(typed)) throw new AppError('BAD_STATE')
}

const LAST = 'hc.username'
/** Notes the username whenever the server says it, however the person signed in. */
const remembering = (api: Omit<Api, 'lastUsername'>): Api => ({
  ...api,
  async rpc<T>(name: string, args?: Record<string, unknown>) {
    const value = await api.rpc<T>(name, args)
    const username = name === 'get_state' && (value as { username?: string | null } | null)?.username
    if (username) try { localStorage.setItem(LAST, username) } catch { /* then it is typed again */ }
    return value
  },
  async enterCode(email, code) {
    await api.enterCode(email, code)
    forgetCode()
  },
  signOut() {
    forgetCode()
    return api.signOut()
  },
  lastUsername: () => { try { return localStorage.getItem(LAST) } catch { return null } }
})

/** The outcome, for the first who asks. */
const once = <T>(outcome: Promise<T>) => {
  let told = false
  return async () => {
    if (told) return null
    told = true
    return outcome
  }
}

/** Whoever is in by Google waits for no code by email. Before the first screen, which would open on it. */
function landed(outcome: GoogleReturn) {
  if (outcome === 'ok') forgetCode()
  return outcome
}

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

  return {
    async signIn(username: string, password: string) {
      const enter = entrance()
      await enter(await call<Tokens>({ action: 'sign_in', username, password }))
    },
    async checkUsername(username: string) { await call({ action: 'check', username }) },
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
  let admits = (_user: string): boolean => true
  const phone = () => { try { return localStorage } catch { return null } }
  // With no storage to be had the session lasts until the app is closed.
  const homeless = !phone()
  if (homeless) own = new Map()
  return {
    getItem: (k: string) => own ? own.get(k) ?? null : localStorage.getItem(k),
    setItem(k: string, v: string) {
      // Asked at the last moment, so that nobody can sign in in between.
      if (!own && k === SESSION && !admits(JSON.parse(v).user?.id)) own = new Map()
      own ? own.set(k, v) : localStorage.setItem(k, v)
    },
    removeItem(k: string) { own ? own.delete(k) : localStorage.removeItem(k) },
    /** Which users' sessions may be put on the phone. Another's stays with the client. */
    admit(which: (user: string) => boolean) { admits = which },
    detached: () => own !== null && !homeless,
    /** Leaves the phone as it is, with whatever session is there. */
    letGo() { own ??= new Map() },
    /** Takes the session off the phone. */
    detach() {
      if (own) return
      const session = localStorage.getItem(SESSION)
      own = new Map(session === null ? [] : [[SESSION, session]])
      localStorage.removeItem(SESSION)
    }
  }
}

function supabaseApi(): Omit<Api, 'lastUsername'> {
  const listeners = new Set<(userId: string | null) => void>()
  function connect() {
    const storage = sessionStore()
    const supabase = createClient(url!, key!, {
      global: { fetch: patientFetch },
      // The client leaves the address alone: src/google.ts knows which returns were asked for here.
      auth: { storage, storageKey: SESSION, flowType: 'pkce', detectSessionInUrl: false }
    })
    // Not the event's session: that is also null when an expired one cannot be renewed offline.
    // Deferred: calling Supabase from inside this callback deadlocks it.
    supabase.auth.onAuthStateChange(() => { setTimeout(tell) })
    let end!: () => void
    // Rejects once the session is signed out, for the calls that still wait for it.
    const ended = new Promise<never>((_, reject) => { end = () => reject(new AppError('OFFLINE')) })
    ended.catch(() => {})
    // `arriving`: whoever comes from Google may be about to be signed in.
    return { supabase, storage, ended, end, arriving: Promise.resolve() as Promise<unknown> }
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
    const { pathname } = new URL(input instanceof Request ? input.url : input)
    // Given up for good: a code that is taken later than that signs nobody in.
    const signal = pathname === '/auth/v1/verify' ? AbortSignal.timeout(TIMEOUT) : init?.signal
    const answer = await fetch(input, { ...init, signal })
    if (!pathname.startsWith('/auth/v1/') || !isPaused(answer.status)) return answer
    onPaused.forEach(f => f())
    return new Response(null, { status: 503 })
  }
  const storedUser = () => {
    try { return JSON.parse(localStorage.getItem(SESSION) ?? 'null')?.user ?? null } catch { return null }
  }
  const storedUserId = (): string | null => storedUser()?.id ?? null

  const sessionOf = async (at: ReturnType<typeof connect>) => {
    await at.arriving
    if (at !== current) throw new AppError('OFFLINE')
    const { supabase } = at
    // It tries again for half a minute before giving up. A paused server is worth saying at once.
    let paused!: () => void
    const refused = new Promise<never>((_, reject) => { paused = () => reject(new AppError('SERVER_DOWN')) })
    onPaused.add(paused)
    try {
      const { data, error } = await Promise.race([supabase.auth.getSession(), refused])
      // An expired session that cannot be renewed for now is not a sign-out.
      if (error && isAuthRetryableFetchError(error)) throw new AppError(error.status ? 'SERVER_DOWN' : 'OFFLINE')
      return data.session
    } finally {
      onPaused.delete(paused)
    }
  }
  const userId = async (at = connection()) => (await sessionOf(at))?.user.id ?? null
  const done = ({ error }: { error: Parameters<typeof authError>[0] | null }) => {
    if (error) throw authError(error)
  }

  /** Parts with a session: its client ends it on the server, whenever it can. */
  function leave(at: ReturnType<typeof connect>) {
    at.storage.detach()
    if (at === current) current = undefined
    at.end()
    tell()
    void at.supabase.auth.signOut({ scope: 'local' }).catch(() => {}).then(() => at.supabase.auth.dispose())
  }

  /** `token`: whose call it is, if not that of whoever is signed in when it goes out. */
  async function rpcAt<T>(at: ReturnType<typeof connect>, name: string, args: Record<string, unknown> = {}, token?: string) {
    const answer = async () => {
      // Without this, a call made while the session cannot be renewed goes out as nobody's.
      if (!token) await userId(at)
      const call = at.supabase.rpc(name, args).abortSignal(AbortSignal.timeout(timeoutOf(name)))
      return token ? call.setHeader('Authorization', `Bearer ${token}`) : call
    }
    const { data, error, status } = await Promise.race([answer(), at.ended])
    if (error) throw toAppError(error.message, status)
    return data as T
  }

  /** A call to Supabase Auth outside the client. `token`: whose it is, if anybody's. Throws under
   * Supabase's own code. */
  async function auth(method: string, path: string, body: object, token?: string) {
    const answer = await patientFetch(`${url}/auth/v1/${path}`, {
      method, signal: AbortSignal.timeout(TIMEOUT), body: JSON.stringify(body),
      headers: { apikey: key!, 'content-type': 'application/json', ...token && { authorization: `Bearer ${token}` } }
    }).catch(() => { throw new AppError('OFFLINE') })
    if (answer.ok) return
    const said = await answer.json().catch(() => ({}))
    // Which of the two it is depends on the version of the API.
    const code = [said.error_code, said.code].find(c => typeof c === 'string')
    throw authError({ message: said.msg ?? '', status: answer.status, code })
  }

  /** `same_password`: it was set by an earlier try, whose answer was lost. */
  const setPassword = (token: string, password: string) =>
    auth('PUT', 'user', { password }, token).catch(e => { if (e.code !== 'same_password') throw e })

  /** False when it is too late for this phone: the session that was just begun then ends with its client. */
  function stays(at: ReturnType<typeof connect>) {
    if (at === current && !at.storage.detached()) return true
    leave(at)
    return false
  }

  /** Signs in whoever comes from Google, unless somebody else has signed in or out since they went. */
  function land({ trip, ...came }: Arrival): Promise<GoogleReturn | null> {
    const unchanged = () => storedUserId() === trip.user
    if (!unchanged()) return Promise.resolve(null)
    if (came.code === null) return Promise.resolve(came.outcome)
    const at = connection()
    at.storage.admit(user => unchanged() || storedUserId() === user)
    const landing = at.supabase.auth.exchangeCodeForSession(came.code, { flowId: trip.flow })
      .then(({ error }) => error ? 'failed' as const : 'ok' as const, () => 'failed' as const)
      .then(outcome => {
        at.storage.admit(() => true)
        return stays(at) ? landed(outcome) : null
      })
    const outcome = new Promise<GoogleReturn | null>(resolve => {
      const timer = setTimeout(() => {
        // Somebody signed in meanwhile, and stays.
        if (!unchanged()) return resolve(null)
        // Said to have failed, so it may not succeed later. The phone goes on with another client.
        at.storage.letGo()
        if (at === current) current = undefined
        resolve('failed')
      }, TIMEOUT)
      void landing.then(result => {
        clearTimeout(timer)
        resolve(result)
      })
    })
    at.arriving = outcome
    return outcome
  }
  const googleReturn = once(arrival ? land(arrival) : Promise.resolve(null))

  const byUsername = usernames(url!, {
    headers: { apikey: key! },
    async token() {
      await connection().arriving
      const { supabase } = connection()
      await userId()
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
    // One connection throughout, so that what was asked by one user is never sent as the next.
    rpc: (name, args) => rpcAt(connection(), name, args),
    async userId() {
      await connection().arriving
      return userId()
    },
    storedUserId,
    async account() {
      await connection().arriving
      return accountOf(storedUser())
    },
    googleReturn,
    async signInWithGoogle() {
      await checkGoogle(url!, { apikey: key! }, TIMEOUT)
      const user = storedUserId()
      const { data, error } = await client().auth.signInWithOAuth({
        provider: 'google',
        // Asks which account each time: a phone may be shared, and Google remembers the last one.
        options: { redirectTo: location.origin, queryParams: { prompt: 'select_account' }, skipBrowserRedirect: true }
      })
      if (error) throw authError(error)
      noteTrip(data.flowId!, user)
      location.assign(data.url)
    },
    // Not with signInWithOtp: it would tie the code to a secret that stays here, as Google's is, and
    // leave the secret on the phone.
    sendCode: email => auth('POST', 'otp', { email, data: {}, create_user: true }).catch(notSent),
    async enterCode(email, token) {
      await connection().arriving
      const at = connection(), before = storedUserId()
      // Whoever signs in meanwhile, in another tab, stays.
      at.storage.admit(user => [before, user].includes(storedUserId()))
      const { error } = await at.supabase.auth.verifyOtp({ email, token, type: 'email' })
      at.storage.admit(() => true)
      if (error) notEntered(authError(error))
      if (!stays(at)) throw new AppError('OFFLINE')
    },
    async createAccount(user, username, name, password) {
      const at = connection()
      /** That user's, as long as the phone is theirs. Each call goes out with it, and not with whatever
       * session supabase-js finds a moment later: updateUser would set the password of its user. */
      const token = async () => {
        const session = await sessionOf(at)
        if (at !== current) throw new AppError('OFFLINE')
        if (!session) throw new AppError('NOT_ALLOWED')
        if (session.user.id !== user) throw new AppError('BAD_STATE')
        return session.access_token
      }
      const make = async () => {
        keepAccount(await rpcAt<State>(at, 'get_state', {}, await token()), username)
        // The password first, so that no account is ever without one.
        await setPassword(await token(), password)
        await rpcAt(at, 'create_account', { p_username: username, p_name: name }, await token())
      }
      await Promise.race([make(), at.ended])
    },
    // supabase-js would first renew an expired session, for as long as that takes. So it is taken off
    // the phone here, and the old client ends it with its own copy.
    async signOut() { leave(connection()) },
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

function devApi(base: string): Omit<Api, 'lastUsername'> {
  const STORE = 'hc.devUser'
  const listeners = new Set<(userId: string | null) => void>()
  // The dev server names a session by the user's id, and what follows it after a new password.
  const user = (): { id: string; session?: string; user?: User } | null => JSON.parse(localStorage.getItem(STORE) ?? 'null')
  const become = (token: string, user: User) => {
    const session = token.replace('dev-', '')
    const [id] = session.split('.')
    localStorage.setItem(STORE, JSON.stringify({ id, session, user }))
    listeners.forEach(cb => cb(id))
  }
  const sessionNow = () => { const u = user(); return u && (u.session ?? u.id) }
  /** Called as a sign-in starts: what it returns ends it, unless somebody else came or left meanwhile. */
  function entrance() {
    const before = sessionNow()
    return (token: string, user: User) => {
      if (sessionNow() !== before) throw new AppError('OFFLINE')
      become(token, user)
    }
  }
  function leave() {
    localStorage.removeItem(STORE)
    listeners.forEach(cb => cb(null))
  }

  async function post<T>(path: string, body: unknown, headers: Record<string, string> = {}, onEnded = () => {}, timeout = TIMEOUT) {
    let res: Response
    try {
      res = await fetch(base + path, {
        method: 'POST', signal: AbortSignal.timeout(timeout),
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

  // As supabase-js does it (PKCE): the code from Google works only with the secret that stayed here.
  const SECRET = 'hc.dev-verifier.'
  const random = () => crypto.randomUUID() + crypto.randomUUID()
  async function land({ trip, ...came }: Arrival): Promise<GoogleReturn | null> {
    const unchanged = () => (user()?.id ?? null) === trip.user
    if (!unchanged()) return null
    if (came.code === null) return came.outcome
    try {
      const code_verifier = localStorage.getItem(SECRET + trip.flow)
      localStorage.removeItem(SECRET + trip.flow)
      const got = await post<{ access_token: string; user: User }>(
        '/auth/v1/token?grant_type=pkce', { auth_code: came.code, code_verifier })
      if (!unchanged()) return null
      become(got.access_token, got.user)
      return landed('ok')
    } catch {
      return 'failed'
    }
  }
  const landing = arrival ? land(arrival) : Promise.resolve(null)
  const asUser = () => {
    const session = sessionNow()
    return session ? { 'x-dev-user': session } : undefined
  }

  // The dev server's tokens: `dev-` and the session, and the user.
  const byUsername = usernames(base, {
    headers: {},
    async token() {
      const session = sessionNow()
      return session && `dev-${session}`
    },
    entrance() {
      const enter = entrance()
      return async tokens => enter(tokens.access_token, JSON.parse(tokens.refresh_token))
    }
  })

  async function rpc<T>(name: string, args: Record<string, unknown> = {}) {
    const session = sessionNow()
    return post<T>(`/rpc/${name}`, args, asUser(), () => {
      // As when Supabase will not renew a session that has ended.
      if (session === sessionNow()) leave()
    }, timeoutOf(name))
  }

  return {
    ...byUsername,
    rpc,
    async userId() {
      await landing
      return user()?.id ?? null
    },
    storedUserId: () => user()?.id ?? null,
    async account() {
      await landing
      return accountOf(user()?.user)
    },
    googleReturn: once(landing),
    async signInWithGoogle() {
      await checkGoogle(base, {}, TIMEOUT)
      const flow = crypto.randomUUID(), secret = random()
      localStorage.setItem(SECRET + flow, secret)
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)))
      const code_challenge = btoa(String.fromCharCode(...hash)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
      noteTrip(flow, user()?.id ?? null)
      location.assign(`${base}/auth/v1/authorize?${new URLSearchParams({
        provider: 'google', redirect_to: location.origin, code_challenge, code_challenge_method: 's256', prompt: 'select_account' })}`)
    },
    async sendCode(email) { await post('/auth/v1/otp', { email, create_user: true }).catch(notSent) },
    async enterCode(email, token) {
      const enter = entrance()
      const got = await post<{ access_token: string; user: User }>('/auth/v1/verify', { email, token, type: 'email' }).catch(notEntered)
      enter(got.access_token, got.user)
    },
    async createAccount(who, username, name, password) {
      const session = sessionNow()
      if (!session) throw new AppError('NOT_ALLOWED')
      const still = () => {
        if (user()?.id !== who) throw new AppError(user() ? 'BAD_STATE' : 'OFFLINE')
        if (session !== sessionNow()) throw new AppError('OFFLINE')
      }
      still()
      const state = await rpc<State>('get_state')
      still()
      keepAccount(state, username)
      await post('/auth/v1/user', { password }, asUser()).catch(e => { if (e.code !== 'same_password') throw e })
      still()
      await rpc('create_account', { p_username: username, p_name: name })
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

export const api: Api = remembering(devUrl ? devApi(devUrl) : supabaseApi())
