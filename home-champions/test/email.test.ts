// A code by email, and making the account, with the real supabase-js.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const HOME = 'https://home.example'
let server: Server
let requests: { path: string; token: string; body: any }[] = []
/** What a path is answered with, in place of the good answer: a status with a code, or nothing. */
type Trouble = { status: number; code?: string; message?: string } | 'lost'
let trouble: Record<string, Trouble> = {}
/** Supabase words a refusal in one of two ways, by the version of the API that the caller names. */
let old = false
/** The path whose answers wait in `held`. */
let holding = ''
let held: (() => void)[] = []
/** The code that works, once, as the last one sent. */
let code: string | null = null
/** The username of whoever asks for their state. Null before there is an account. */
let has: string | null = null

const SEND = '/auth/v1/otp', VERIFY = '/auth/v1/verify'
const EXPIRED = { status: 403, code: 'otp_expired', message: 'Token has expired or is invalid' }
const NOA = 'noa@example.com'

const phone = new Map<string, string>()

const now = () => Math.floor(Date.now() / 1000)
const token = (user: string) => {
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: user, exp: 4102444800 })}.c2ln`
}
const session = (id: string, user: object = {}) => ({
  access_token: token(id), refresh_token: `refresh-${id}`, token_type: 'bearer', expires_in: 3600, expires_at: now() + 3600,
  user: { id, aud: 'authenticated', email: `${id}@example.com`, email_confirmed_at: '2026-01-01T00:00:00Z',
    app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, created_at: '2026-01-01', ...user }
})

async function answer(req: IncomingMessage, res: ServerResponse) {
  let text = ''
  for await (const part of req) text += part
  const body = text ? JSON.parse(text) : null
  const { pathname: path } = new URL(req.url!, 'http://x')
  requests.push({ path, token: (req.headers.authorization ?? '').replace('Bearer ', ''), body })
  const json = (status: number, value: unknown, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(value))
  }
  const refuse = ({ status, code, message = 'x' }: Exclude<Trouble, 'lost'>) => old || !path.startsWith('/auth/')
    ? json(status, { code: path.startsWith('/auth/') ? status : code, error_code: code, message, msg: message })
    : json(status, { code, message }, { 'x-supabase-api-version': '2024-01-01' })
  const reply = () => {
    const wrong = trouble[path]
    if (wrong === 'lost') return req.socket.destroy()
    if (wrong) return refuse(wrong)
    if (path === SEND) { code = '123456'; return json(200, {}) }
    if (path === VERIFY) {
      if (body.type !== 'email' || body.token !== code) return refuse(EXPIRED)
      code = null
      return json(200, session(body.email.split('@')[0]))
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

/** Opens the app. */
async function open(address = '/') {
  const at = new URL(address, HOME)
  const location = {
    get origin() { return at.origin }, get pathname() { return at.pathname },
    get search() { return at.search }, get hash() { return at.hash }, get href() { return at.href }
  }
  vi.stubGlobal('location', location)
  vi.stubGlobal('history', { state: null, replaceState: (_: unknown, _title: string, url: string) => { at.href = new URL(url, at).href } })
  const localStorage = storageOf(() => phone)
  vi.stubGlobal('localStorage', localStorage)
  vi.stubGlobal('window', { localStorage, location, addEventListener() {}, removeEventListener() {} })
  vi.resetModules()
  const { api } = await import('../src/api')
  return { api, email: await import('../src/email'), address: () => at.pathname + at.search + at.hash }
}
const ended = () => requests.filter(r => r.path === '/auth/v1/logout').map(r => r.token)

beforeEach(async () => {
  requests = []; trouble = {}; old = false; holding = ''; held = []; code = null; has = null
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

// ------------------------------------------------------------------------- asking for a code

test('a code is asked for, for whoever has a user or not, and nobody is signed in by it', async () => {
  const { api } = await open('/?join=ABCD2345')
  await api.sendCode(NOA)
  expect(requests).toMatchObject([{ path: SEND, body: { email: NOA, create_user: true } }])
  expect(await api.userId()).toBeNull()
  // The code works on whichever phone it is typed.
  expect(requests[0].body.code_challenge ?? null).toBeNull()
  expect([...phone.keys()]).toEqual([])
})

const REFUSED: [string, Trouble][] = [
  ['TOO_MANY', { status: 429, code: 'over_email_send_rate_limit', message: 'For security purposes, you can only request this after 47 seconds.' }],
  ['TOO_MANY', { status: 429, code: 'over_email_send_rate_limit', message: 'email rate limit exceeded' }],
  ['TOO_MANY', { status: 429, code: 'over_request_rate_limit', message: 'Request rate limit reached' }],
  ['BAD_EMAIL', { status: 400, code: 'email_address_invalid', message: 'Email address "a@b.c" is invalid' }],
  ['BAD_EMAIL', { status: 400, code: 'validation_failed', message: 'Unable to validate email address: invalid format' }],
  ['MAIL_DOWN', { status: 400, code: 'email_address_not_authorized', message: 'Email address not authorized' }],
  ['MAIL_DOWN', { status: 500, code: 'unexpected_failure', message: 'Error sending confirmation email' }],
  ['MAIL_DOWN', { status: 500, code: 'unexpected_failure', message: 'Error sending magic link email' }],
  ['SERVER_DOWN', { status: 540 }], ['SERVER_DOWN', { status: 503 }], ['SERVER_DOWN', { status: 504, code: 'request_timeout' }],
  ['OFFLINE', 'lost']
]
describe.each(['supabase', 'supabase as before 2024', 'dev'])('what may go wrong (%s)', which => {
  beforeEach(() => {
    old = which.includes('before')
    if (which === 'dev') vi.stubEnv('VITE_DEV_API', import.meta.env.VITE_SUPABASE_URL)
  })

  test.each(REFUSED)('asking for a code: %s, for %o', async (said, what) => {
    trouble[SEND] = what
    const { api } = await open()
    await expect(api.sendCode(NOA)).rejects.toMatchObject({ code: said })
    trouble = {}
    await api.sendCode(NOA)
  })

  test.each([
    ['BAD_CODE', EXPIRED],
    ['BAD_CODE', { status: 400, code: 'validation_failed', message: 'Verify requires a token' }],
    ['TOO_MANY', { status: 429, code: 'over_request_rate_limit', message: 'Request rate limit reached' }],
    ['SERVER_DOWN', { status: 540 }], ['SERVER_DOWN', { status: 503 }], ['OFFLINE', 'lost']
  ] as [string, Trouble][])('entering it: %s, for %o', async (said, what) => {
    trouble[VERIFY] = what
    const { api } = await open()
    await expect(api.enterCode(NOA, '123456')).rejects.toMatchObject({ code: said })
    expect(await api.userId()).toBeNull()
  })
})

// ------------------------------------------------------------------------- entering it

test('the code signs in, and the phone remembers', async () => {
  const { api } = await open()
  const seen: (string | null)[] = []
  api.onAuthChange(id => seen.push(id))
  await api.sendCode(NOA)
  await expect(api.enterCode(NOA, '654321')).rejects.toMatchObject({ code: 'BAD_CODE' })
  await api.enterCode(NOA, '123456')
  expect(requests.at(-1)).toMatchObject({ path: VERIFY, body: { email: NOA, token: '123456', type: 'email' } })
  expect(storedUser()).toBe('noa')
  expect(await api.userId()).toBe('noa')
  expect(await api.account()).toEqual({ id: 'noa', email: NOA, name: '' })
  await vi.waitFor(() => expect(seen.at(-1)).toBe('noa'))
  expect(await (await open()).api.userId()).toBe('noa')
})

test('when only the answer was lost the code is used up, and a new one works', async () => {
  const { api } = await open()
  await api.sendCode(NOA)
  trouble[VERIFY] = 'lost'
  await expect(api.enterCode(NOA, '123456')).rejects.toMatchObject({ code: 'OFFLINE' })
  trouble = {}
  code = null
  await expect(api.enterCode(NOA, '123456')).rejects.toMatchObject({ code: 'BAD_CODE' })
  await api.sendCode(NOA)
  await api.enterCode(NOA, '123456')
  expect(await api.userId()).toBe('noa')
})

test.each([SEND, VERIFY])('a server that never answers is given up after a while, for good: %s', async path => {
  const { api } = await open()
  code = '123456'
  holding = path
  const { timeout } = AbortSignal
  const asked: number[] = []
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => { asked.push(ms); return timeout.call(AbortSignal, 100) })
  await expect(path === SEND ? api.sendCode(NOA) : api.enterCode(NOA, '123456')).rejects.toMatchObject({ code: 'OFFLINE' })
  expect(asked).toEqual([15_000])
  held.forEach(reply => reply())
  await wait(100)
  expect(storedUser()).toBeNull()
  expect(await api.userId()).toBeNull()
})

test('whoever signs in, in another tab, while the code is on its way stays', async () => {
  const { api } = await open()
  const seen: (string | null)[] = []
  api.onAuthChange(id => seen.push(id))
  await api.sendCode(NOA)
  holding = VERIFY
  const entering = api.enterCode(NOA, '123456').catch(e => e.code)
  await vi.waitFor(() => expect(held).toHaveLength(1))
  phone.set('hc.auth', JSON.stringify(session('dan')))
  held.forEach(reply => reply())
  expect(await entering).toBe('OFFLINE')
  expect(await api.userId()).toBe('dan')
  expect(storedUser()).toBe('dan')
  expect(seen).not.toContain('noa')
  // What was begun for nobody is ended, and dan's is not.
  await vi.waitFor(() => expect(ended()).toEqual([token('noa')]))
  await api.rpc('get_state')
  expect(requests.at(-1)!.token).toBe(token('dan'))
})

test.each(['nobody', 'dan'])('a sign-out while the code is on its way is final, with %s next', async next => {
  const { api } = await open()
  const seen: (string | null)[] = []
  api.onAuthChange(id => seen.push(id))
  await api.sendCode(NOA)
  holding = VERIFY
  const entering = api.enterCode(NOA, '123456').catch(e => e.code)
  await vi.waitFor(() => expect(held).toHaveLength(1))
  await api.signOut()
  if (next === 'dan') await api.signIn('dan', 'password-123')
  held.forEach(reply => reply())
  expect(await entering).toBe('OFFLINE')
  await wait(200)
  expect(storedUser()).toBe(next === 'dan' ? 'dan' : null)
  expect(await api.userId()).toBe(next === 'dan' ? 'dan' : null)
  expect(seen).not.toContain('noa')
  await vi.waitFor(() => expect(ended()).toEqual([token('noa')]))
})

test('an anonymous user from before gives way to whoever enters a code', async () => {
  phone.set('hc.auth', JSON.stringify(session('anonymous', { email: '', email_confirmed_at: undefined, is_anonymous: true })))
  const { api } = await open()
  await api.sendCode(NOA)
  await api.enterCode(NOA, '123456')
  expect(storedUser()).toBe('noa')
  expect(await api.userId()).toBe('noa')
})

test('with no storage to be had, the code signs in until the app is closed', async () => {
  const { api } = await open()
  vi.stubGlobal('localStorage', undefined)
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('denied') } })
  await api.sendCode(NOA)
  await api.enterCode(NOA, '123456')
  expect(await api.userId()).toBe('noa')
})

// ------------------------------------------------------------------------- what is typed

test('an address and a code are read as they may be typed or pasted', async () => {
  const { cleanEmail, cleanCode } = (await open()).email
  expect(cleanEmail(' Noa.K+home@Example.co.il ')).toBe('noa.k+home@example.co.il')
  expect(cleanEmail('\u200fnoa@example.com\u200e')).toBe(NOA)
  for (const bad of ['', ' ', 'noa', 'noa@', '@example.com', 'noa@example', 'noa k@example.com', 'noa@example.com, dan@example.com', 'a@b@c.com'])
    expect(cleanEmail(bad), bad).toBeNull()
  for (const good of ['123456', ' 123 456 ', '12\u00a034\t56\n', '\u200e123456\u200f']) expect(cleanCode(good)).toBe('123456')
  expect(cleanCode('1234567890')).toBe('1234567890')
  expect(cleanCode('012345')).toBe('012345')
  for (const bad of ['', '12345', '12345678901', '12345a', 'ABCD2345', '123-456']) expect(cleanCode(bad), bad).toBeNull()
})

// ------------------------------------------------------------------------- the code that is waited for

const asked = { email: NOA, view: 'new', join: 'ABCD2345' } as const

test('the address is remembered for an hour, over a closed app', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') })
  const { email } = await open()
  expect(email.pendingCode()).toBeNull()
  email.noteCode(asked)
  expect((await open()).email.pendingCode()).toEqual({ ...asked, sentAt: Date.now() })
  vi.setSystemTime(new Date('2026-12-25T10:59:59Z'))
  expect((await open()).email.pendingCode()).toMatchObject(asked)
  // The second is a clock that was set back, which would otherwise make it last.
  for (const time of ['11:00:01', '08:00:00']) {
    vi.setSystemTime(new Date('2026-12-25T10:00:00Z'))
    email.noteCode(asked)
    vi.setSystemTime(new Date(`2026-12-25T${time}Z`))
    expect((await open()).email.pendingCode()).toBeNull()
    // The address does not stay on the phone.
    expect([...phone.keys()], time).toEqual([])
  }
})

test.each(['supabase', 'dev'])('it is forgotten once the code is used, and on signing out, but not on a wrong code (%s)', async which => {
  if (which === 'dev') vi.stubEnv('VITE_DEV_API', import.meta.env.VITE_SUPABASE_URL)
  const { api, email } = await open()
  await api.sendCode(NOA)
  email.noteCode(asked)
  await api.enterCode(NOA, '000000').catch(() => {})
  expect(email.pendingCode()).not.toBeNull()
  await api.enterCode(NOA, '123456')
  expect(email.pendingCode()).toBeNull()
  email.noteCode(asked)
  await api.signOut()
  expect(email.pendingCode()).toBeNull()
})

test('what is not to be read there counts as nothing', async () => {
  const { email } = await open()
  email.noteCode(asked)
  const [name] = phone.keys()
  for (const junk of ['{', 'null', '1', '{}', `{"sentAt":${Date.now()}}`]) {
    phone.set(name, junk)
    expect(email.pendingCode(), junk).toBeNull()
    expect(phone.has(name), junk).toBe(false)
  }
})

test.each(['#access_token=a&refresh_token=b&type=signup', '#error=access_denied&error_code=otp_expired', '&code=abc', '&error=server_error&error_description=x#error=server_error'])(
  'a link from an old message signs nobody in, and leaves the address clean: %s', async rest => {
    const { api, address } = await open(`/?join=ABCD2345${rest}`)
    expect(address()).toBe('/?join=ABCD2345')
    expect(await api.userId()).toBeNull()
    expect(paths()).toEqual([])
  })

test('any other address is left as it is', async () => {
  for (const at of ['/', '/?tab=prizes', '/?join=ABCD2345']) expect((await open(at)).address()).toBe(at)
})

// ------------------------------------------------------------------------- the account

test('only someone whose email is confirmed is one, however they came', async () => {
  const accountOf = async (stored: object | null) => {
    phone.clear()
    if (stored) phone.set('hc.auth', JSON.stringify(stored))
    return (await open()).api.account()
  }
  const noa = { id: 'noa', email: NOA, name: '' }
  expect(await accountOf(null)).toBeNull()
  expect(await accountOf(session('noa'))).toEqual(noa)
  expect(await accountOf(session('noa', { app_metadata: { providers: ['google'] }, user_metadata: { full_name: 'נועה כהן' } })))
    .toEqual({ ...noa, name: 'נועה כהן' })
  const named = (full_name: unknown) => accountOf(session('noa', { user_metadata: { full_name } }))
  expect(await named(` ${'א'.repeat(29)} כהן`)).toMatchObject({ name: 'א'.repeat(29) })
  // By characters, as the database counts them, and never through the middle of one.
  expect(await named('a' + '🦁'.repeat(40))).toMatchObject({ name: 'a' + '🦁'.repeat(29) })
  expect(await accountOf(session('noa', { email_confirmed_at: undefined }))).toBeNull()
  expect(await accountOf(session('noa', { email: '', email_confirmed_at: undefined, is_anonymous: true }))).toBeNull()
  expect(await accountOf(session('noa', { email: 'x7k2@user.invalid' }))).toBeNull()
  // Offline too, and with a session that has expired.
  expect(await accountOf({ ...session('noa'), expires_at: now() - 60 })).toEqual(noa)
})

async function signedUp() {
  phone.set('hc.auth', JSON.stringify(session('noa')))
  const page = await open()
  requests = []
  return page.api
}
const STATE = '/rest/v1/rpc/get_state', USER = '/auth/v1/user', MAKE = '/rest/v1/rpc/create_account'
/** The first is whom the form was shown for. */
const details = ['noa', 'Noa', 'נועה', 'password-123'] as const

test('an account is made with the password first, so that there is none without one', async () => {
  const api = await signedUp()
  await api.createAccount(...details)
  expect(requests).toMatchObject([
    { path: STATE, token: token('noa') },
    { path: USER, token: token('noa'), body: { password: 'password-123' } },
    { path: MAKE, token: token('noa'), body: { p_username: 'Noa', p_name: 'נועה' } }])
  // The phone stays signed in, with the session it had.
  expect(JSON.parse(phone.get('hc.auth')!).refresh_token).toBe('refresh-noa')
})

test('refusals keep their code, and a weak password takes no username', async () => {
  const api = await signedUp()
  trouble[USER] = { status: 422, code: 'weak_password', message: 'too weak' }
  await expect(api.createAccount(...details)).rejects.toMatchObject({ code: 'weak_password' })
  expect(paths()).not.toContain(MAKE)
  trouble = { [MAKE]: { status: 400, message: 'USERNAME_TAKEN' } }
  await expect(api.createAccount(...details)).rejects.toMatchObject({ code: 'USERNAME_TAKEN' })
})

test('a lost answer, of either part, and then the same again', async () => {
  const api = await signedUp()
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
    const api = await signedUp()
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
  const api = await signedUp()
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
  const api = await signedUp()
  expect(api.lastUsername()).toBeNull()
  has = 'Noa'
  await api.rpc('get_state')
  await api.signOut()
  expect((await open()).api.lastUsername()).toBe('Noa')
})
