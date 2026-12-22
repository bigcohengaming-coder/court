// A free Supabase project that is paused answers 540 (or 402 over its quota) to everything. The
// real supabase-js takes that for a refused session and throws it away, unless src/api.ts helps.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

let server: Server
let status = 200
let refreshes = 0
let sentWith: string[] = []
const kept = new Map<string, string>()

const token = (name: string) => {
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: 'user-1', exp: 4102444800, name })}.c2ln`
}
const session = (name: string, expires_at: number) => ({
  access_token: token(name), refresh_token: `refresh-${name}`, token_type: 'bearer', expires_in: 3600, expires_at,
  user: { id: 'user-1', aud: 'authenticated', is_anonymous: true, app_metadata: {}, user_metadata: {}, created_at: '2026-01-01' }
})
const now = () => Math.floor(Date.now() / 1000)

beforeEach(async () => {
  status = 200
  refreshes = 0
  sentWith = []
  kept.clear()
  server = createServer((req, res) => {
    const auth = req.url!.startsWith('/auth/v1/')
    if (auth) refreshes++
    else sentWith.push(req.headers.authorization ?? '')
    res.writeHead(status, { 'content-type': status === 200 ? 'application/json' : 'text/html' })
    res.end(status !== 200 ? '<h1>paused</h1>'
      : JSON.stringify(auth ? session('new', now() + 3600) : { me: null }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('VITE_DEV_API', '')
  vi.stubEnv('VITE_SUPABASE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_x')
  // As much of a browser as supabase-js looks for.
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

/** The app, as it starts. */
async function start() {
  vi.resetModules()
  return (await import('../src/api')).api
}

test.each([540, 402])('an expired session outlives a server that answers %i, and works when it is back', async code => {
  kept.set('hc.auth', JSON.stringify(session('old', now() - 60)))
  status = code
  const api = await start()
  const changes: (string | null)[] = []
  api.onAuthChange(id => changes.push(id))
  const started = Date.now()
  await expect(api.userId()).rejects.toMatchObject({ code: 'SERVER_DOWN' })
  await expect(api.rpc('get_state')).rejects.toMatchObject({ code: 'SERVER_DOWN' })
  // Said at once, not after half a minute of retries.
  expect(Date.now() - started).toBeLessThan(5000)
  // Long enough for a refusal to have been acted on.
  await new Promise(r => setTimeout(r, 500))
  expect(refreshes).toBeGreaterThan(0)
  expect(JSON.parse(kept.get('hc.auth')!).refresh_token).toBe('refresh-old')
  expect(changes).not.toContain(null)

  status = 200
  const again = await start()
  expect(await again.userId()).toBe('user-1')
  expect(await again.rpc('get_state')).toEqual({ me: null })
  expect(sentWith.at(-1)).toBe(`Bearer ${token('new')}`)
})

test('with a session that is still good, a paused server is said to be one', async () => {
  kept.set('hc.auth', JSON.stringify(session('old', now() + 3600)))
  status = 540
  const api = await start()
  expect(await api.userId()).toBe('user-1')
  await expect(api.rpc('get_state')).rejects.toMatchObject({ code: 'SERVER_DOWN' })
  expect(kept.has('hc.auth')).toBe(true)
})

test('a refused refresh is still a sign-out', async () => {
  kept.set('hc.auth', JSON.stringify(session('old', now() - 60)))
  status = 400
  const api = await start()
  expect(await api.userId()).toBeNull()
})
