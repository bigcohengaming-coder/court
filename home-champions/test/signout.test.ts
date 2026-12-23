// Signing out with the real supabase-js. With an expired session it asks the server for a new one
// first, which takes half a minute offline and for ever at a server that hangs.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

type Trouble = 'offline' | '503' | 'hanging' | null
let server: Server
/** The request that is held, by its path or its action in the account function. */
let holding = ''
/** What becomes of a session's renewal, and of its end on the server. */
let trouble: Trouble = null
let held: (() => void)[] = []
let requests: { path: string; token: string }[] = []
const kept = new Map<string, string>()

const now = () => Math.floor(Date.now() / 1000)
const token = (user: string, name: string) => {
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: user, exp: 4102444800, name })}.c2ln`
}
const session = (user: string, name: string, expires_at = now() + 3600) => ({
  access_token: token(user, name), refresh_token: `refresh-${name}`, token_type: 'bearer', expires_in: 3600, expires_at,
  user: { id: user, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01' }
})
const json = (res: ServerResponse, body: unknown) => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function answer(req: IncomingMessage, res: ServerResponse) {
  let body = ''
  for await (const part of req) body += part
  const { pathname, searchParams } = new URL(req.url!, 'http://x')
  const grant = searchParams.get('grant_type')
  requests.push({ path: grant ? `${pathname} ${grant}` : pathname, token: req.headers.authorization ?? '' })
  if (pathname === '/functions/v1/account' || pathname === '/auth/v1/user') {
    const { action, username } = pathname === '/auth/v1/user' ? { action: 'user', username: '' } : JSON.parse(body)
    const b = username === 'user-b' || req.headers.authorization === `Bearer ${token('user-b', 'b')}`
    const reply = () => json(res, action === 'user' ? session(b ? 'user-b' : 'user-a', 'a3').user
      : action === 'sign_in' ? { access_token: b ? token('user-b', 'b') : token('user-a', 'a3'), refresh_token: b ? 'refresh-b' : 'refresh-a3' }
      : { ok: true })
    if (action !== holding) return reply()
    // Only the first, not that of whoever comes next.
    holding = ''
    return void held.push(reply)
  }
  const good = () => {
    if (pathname === '/auth/v1/logout') return res.writeHead(204).end()
    json(res, grant ? session('user-a', 'a2') : { me: null })
  }
  if (trouble === 'offline') req.socket.destroy()
  else if (trouble === '503') res.writeHead(503, { 'content-type': 'text/html' }).end('<h1>busy</h1>')
  else if (trouble === 'hanging') held.push(good)
  else good()
}

beforeEach(async () => {
  trouble = null
  holding = ''
  held = []
  requests = []
  kept.clear()
  server = createServer(answer)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('VITE_DEV_API', '')
  vi.stubEnv('VITE_SUPABASE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_x')
  const localStorage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => { kept.set(k, v) },
    removeItem: (k: string) => { kept.delete(k) }
  }
  vi.stubGlobal('localStorage', localStorage)
  vi.stubGlobal('window', { localStorage, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener() {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
})

/** The app, on a phone where user-a is signed in. */
async function start(expires_at: number) {
  kept.set('hc.auth', JSON.stringify(session('user-a', 'a', expires_at)))
  vi.resetModules()
  const { api } = await import('../src/api')
  const { createAppStore } = await import('../src/state')
  const store = createAppStore()
  const seen: (string | null)[] = []
  api.onAuthChange(id => seen.push(id))
  return { api, seen, store }
}
const soon = <T>(p: Promise<T>) =>
  Promise.race([p.then(() => 'done'), new Promise(resolve => setTimeout(resolve, 1000, 'still waiting'))])
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

for (const [what, expires] of [['an expired', -60], ['a good', 3600]] as const) {
  test.each(['offline', '503', 'hanging'] as const)(`${what} session is gone at once: %s`, async how => {
    trouble = how
    const { api, seen } = await start(now() + expires)
    // As on a phone in use, where supabase-js is already trying to renew it.
    await wait(50)
    expect(await soon(api.signOut())).toBe('done')
    expect(kept.has('hc.auth')).toBe(false)
    expect(api.storedUserId()).toBeNull()
    expect(seen.at(-1)).toBeNull()
    expect(await soon(api.userId())).toBe('done')
    expect(await api.userId()).toBeNull()
  })

  test.each(['offline', '503', 'hanging'] as const)(`and what is left to do of ${what} one does not touch the next user: %s`, async how => {
    trouble = how
    const { api, seen } = await start(now() + expires)
    await wait(50)
    await soon(api.signOut())
    await api.signIn('user-b', 'password-123')
    expect(api.storedUserId()).toBe('user-b')
    // The server is back, and all that waited for it is answered.
    trouble = null
    held.forEach(good => good())
    await wait(2500)
    expect(JSON.parse(kept.get('hc.auth')!)).toMatchObject({ refresh_token: 'refresh-b', user: { id: 'user-b' } })
    expect(await api.userId()).toBe('user-b')
    expect(seen.at(-1)).toBe('user-b')
    // The old session is ended on the server, where it can be, and never the new one.
    const ended = requests.filter(r => r.path === '/auth/v1/logout').map(r => r.token)
    expect(ended).not.toContain(`Bearer ${token('user-b', 'b')}`)
    if (expires < 0) expect(ended).toEqual([`Bearer ${token('user-a', 'a2')}`])
    else expect(ended[0]).toBe(`Bearer ${token('user-a', 'a')}`)
  })
}

// A parent who sets a new password for themselves is signed in with it, unless they left meanwhile.
const own = { p_member_id: 'member-1', p_password: 'password-456', p_own: 'mom' }

test('a parent\'s own new password signs them in again', async () => {
  const { api, store } = await start(now() + 3600)
  expect(await store.act('reset_password', own)).toMatchObject({ ok: true })
  expect(JSON.parse(kept.get('hc.auth')!).refresh_token).toBe('refresh-a3')
  expect(api.storedUserId()).toBe('user-a')
})

for (const stage of ['reset_password', 'sign_in', 'user']) {
  test.each(['nobody', 'user-b'])(`signing out during it (${stage}) is final, with %s next`, async next => {
    const { api, seen, store } = await start(now() + 3600)
    holding = stage
    const done = store.act('reset_password', own)
    await vi.waitFor(() => expect(held).toHaveLength(1))
    await api.signOut()
    if (next === 'user-b') await api.signIn('user-b', 'password-123')
    held.forEach(reply => reply())
    await done
    await wait(200)
    expect(api.storedUserId()).toBe(next === 'user-b' ? 'user-b' : null)
    expect(seen.slice(seen.indexOf(null))).not.toContain('user-a')
    if (next === 'user-b') expect(JSON.parse(kept.get('hc.auth')!).refresh_token).toBe('refresh-b')
  })
}

test('an anonymous session, from before there were usernames, is signed out too', async () => {
  const { api } = await start(now() + 3600)
  const session = JSON.parse(kept.get('hc.auth')!)
  kept.set('hc.auth', JSON.stringify({ ...session, user: { ...session.user, email: '', is_anonymous: true } }))
  expect(await api.account()).toBeNull()
  await api.signOut()
  expect(await api.userId()).toBeNull()
  await vi.waitFor(() => expect(requests.at(-1)?.path).toBe('/auth/v1/logout'))
})

test('a call that still waits for the session is given up with it, and never sent for the next user', async () => {
  trouble = 'hanging'
  const { api } = await start(now() - 60)
  const call = api.rpc('delete_push_subscription').catch(e => { throw e.code })
  await wait(50)
  await soon(api.signOut())
  await expect(Promise.race([call, wait(1000)])).rejects.toBe('OFFLINE')
  await api.signIn('user-b', 'password-123')
  trouble = null
  held.forEach(good => good())
  await wait(300)
  expect(requests.filter(r => r.path.startsWith('/rest/')).map(r => r.token)).not.toContain(`Bearer ${token('user-b', 'b')}`)
})
