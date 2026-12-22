// The Supabase half of src/api.ts, with the client stood in for.
import { beforeEach, expect, test, vi } from 'vitest'

const auth = {
  signUp: vi.fn(),
  resend: vi.fn(),
  signInWithPassword: vi.fn()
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
