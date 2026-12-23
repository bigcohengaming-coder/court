// What one call of `account` does: usernames, which Supabase itself does not know.
// Imports nothing from Deno, so that it can be tested.

type Tokens = { access_token: string; refresh_token: string }

/** Each throws on failure: with the `code` that Supabase gave, or the database's code as its message. */
export type Deps = {
  /** A database function, as the service role. */
  rpc(name: string, args: Record<string, unknown>): Promise<any>
  /** A database function, as the user whose token this is. */
  rpcAs(token: string, name: string, args: Record<string, unknown>): Promise<any>
  /** Makes a confirmed user, and answers with the id. */
  createUser(email: string, password: string): Promise<string>
  deleteUser(id: string): Promise<unknown>
  emailOf(id: string): Promise<string | null>
  signIn(email: string, password: string): Promise<Tokens>
  setPassword(id: string, password: string): Promise<unknown>
  log(line: string): void
}

type Env = (name: string) => string | undefined

/** The new default key out of a JSON dictionary, else the legacy one, which stops working after 2026. */
function projectKey(env: Env, names: string, legacy: string): string {
  try {
    const key = JSON.parse(env(names) ?? '')?.default
    if (typeof key === 'string' && key) return key
  } catch { /* not there, or not JSON */ }
  return env(legacy) ?? ''
}
export const serviceKey = (env: Env) => projectKey(env, 'SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY')
export const publishableKey = (env: Env) => projectKey(env, 'SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY')

/** What a caller is told. Anything else that goes wrong is only logged. */
const REFUSALS = ['BAD_USERNAME', 'USERNAME_TAKEN', 'weak_password', 'invalid_credentials', 'over_request_rate_limit',
  'NOT_ALLOWED', 'PARENT_LOCKED', 'BAD_INPUT']
const refuse = (code: string) => Object.assign(new Error(code), { code })
const refusalOf = (e: unknown) => {
  const { code, message } = e as { code?: string; message?: string }
  return REFUSALS.find(r => r === code || r === message)
}

const MIN_PASSWORD = 8
// bcrypt's limit, over which Supabase refuses.
const MAX_PASSWORD_BYTES = 72

/** The caller's network address. The start of x-forwarded-for is whatever the caller wrote there. */
export const addressOf = (headers: Headers) =>
  headers.get('cf-connecting-ip') ?? headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() ?? 'unknown'

async function hash(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('')
}

type Body = { username: string; password: string; memberId: string }
type Call = { body: Body; headers: Headers; deps: Deps; salt: string }

const OK = { ok: true }

/** For a password that is being set. */
function checkPassword(password: string) {
  if (password.length < MIN_PASSWORD) throw refuse('weak_password')
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) throw refuse('BAD_INPUT')
}

async function check({ body: { username }, deps: { rpc } }: Call) {
  if (!await rpc('username_free', { p_username: username })) throw refuse('USERNAME_TAKEN')
  return OK
}

async function create(call: Call) {
  const { body: { username, password }, headers, deps: { rpc, createUser, deleteUser, log }, salt } = call
  checkPassword(password)
  await check(call)
  if (!await rpc('begin_create', { p_address_hash: await hash(`${salt} ${addressOf(headers)}`) })) throw refuse('over_request_rate_limit')
  // Random, so that it says nothing about the username. The database knows the domain too (010).
  const id = await createUser(`${crypto.randomUUID()}@user.invalid`, password)
  let claimed = false
  try {
    claimed = await rpc('claim_username', { p_user_id: id, p_username: username })
  } finally {
    // Nobody could sign in to it. If it was claimed after all, that goes with it.
    if (!claimed) await deleteUser(id).catch(e => log(`create: user ${id} was left behind: ${e.message}`))
  }
  if (!claimed) throw refuse('USERNAME_TAKEN')
  return OK
}

/** A username that nobody has, or could have, is answered as a wrong password is. */
async function signIn({ body: { username, password }, deps }: Call) {
  const { allowed, userId } = await deps.rpc('begin_sign_in', { p_username: username }).catch(e => {
    throw refusalOf(e) === 'BAD_USERNAME' ? refuse('invalid_credentials') : e
  })
  if (!allowed) throw refuse('over_request_rate_limit')
  const email = userId && await deps.emailOf(userId)
  if (!email || !password) throw refuse('invalid_credentials')
  const { access_token, refresh_token } = await deps.signIn(email, password)
  await deps.rpc('sign_in_ok', { p_username: username }).catch(e => deps.log(`sign_in: the count was not cleared: ${e.message}`))
  return { access_token, refresh_token }
}

async function resetPassword({ body: { memberId, password }, headers, deps }: Call) {
  const token = headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1]
  if (!token) throw refuse('NOT_ALLOWED')
  checkPassword(password)
  await deps.setPassword(await deps.rpcAs(token, 'check_password_reset', { p_member_id: memberId }), password)
  return OK
}

/** What each action does, and the texts it needs. */
const ACTIONS = new Map<unknown, { run(call: Call): Promise<object>; needs: (keyof Body)[] }>([
  ['check', { run: check, needs: ['username'] }],
  ['create', { run: create, needs: ['username', 'password'] }],
  ['sign_in', { run: signIn, needs: ['username', 'password'] }],
  ['reset_password', { run: resetPassword, needs: ['memberId', 'password'] }]
])

// The app is on another domain. No cookies are involved, so any may call.
const HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
  'cache-control': 'no-store'
}
const answer = (status: number, body: object) => Response.json(body, { status, headers: HEADERS })

/** `salt` keeps the stored address hashes from being guessed back. */
export async function serve(request: Request, deps: Deps, salt: string): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS })
  if (request.method !== 'POST') return answer(405, { error: 'BAD_INPUT' })

  const body = await request.json().catch(() => null)
  const action = ACTIONS.get(body?.action)
  if (!action?.needs.every(name => typeof body[name] === 'string')) return answer(400, { error: 'BAD_INPUT' })
  try {
    return answer(200, await action.run({ body, headers: request.headers, deps, salt }))
  } catch (e) {
    const error = refusalOf(e)
    if (error) return answer(error === 'BAD_INPUT' ? 400 : 200, { error })
    deps.log(`${body.action}: ${(e as Error).message}`)
    return answer(500, { error: 'UNKNOWN' })
  }
}
