// The Supabase half of src/api.ts, with the client stood in for.
import { beforeEach, expect, test, vi } from 'vitest'

const auth = {
  signUp: vi.fn(),
  resend: vi.fn(),
  signInWithPassword: vi.fn(),
  setSession: vi.fn(),
  getSession: vi.fn(),
  signOut: vi.fn()
}
const createClient = vi.fn((_url: string, _key: string, _options: any) => ({ auth }))
vi.mock('@supabase/supabase-js', () => ({ createClient, isAuthRetryableFetchError: () => false }))

async function load() {
  vi.resetModules()
  vi.stubEnv('VITE_DEV_API', '')
  vi.stubEnv('VITE_SUPABASE_URL', 'https://x.supabase.co')
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_x')
  vi.stubGlobal('location', { origin: 'https://home.example' })
  return (await import('../src/api')).api
}

beforeEach(() => vi.clearAllMocks())

const answer = (data: object, error: object | null = null) => auth.signUp.mockResolvedValue({ data, error })

test('a sign-up with a session is signed in', async () => {
  answer({ session: {}, user: { identities: [{}] } })
  expect(await (await load()).signUp('a@b.co', 'password-123')).toBe('in')
  expect(auth.signUp).toHaveBeenCalledWith(
    { email: 'a@b.co', password: 'password-123', options: { emailRedirectTo: 'https://home.example' } })
})

test('without a session the email has to be confirmed first', async () => {
  answer({ session: null, user: { identities: [{}] } })
  expect(await (await load()).signUp('a@b.co', 'password-123')).toBe('confirm')
})

test('a user with no identities is an address that is already registered', async () => {
  answer({ session: null, user: { identities: [] } })
  await expect((await load()).signUp('a@b.co', 'password-123')).rejects.toMatchObject({ code: 'user_already_exists' })
})

test.each(['over_email_send_rate_limit', 'email_address_not_authorized'])('%s keeps its code', async code => {
  answer({ session: null, user: null }, { message: 'refused', status: 429, code })
  await expect((await load()).signUp('a@b.co', 'password-123')).rejects.toMatchObject({ code })
})

test('resending asks for the sign-up mail again, back to this site', async () => {
  auth.resend.mockResolvedValue({ error: null })
  await (await load()).resend('a@b.co')
  expect(auth.resend).toHaveBeenCalledWith(
    { type: 'signup', email: 'a@b.co', options: { emailRedirectTo: 'https://home.example' } })
})

test('the client leaves the address alone, so that opening the emailed link signs nothing in', async () => {
  auth.signInWithPassword.mockResolvedValue({ error: null })
  await (await load()).signIn('a@b.co', 'password-123')
  expect(createClient.mock.calls[0][2].auth).toMatchObject({ detectSessionInUrl: false, flowType: 'implicit' })
})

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

test('a new user is made and signed in', async () => {
  const calls = answering({ ok: true }, NOA)
  await (await load()).createUser('noa', 'password-123')
  expect(calls.map(c => c.body)).toEqual([
    { action: 'create', username: 'noa', password: 'password-123' }, { action: 'sign_in', username: 'noa', password: 'password-123' }])
  expect(auth.setSession).toHaveBeenCalledWith(NOA)
})

test('making a user again after a lost answer signs in to it', async () => {
  answering(new TypeError('Failed to fetch'), { error: 'USERNAME_TAKEN' }, NOA)
  const api = await load()
  await expect(api.createUser('noa', 'password-123')).rejects.toMatchObject({ code: 'OFFLINE' })
  await api.createUser('noa', 'password-123')
  expect(auth.setSession).toHaveBeenCalledWith(NOA)
})

test('a username that is somebody else\'s is taken', async () => {
  answering({ error: 'USERNAME_TAKEN' }, { error: 'invalid_credentials' })
  await expect((await load()).createUser('noa', 'password-123')).rejects.toMatchObject({ code: 'USERNAME_TAKEN' })
  expect(auth.setSession).not.toHaveBeenCalled()
})

test('any other refusal to make a user is said as it is', async () => {
  const calls = answering({ error: 'weak_password' }, { error: 'USERNAME_TAKEN' }, { error: 'over_request_rate_limit' })
  const api = await load()
  await expect(api.createUser('noa', 'password')).rejects.toMatchObject({ code: 'weak_password' })
  expect(calls).toHaveLength(1)
  await expect(api.createUser('noa', 'password')).rejects.toMatchObject({ code: 'over_request_rate_limit' })
})

test('signing in: a username goes to the function, an email straight to Supabase', async () => {
  const calls = answering(NOA)
  auth.signInWithPassword.mockResolvedValue({ error: null })
  const api = await load()
  await api.signIn(' נועה ', 'password-123')
  expect(calls[0].body).toEqual({ action: 'sign_in', username: ' נועה ', password: 'password-123' })
  expect(auth.setSession).toHaveBeenCalledWith(NOA)
  await api.signIn(' a@b.co ', 'password-123')
  expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: 'a@b.co', password: 'password-123' })
  expect(calls).toHaveLength(1)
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

test('signing out is of this phone only, and works with no connection', async () => {
  auth.signOut.mockResolvedValue({ error: { message: 'Failed to fetch', status: 0 } })
  await (await load()).signOut()
  expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
})

test('a made-up address is not shown as an account', async () => {
  const api = await load()
  signedInAs({ id: 'mom', email: 'mom@home.example' })
  expect(await api.account()).toBe('mom@home.example')
  signedInAs({ id: 'noa', email: '5b0c@user.invalid' })
  expect(await api.account()).toBeNull()
  signedInAs(null)
  expect(await api.account()).toBeNull()
})
