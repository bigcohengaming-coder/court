// Going to Google and coming back, and making the account, with the real supabase-js.
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const HOME = 'https://home.example'
let server: Server
let requests: { path: string; token: string; body: any }[] = []
/** What a path is answered with, in place of the good answer: a status with a code, or nothing. */
let trouble: Record<string, { status: number; code?: string; message?: string } | 'lost'> = {}
/** The path whose answers wait in `held`. */
let holding = ''
let held: (() => void)[] = []
/** The challenges of the trips under way. Supabase gives each its own code; here that is its number. */
let challenges: string[] = []
/** The username of whoever asks for their state. Null before there is an account. */
let has: string | null = null

const phone = new Map<string, string>()
/** Where the page has gone. */
let gone: string[] = []

const now = () => Math.floor(Date.now() / 1000)
const token = (user: string) => {
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: user, exp: 4102444800 })}.c2ln`
}
const session = (id: string, providers = ['google'], user_metadata: object = { full_name: 'נועה כהן', name: 'נועה כהן' }) => ({
  access_token: token(id), refresh_token: `refresh-${id}`, token_type: 'bearer', expires_in: 3600, expires_at: now() + 3600,
  user: { id, aud: 'authenticated', email: `${id}@example.com`, app_metadata: { providers }, user_metadata, created_at: '2026-01-01' }
})

async function answer(req: IncomingMessage, res: ServerResponse) {
  let text = ''
  for await (const part of req) text += part
  const body = text ? JSON.parse(text) : null
  const { pathname: path } = new URL(req.url!, 'http://x')
  requests.push({ path, token: (req.headers.authorization ?? '').replace('Bearer ', ''), body })
  const json = (status: number, value: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(value))
  }
  const reply = () => {
    const wrong = trouble[path]
    if (wrong === 'lost') return req.socket.destroy()
    if (wrong) return json(wrong.status, { code: wrong.code, error_code: wrong.code, message: wrong.message, msg: wrong.message })
    if (path === '/auth/v1/settings') return json(200, { external: { google: true } })
    if (path === '/auth/v1/token' && body.auth_code !== undefined) {
      const fits = createHash('sha256').update(body.code_verifier).digest('base64url') === challenges[Number(body.auth_code)]
      return fits ? json(200, session('noa')) : json(400, { code: 'bad_code_verifier', msg: 'code challenge does not match' })
    }
    if (path === '/auth/v1/logout') return res.writeHead(204).end()
    if (path === '/functions/v1/account') return json(200, { access_token: token('dan'), refresh_token: 'refresh-dan' })
    if (path === '/auth/v1/user') return json(200, session(req.method === 'GET' ? 'dan' : 'noa').user)
    json(200, path.endsWith('/get_state') ? { me: null, username: has, name: has } : { ok: true })
  }
  if (path === holding) held.push(reply)
  else reply()
}

const storageOf = (map: () => Map<string, string>) => ({
  getItem: (k: string) => map().get(k) ?? null,
  setItem: (k: string, v: string) => { map().set(k, v) },
  removeItem: (k: string) => { map().delete(k) }
})
const paths = () => requests.map(r => r.path)
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const storedUser = () => JSON.parse(phone.get('hc.auth') ?? 'null')?.user.id ?? null

/** Opens the app in a tab, which is a new one unless given. */
async function open(address = '/', { inTab: tab = new Map<string, string>() } = {}) {
  const at = new URL(address, HOME)
  const location = {
    get origin() { return at.origin }, get pathname() { return at.pathname },
    get search() { return at.search }, get hash() { return at.hash }, get href() { return at.href },
    assign: (url: string) => { gone.push(url) }
  }
  vi.stubGlobal('location', location)
  vi.stubGlobal('history', { state: null, replaceState: (_: unknown, _title: string, url: string) => { at.href = new URL(url, at).href } })
  const localStorage = storageOf(() => phone)
  vi.stubGlobal('localStorage', localStorage)
  vi.stubGlobal('sessionStorage', storageOf(() => tab))
  vi.stubGlobal('window', { localStorage, location, addEventListener() {}, removeEventListener() {} })
  vi.resetModules()
  const { api } = await import('../src/api')
  return { api, tab, address: () => at.pathname + at.search + at.hash }
}

/** Presses the button. Answers with what Supabase would lead back to, but for what became of it. */
async function toGoogle(from = '/') {
  const page = await open(from)
  await page.api.signInWithGoogle()
  challenges.push(new URL(gone.at(-1)!).searchParams.get('code_challenge')!)
  return { ...page, code: challenges.length - 1 }
}

beforeEach(async () => {
  requests = []; trouble = {}; holding = ''; held = []; challenges = []; gone = []; has = null
  phone.clear()
  server = createServer(answer)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('VITE_DEV_API', '')
  vi.stubEnv('VITE_SUPABASE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_x')
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener() {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
})

// ------------------------------------------------------------------------- going

test('the button leads to Google, through Supabase, to choose an account and come back here', async () => {
  await toGoogle('/?join=ABCD2345')
  const url = new URL(gone[0])
  expect(url.pathname).toBe('/auth/v1/authorize')
  expect(Object.fromEntries(url.searchParams)).toEqual({ provider: 'google', redirect_to: HOME, prompt: 'select_account',
    code_challenge: expect.stringMatching(/^[\w-]{43}$/), code_challenge_method: 's256' })
})

test.each([
  ['OFFLINE', 'lost'], ['SERVER_DOWN', { status: 540 }], ['UNKNOWN', { status: 500 }]
] as const)('%s is said here, where there is a way on, and not on a page of the browser', async (code, what) => {
  trouble['/auth/v1/settings'] = what
  const { api } = await open()
  await expect(api.signInWithGoogle()).rejects.toMatchObject({ code })
  expect(gone).toEqual([])
})

test('so is a project where Google was not turned on', async () => {
  const { api } = await open()
  const fetch = globalThis.fetch
  vi.stubGlobal('fetch', async () => Response.json({ external: { google: false } }))
  await expect(api.signInWithGoogle()).rejects.toMatchObject({ code: 'GOOGLE_OFF' })
  vi.stubGlobal('fetch', fetch)
  expect(gone).toEqual([])
})

// ------------------------------------------------------------------------- coming back

test('coming back signs in, once, with the address as it was', async () => {
  const { tab, code } = await toGoogle('/?join=ABCD2345')
  const back = await open(`/?code=${code}`, { inTab: tab })
  // Before anything else could read it, or a reload send it again.
  expect(back.address()).toBe('/?join=ABCD2345')
  // The app's first question waits for the answer, so that the opening screen does not flash by.
  expect(await back.api.userId()).toBe('noa')
  expect(await back.api.googleReturn()).toBe('ok')
  expect(await back.api.googleReturn()).toBeNull()
  expect(await back.api.account()).toEqual({ id: 'noa', email: 'noa@example.com', name: 'נועה כהן' })
  expect(storedUser()).toBe('noa')
  // Nothing is left of the trip.
  expect([...phone.keys()].filter(k => k !== 'hc.auth')).toEqual([])
  expect(tab.size).toBe(0)

  requests = []
  const again = await open(back.address(), { inTab: tab })
  expect(await again.api.googleReturn()).toBeNull()
  expect(await again.api.userId()).toBe('noa')
  expect(paths()).toEqual([])
})

test('coming back in another window of the app works too', async () => {
  const { code } = await toGoogle('/?join=ABCD2345')
  const back = await open(`/?code=${code}`)
  expect(await back.api.googleReturn()).toBe('ok')
  expect(back.address()).toBe('/?join=ABCD2345')
})

const DENIED = 'error=access_denied&error_description=The+user+denied+your+request'
test.each([
  ['cancelled', `?${DENIED}#${DENIED}&sb=`], ['cancelled', `#${DENIED}`], ['cancelled', `?${DENIED}`],
  // The same word, for what the person did not choose.
  ['failed', '?error=access_denied&error_code=signup_disabled&error_description=x'],
  ['failed', '?error=server_error&error_code=unexpected_failure&error_description=x#error=server_error&error_code=unexpected_failure&sb='],
  ['failed', '?error=invalid_request&error_code=bad_oauth_state']
])('it says %s for %s, and the address is clean', async (outcome, address) => {
  const { tab } = await toGoogle('/?join=ABCD2345')
  requests = []
  const back = await open(`/${address}`, { inTab: tab })
  expect(back.address()).toBe('/?join=ABCD2345')
  expect(await back.api.googleReturn()).toBe(outcome)
  expect(await back.api.userId()).toBeNull()
  expect(paths()).toEqual([])
})

test.each([['no connection', 'lost'], ['a code that is refused', { status: 404, code: 'flow_state_not_found' }], ['a paused server', { status: 540 }]] as const)(
  'coming back with %s has failed, and the next try works', async (_, what) => {
    const first = await toGoogle()
    trouble['/auth/v1/token'] = what
    const back = await open(`/?code=${first.code}`, { inTab: first.tab })
    expect(await back.api.googleReturn()).toBe('failed')
    expect(await back.api.userId()).toBeNull()
    trouble = {}
    const second = await toGoogle()
    expect(await (await open(`/?code=${second.code}`, { inTab: second.tab })).api.googleReturn()).toBe('ok')
  })

test('a server that never answers has failed after a while', async () => {
  const { tab, code } = await toGoogle()
  holding = '/auth/v1/token'
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const back = await open(`/?code=${code}`, { inTab: tab })
  const outcome = back.api.googleReturn()
  await vi.advanceTimersByTimeAsync(16_000)
  expect(await outcome).toBe('failed')
  expect(await back.api.userId()).toBeNull()
})

test.each(['nobody', 'an anonymous user', 'dan, who signed in since'])(
  'an answer that comes after that signs nobody in: the phone stays with %s, and its session is ended', async who => {
    const before = who === 'an anonymous user' ? 'anonymous' : null
    if (before) phone.set('hc.auth', JSON.stringify(session(before, [])))
    const { tab, code } = await toGoogle()
    holding = '/auth/v1/token'
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const back = await open(`/?code=${code}`, { inTab: tab })
    const seen: (string | null)[] = []
    back.api.onAuthChange(id => seen.push(id))
    await vi.waitFor(() => expect(held).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(16_000)
    expect(await back.api.googleReturn()).toBe('failed')
    vi.useRealTimers()
    holding = ''
    const dan = who.startsWith('dan')
    if (dan) await back.api.signIn('dan', 'password-123')
    held.forEach(reply => reply())
    await vi.waitFor(() => expect(requests.filter(r => r.path === '/auth/v1/logout').map(r => r.token)).toEqual([token('noa')]))
    expect(storedUser()).toBe(dan ? 'dan' : before)
    expect(await back.api.userId()).toBe(dan ? 'dan' : before)
    expect(seen).not.toContain('noa')
  })

test('an old link, or one that nobody here asked for, does nothing', async () => {
  for (const address of ['/?code=0&join=ABCD2345', `/?join=ABCD2345&${DENIED}`, `/?join=ABCD2345&${DENIED}#${DENIED}&sb=`,
    `/?join=ABCD2345#${DENIED}`, '/?join=ABCD2345#access_token=a&refresh_token=b&type=signup']) {
    const { api, address: now } = await open(address)
    expect(now()).toBe('/?join=ABCD2345')
    expect(await api.googleReturn()).toBeNull()
    expect(await api.userId()).toBeNull()
  }
  expect(paths()).toEqual([])
})

test('two tabs that went to Google each come back with their own', async () => {
  const [first, second] = [await toGoogle('/?join=AAAA2222'), await toGoogle('/?join=BBBB3333')]
  const back = await open(`/?code=${first.code}`, { inTab: first.tab })
  expect(await back.api.googleReturn()).toBe('ok')
  expect(back.address()).toBe('/?join=AAAA2222')
  phone.delete('hc.auth')
  const other = await open(`/?code=${second.code}`, { inTab: second.tab })
  expect(await other.api.googleReturn()).toBe('ok')
  expect(other.address()).toBe('/?join=BBBB3333')
})

// ------------------------------------------------------------------------- somebody else, or a sign-out

test('whoever signed in while Google\'s page was up stays', async () => {
  for (const address of ['/?code=0', `/?${DENIED}`]) {
    const { tab } = await toGoogle()
    phone.set('hc.auth', JSON.stringify(session('dan')))
    requests = []
    const back = await open(address, { inTab: tab })
    expect(await back.api.googleReturn()).toBeNull()
    expect(await back.api.userId()).toBe('dan')
    expect(paths()).toEqual([])
    phone.clear()
  }
})

test('so does whoever signs in, in another tab, while the code is on its way', async () => {
  const { tab, code } = await toGoogle()
  holding = '/auth/v1/token'
  const back = await open(`/?code=${code}`, { inTab: tab })
  const seen: (string | null)[] = []
  back.api.onAuthChange(id => seen.push(id))
  const asked = back.api.rpc('get_state').catch(e => e.code)
  await vi.waitFor(() => expect(held).toHaveLength(1))
  phone.set('hc.auth', JSON.stringify(session('dan')))
  held.forEach(reply => reply())
  expect(await back.api.googleReturn()).toBeNull()
  expect(await asked).toBe('OFFLINE')
  expect(await back.api.userId()).toBe('dan')
  expect(storedUser()).toBe('dan')
  await vi.waitFor(() => expect(seen.at(-1)).toBe('dan'))
  expect(seen).not.toContain('noa')
  // What was begun for nobody is ended, and dan's is not.
  await vi.waitFor(() => expect(requests.filter(r => r.path === '/auth/v1/logout').map(r => r.token)).toEqual([token('noa')]))
  await back.api.rpc('get_state')
  expect(requests.filter(r => r.path.startsWith('/rest/')).map(r => r.token)).toEqual([token('dan')])
})

test.each(['nobody', 'dan'])('a sign-out while the code is on its way is final, with %s next', async next => {
  const { tab, code } = await toGoogle()
  holding = '/auth/v1/token'
  const back = await open(`/?code=${code}`, { inTab: tab })
  const seen: (string | null)[] = []
  back.api.onAuthChange(id => seen.push(id))
  await vi.waitFor(() => expect(held).toHaveLength(1))
  await back.api.signOut()
  if (next === 'dan') await back.api.signIn('dan', 'password-123')
  held.forEach(reply => reply())
  expect(await back.api.googleReturn()).toBeNull()
  await wait(200)
  expect(storedUser()).toBe(next === 'dan' ? 'dan' : null)
  expect(await back.api.userId()).toBe(next === 'dan' ? 'dan' : null)
  expect(seen).not.toContain('noa')
  await vi.waitFor(() => expect(requests.filter(r => r.path === '/auth/v1/logout').map(r => r.token)).toEqual([token('noa')]))
})

test('someone signed in with no account of ours gives way to the one from Google', async () => {
  phone.set('hc.auth', JSON.stringify(session('anonymous', [])))
  const { tab, code } = await toGoogle()
  expect(await (await open(`/?code=${code}`, { inTab: tab })).api.googleReturn()).toBe('ok')
  expect(storedUser()).toBe('noa')
})

test('whoever signed in while no answer came is not kept waiting for it', async () => {
  const { tab, code } = await toGoogle()
  holding = '/auth/v1/token'
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const back = await open(`/?code=${code}`, { inTab: tab })
  phone.set('hc.auth', JSON.stringify(session('dan')))
  await vi.advanceTimersByTimeAsync(16_000)
  expect(await back.api.googleReturn()).toBeNull()
  expect(await back.api.userId()).toBe('dan')
})

// ------------------------------------------------------------------------- the account

test('only someone from Google is one, with the name that Google gave cut to what fits', async () => {
  const accountOf = async (stored: object | null) => {
    phone.clear()
    if (stored) phone.set('hc.auth', JSON.stringify(stored))
    return (await open()).api.account()
  }
  expect(await accountOf(null)).toBeNull()
  expect(await accountOf(session('x', ['email']))).toBeNull()
  expect(await accountOf(session('x', []))).toBeNull()
  expect(await accountOf(session('x', ['email', 'google'], {}))).toEqual({ id: 'x', email: 'x@example.com', name: '' })
  expect(await accountOf(session('x', ['google'], { full_name: ` ${'א'.repeat(29)} כהן` }))).toMatchObject({ name: 'א'.repeat(29) })
  // By characters, as the database counts them, and never through the middle of one.
  expect(await accountOf(session('x', ['google'], { full_name: 'a' + '🦁'.repeat(40) }))).toMatchObject({ name: 'a' + '🦁'.repeat(29) })
  // Offline too, and with a session that has expired.
  expect(await accountOf({ ...session('x'), expires_at: now() - 60 })).toMatchObject({ email: 'x@example.com' })
})

async function fromGoogle() {
  phone.set('hc.auth', JSON.stringify(session('noa')))
  const page = await open()
  requests = []
  return page.api
}
const STATE = '/rest/v1/rpc/get_state', USER = '/auth/v1/user', MAKE = '/rest/v1/rpc/create_account'
/** The first is whom the form was shown for. */
const details = ['noa', 'Noa', 'נועה', 'password-123'] as const

test('an account is made with the password first, so that there is none without one', async () => {
  const api = await fromGoogle()
  await api.createAccount(...details)
  expect(requests).toMatchObject([
    { path: STATE, token: token('noa') },
    { path: USER, token: token('noa'), body: { password: 'password-123' } },
    { path: MAKE, token: token('noa'), body: { p_username: 'Noa', p_name: 'נועה' } }])
  // The phone stays signed in, with the session it had.
  expect(JSON.parse(phone.get('hc.auth')!).refresh_token).toBe('refresh-noa')
})

test('refusals keep their code, and a weak password takes no username', async () => {
  const api = await fromGoogle()
  trouble[USER] = { status: 422, code: 'weak_password', message: 'too weak' }
  await expect(api.createAccount(...details)).rejects.toMatchObject({ code: 'weak_password' })
  expect(paths()).not.toContain(MAKE)
  trouble = { [MAKE]: { status: 400, message: 'USERNAME_TAKEN' } }
  await expect(api.createAccount(...details)).rejects.toMatchObject({ code: 'USERNAME_TAKEN' })
})

test('a lost answer, of either part, and then the same again', async () => {
  const api = await fromGoogle()
  for (const path of [STATE, USER, MAKE]) {
    trouble = { [path]: 'lost' }
    await expect(api.createAccount(...details)).rejects.toMatchObject({ code: 'OFFLINE' })
  }
  // The password was set by the first try, which Supabase refuses to do twice.
  trouble = { [USER]: { status: 422, code: 'same_password', message: 'New password should be different from the old password.' } }
  requests = []
  // It may be the last answer that was lost, and then the account is there.
  for (has of [null, 'noa']) await api.createAccount(...details)
  expect(paths()).toEqual([STATE, USER, MAKE, STATE, USER, MAKE])
})

// The same with either server.
describe.each(['supabase', 'dev'])('a form that is out of date (%s)', which => {
  const dev = which === 'dev'
  const signedIn = (id: string) => dev
    ? phone.set('hc.devUser', JSON.stringify({ id, user: session(id).user }))
    : phone.set('hc.auth', JSON.stringify(session(id)))
  const changes = () => paths().filter(path => path === USER || path.endsWith('/create_account'))
  beforeEach(() => { if (dev) vi.stubEnv('VITE_DEV_API', import.meta.env.VITE_SUPABASE_URL) })

  test('changes nothing of somebody who has signed in, in another tab', async () => {
    signedIn('noa')
    const { api } = await open()
    const user = (await api.account())!.id
    signedIn('dan')
    has = 'dan'
    await expect(api.createAccount(user, 'Noa', 'נועה', 'password-123')).rejects.toMatchObject({ code: 'BAD_STATE' })
    expect(paths()).toEqual([])
  })

  test('nor when they do so while it is being sent', async () => {
    signedIn('noa')
    const { api } = await open()
    holding = dev ? '/rpc/get_state' : STATE
    const making = api.createAccount(...details).catch(e => e.code)
    await vi.waitFor(() => expect(held).toHaveLength(1))
    signedIn('dan')
    held.forEach(reply => reply())
    expect(await making).toBe('BAD_STATE')
    expect(changes()).toEqual([])
  })

  test('leaves the password of an account made on another phone', async () => {
    signedIn('noa')
    const { api } = await open()
    has = 'noa.k'
    await expect(api.createAccount(...details)).rejects.toMatchObject({ code: 'BAD_STATE' })
    expect(changes()).toEqual([])
    // Theirs, typed as anyone may type it.
    await api.createAccount('noa', ' NOA.K', 'נועה', 'password-123')
    expect(changes()).toHaveLength(2)
  })
})

test('the password is set for the user it was asked for, at whatever moment somebody else takes the phone', async () => {
  let moment = 0, taken = true
  // dan is there from one look at the phone, then from the next one, until there are no more looks.
  while (taken) {
    moment++
    taken = false
    phone.clear()
    const api = await fromGoogle()
    const { getItem } = localStorage
    let looks = 0
    localStorage.getItem = k => {
      if (k === 'hc.auth' && ++looks === moment) {
        taken = true
        phone.set('hc.auth', JSON.stringify(session('dan')))
      }
      return getItem(k)
    }
    await api.createAccount(...details).catch(() => {})
    expect(requests.filter(r => r.path !== STATE).map(r => r.token)).not.toContain(token('dan'))
  }
  expect(moment).toBeGreaterThan(3)
})

test.each([STATE, USER, MAKE])('a sign-out in the middle (%s) makes nothing for whoever is next', async path => {
  const api = await fromGoogle()
  holding = path
  const making = api.createAccount(...details).catch(e => e.code)
  await vi.waitFor(() => expect(held).toHaveLength(1))
  await api.signOut()
  expect(await making).toBe('OFFLINE')
  holding = ''
  await api.signIn('dan', 'password-123')
  const signedIn = requests.length
  held.forEach(reply => reply())
  await wait(300)
  for (const path of [USER, MAKE]) expect(paths().slice(signedIn)).not.toContain(path)
  expect(storedUser()).toBe('dan')
})

test('nobody signed in makes nothing', async () => {
  const { api } = await open()
  await expect(api.createAccount(...details)).rejects.toMatchObject({ code: 'NOT_ALLOWED' })
  expect(paths()).toEqual([])
})

test('the username is remembered after signing out, as the server has it', async () => {
  const api = await fromGoogle()
  expect(api.lastUsername()).toBeNull()
  has = 'Noa'
  await api.rpc('get_state')
  await api.signOut()
  expect((await open()).api.lastUsername()).toBe('Noa')
})
