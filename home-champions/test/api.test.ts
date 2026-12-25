// The Supabase half of src/api.ts, with the client stood in for.
import { beforeEach, expect, test, vi } from 'vitest'

const auth = {
  setSession: vi.fn(),
  getSession: vi.fn(),
  onAuthStateChange: vi.fn()
}
const createClient = vi.fn((_url: string, _key: string, _options: any) => ({ auth }))
vi.mock('@supabase/supabase-js', () => ({ createClient, isAuthRetryableFetchError: () => false }))

async function load() {
  vi.resetModules()
  vi.stubEnv('VITE_DEV_API', '')
  vi.stubEnv('VITE_SUPABASE_URL', 'https://x.supabase.co')
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_x')
  vi.stubGlobal('location', { origin: 'https://home.example', pathname: '/', search: '', hash: '' })
  return (await import('../src/api')).api
}

beforeEach(() => vi.clearAllMocks())

// ------------------------------------------------------------------------- usernames

const NOA = { access_token: 'access', refresh_token: 'refresh' }

/** The account function, answering each call with the next of these: a body, or a failure. */
function answering(...answers: (object | number | Error)[]) {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) })
    const next = answers.shift()!
    if (next instanceof Error) throw next
    return typeof next === 'number' ? new Response('<h1>no</h1>', { status: next }) : Response.json(next)
  })
  auth.setSession.mockResolvedValue({ error: null })
  return calls
}
const signedInAs = (user: object | null) =>
  auth.getSession.mockResolvedValue({ data: { session: user && { access_token: 'mine', user } }, error: null })

test('a username is checked without anyone\'s token', async () => {
  const calls = answering({ ok: true }, { error: 'USERNAME_TAKEN' }, { error: 'BAD_USERNAME' })
  const api = await load()
  await api.checkUsername('נועה')
  expect(calls[0]).toEqual({ url: 'https://x.supabase.co/functions/v1/account',
    headers: { 'content-type': 'application/json', apikey: 'sb_publishable_x' }, body: { action: 'check', username: 'נועה' } })
  await expect(api.checkUsername('noa')).rejects.toMatchObject({ code: 'USERNAME_TAKEN' })
  await expect(api.checkUsername('!')).rejects.toMatchObject({ code: 'BAD_USERNAME' })
})

test('signing in goes to the function, whatever was typed', async () => {
  const calls = answering(NOA, { error: 'invalid_credentials' })
  const api = await load()
  await api.signIn(' נועה ', 'password-123')
  expect(calls[0].body).toEqual({ action: 'sign_in', username: ' נועה ', password: 'password-123' })
  expect(auth.setSession).toHaveBeenCalledWith(NOA)
  await expect(api.signIn('a@b.co', 'password-123')).rejects.toMatchObject({ code: 'invalid_credentials' })
  expect(calls[1].body.username).toBe('a@b.co')
})

test('the client signs nobody in from a link, and what comes back from Google needs a secret of this phone', async () => {
  await (await load()).userId().catch(() => {})
  expect(createClient.mock.calls[0][2].auth).toMatchObject({ detectSessionInUrl: false, flowType: 'pkce' })
})

test('a session that cannot be kept is not a sign-in', async () => {
  answering(NOA)
  auth.setSession.mockResolvedValue({ error: { message: 'Failed to fetch', status: 0 } })
  await expect((await load()).signIn('noa', 'password-123')).rejects.toMatchObject({ code: 'OFFLINE' })
})

test('a new password is set with the parent\'s own token', async () => {
  const calls = answering({ ok: true }, { error: 'PARENT_LOCKED' })
  signedInAs({ id: 'mom' })
  const api = await load()
  await api.resetPassword('member-1', 'password-123')
  expect(calls[0]).toMatchObject({ headers: { authorization: 'Bearer mine' },
    body: { action: 'reset_password', memberId: 'member-1', password: 'password-123' } })
  await expect(api.resetPassword('member-1', 'password-123')).rejects.toMatchObject({ code: 'PARENT_LOCKED' })
  signedInAs(null)
  await expect(api.resetPassword('member-1', 'password-123')).rejects.toMatchObject({ code: 'NOT_ALLOWED' })
  expect(calls).toHaveLength(2)
})

test.each([[540, 'SERVER_DOWN'], [503, 'SERVER_DOWN'], [500, 'UNKNOWN'], [404, 'UNKNOWN']])(
  'the function answering %i is %s', async (status, code) => {
    answering(status)
    await expect((await load()).checkUsername('noa')).rejects.toMatchObject({ code })
  })
