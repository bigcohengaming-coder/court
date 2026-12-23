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
  /** Null when there is no such user. */
  emailOf(id: string): Promise<string | null>
  signIn(email: string, password: string): Promise<Tokens>
  /** Supabase also ends every session of the user. */
  setPassword(id: string, password: string): Promise<unknown>
  /** Milliseconds, from any starting point. */
  now(): number
  sleep(ms: number): Promise<unknown>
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

/** What Supabase says of some users only. */
const CLOSED = ['user_banned', 'email_not_confirmed']
/** The least that a failed sign-in takes, which is more than Supabase normally needs. */
const FAILED_SIGN_IN_MS = 1000

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

const MIN_PASSWORD = 8
// bcrypt's limit, over which Supabase refuses.
const MAX_PASSWORD_BYTES = 72

/** Of an IPv6 address, the /64 network, within which one phone moves about freely. */
function networkOf(address: string) {
  if (!address.includes(':')) return address
  let short: string
  // Writes every form of an address in one way.
  try { short = new URL(`http://[${address}]`).hostname.slice(1, -1) } catch { return address }
  const [left, right = []] = short.split('::').map(half => half.split(':').filter(Boolean))
  const groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
  // An IPv4 address in IPv6 clothing, ::ffff:1.2.3.4.
  if (groups.slice(0, 6).join(':') === '0:0:0:0:0:ffff')
    return groups.slice(6).map(g => parseInt(g, 16)).flatMap(n => [n >> 8, n & 255]).join('.')
  return `${groups.slice(0, 4).join(':')}::/64`
}

/** Where the caller is, for the limits. The start of x-forwarded-for is whatever the caller wrote there. */
export const addressOf = (headers: Headers) =>
  networkOf(headers.get('cf-connecting-ip') ?? headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() ?? 'unknown')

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

/** Counts the call for the caller's address, with the database function that has the limit. */
async function limit(name: string, { headers, deps: { rpc }, salt }: Call) {
  if (!await rpc(name, { p_address_hash: await hash(`${salt} ${addressOf(headers)}`) })) throw refuse('over_request_rate_limit')
}

/** Random, so that it says nothing about the username. The database knows the domain too (010). */
const madeUpAddress = () => `${crypto.randomUUID()}@user.invalid`

async function check(call: Call) {
  const { body: { username }, deps: { rpc } } = call
  await limit('begin_check', call)
  if (!await rpc('username_free', { p_username: username })) throw refuse('USERNAME_TAKEN')
  return OK
}

async function create(call: Call) {
  const { body: { username, password }, deps: { rpc, createUser, deleteUser, log } } = call
  checkPassword(password)
  await check(call)
  await limit('begin_create', call)
  const id = await createUser(madeUpAddress(), password)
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

/** Nothing here may tell a username that nobody has from a wrong password: not the answer, and not
 * how long it takes, since Supabase is quicker with an address that it does not know. */
async function signIn(call: Call) {
  const { deps: { now, sleep } } = call
  // Not from when the request came: whoever sends its body slowly would have used up the wait.
  const started = now()
  try {
    return await trySignIn(call)
  } catch (e) {
    await sleep(Math.max(0, started + FAILED_SIGN_IN_MS - now()))
    throw e
  }
}

async function trySignIn(call: Call) {
  const { body: { username, password }, deps } = call
  // Before the username's own count, which an address over its limit must not use up.
  await limit('begin_sign_in_from', call)
  const { allowed, userId } = await deps.rpc('begin_sign_in', { p_username: username }).catch(e => {
    throw refusalOf(e) === 'BAD_USERNAME' ? refuse('invalid_credentials') : e
  })
  if (!allowed) throw refuse('over_request_rate_limit')
  if (!password) throw refuse('invalid_credentials')
  // For nobody's username the same calls are made, with a user and an address that do not exist, so
  // that Supabase being busy or down shows alike.
  const email = await deps.emailOf(userId ?? crypto.randomUUID())
  const { access_token, refresh_token } = await deps.signIn(email || madeUpAddress(), password).catch(e => {
    throw CLOSED.includes(e.code) ? refuse('invalid_credentials') : e
  })
  await deps.rpc('sign_in_ok', { p_username: username }).catch(e => deps.log(`sign_in: the count was not cleared: ${e.message}`))
  return { access_token, refresh_token }
}

async function resetPassword({ body: { memberId, password }, headers, deps }: Call) {
  const token = headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1]
  if (!token || !UUID.test(memberId)) throw refuse('NOT_ALLOWED')
  checkPassword(password)
  const id = await deps.rpcAs(token, 'check_password_reset', { p_member_id: memberId })
  await deps.setPassword(id, password)
  await deps.rpc('password_was_reset', { p_user_id: id })
    .catch(e => deps.log(`reset_password: the notifications were not ended: ${e.message}`))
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
