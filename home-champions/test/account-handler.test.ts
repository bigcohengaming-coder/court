import { expect, test, vi } from 'vitest'
import { addressOf, publishableKey, serve, serviceKey, type Deps } from '../supabase/functions/account/handler'

const TOKENS = { access_token: 'access', refresh_token: 'refresh' }
const refusal = (code: string) => Object.assign(new Error(`about ${code}`), { code })

/** A project where noa has the password `right-password`. `breaks` names the calls that fail, and how. */
function setup({ allowed = true, mayCreate = true, claimed = true, breaks = {} as Record<string, Error> } = {}) {
  const calls: [string, ...unknown[]][] = []
  const note = (name: string, ...args: unknown[]) => {
    calls.push([name, ...args])
    if (breaks[name]) throw breaks[name]
  }
  const deps: Deps = {
    async rpc(name, args) {
      note(name, args)
      if (args.p_username === '!') throw new Error('BAD_USERNAME')
      if (name === 'username_free') return args.p_username !== 'noa'
      if (name === 'begin_create') return mayCreate
      if (name === 'claim_username') return claimed
      if (name === 'begin_sign_in') return { allowed, userId: allowed && args.p_username === 'noa' ? 'noa-id' : null }
      return null
    },
    async rpcAs(token, name, args) { note(name, token, args); return 'noa-id' },
    async createUser(email, password) { note('createUser', email, password); return 'new-id' },
    async deleteUser(id) { note('deleteUser', id) },
    async emailOf(id) { note('emailOf', id); return 'secret@home.example' },
    async signIn(email, password) {
      note('signIn', email, password)
      if (password !== 'right-password') throw refusal('invalid_credentials')
      return TOKENS
    },
    async setPassword(id, password) { note('setPassword', id, password) },
    log: vi.fn()
  }
  return { deps, calls, names: () => calls.map(c => c[0]) }
}

const post = (body: unknown, headers: Record<string, string> = {}) => new Request('https://x.supabase.co/functions/v1/account', {
  method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '1.2.3.4', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body)
})
async function ask(t: ReturnType<typeof setup>, body: unknown, headers?: Record<string, string>) {
  const res = await serve(post(body, headers), t.deps, 'salt')
  return { status: res.status, body: await res.json() }
}
const said = (error: string) => ({ status: 200, body: { error } })
const OK = { status: 200, body: { ok: true } }

// ------------------------------------------------------------------------- check

test('check says whether a username can be had', async () => {
  const t = setup()
  expect(await ask(t, { action: 'check', username: 'Dan' })).toEqual(OK)
  expect(t.calls).toEqual([['username_free', { p_username: 'Dan' }]])
  expect(await ask(t, { action: 'check', username: 'noa' })).toEqual(said('USERNAME_TAKEN'))
  expect(await ask(t, { action: 'check', username: '!' })).toEqual(said('BAD_USERNAME'))
})

// ------------------------------------------------------------------------- create

const create = { action: 'create', username: 'Dan', password: 'right-password' }

test('create makes a user at a random address that cannot exist, and claims the username for them', async () => {
  const t = setup()
  expect(await ask(t, create)).toEqual(OK)
  await ask(t, create)
  const made = t.calls.filter(c => c[0] === 'createUser')
  for (const [, email, password] of made) {
    expect(email).toMatch(/^[0-9a-f-]{36}@user\.invalid$/)
    expect(password).toBe('right-password')
  }
  expect(made[0][1]).not.toBe(made[1][1])
  expect(t.calls).toContainEqual(['claim_username', { p_user_id: 'new-id', p_username: 'Dan' }])
  expect(t.names()).not.toContain('deleteUser')
})

test('create refuses before it makes anyone', async () => {
  for (const [body, options, error] of [
    [{ ...create, username: '!' }, {}, 'BAD_USERNAME'],
    [{ ...create, username: 'noa' }, {}, 'USERNAME_TAKEN'],
    [{ ...create, password: 'seven77' }, {}, 'weak_password'],
    [create, { mayCreate: false }, 'over_request_rate_limit']
  ] as const) {
    const t = setup(options)
    expect(await ask(t, body)).toEqual(said(error))
    expect(t.names()).not.toContain('createUser')
  }
})

test('a password that Supabase finds weak is said to be, and nothing is claimed', async () => {
  const t = setup({ breaks: { createUser: refusal('weak_password') } })
  expect(await ask(t, create)).toEqual(said('weak_password'))
  expect(t.names()).not.toContain('claim_username')
})

test('a user whose username was claimed by another meanwhile is deleted', async () => {
  const t = setup({ claimed: false })
  expect(await ask(t, create)).toEqual(said('USERNAME_TAKEN'))
  expect(t.calls.at(-1)).toEqual(['deleteUser', 'new-id'])
})

test('so is one for whom claiming failed, and a failed deletion changes no answer', async () => {
  const broken = setup({ breaks: { claim_username: new Error('down') } })
  expect(await ask(broken, create)).toEqual({ status: 500, body: { error: 'UNKNOWN' } })
  expect(broken.calls.at(-1)).toEqual(['deleteUser', 'new-id'])
  const stuck = setup({ claimed: false, breaks: { deleteUser: new Error('down') } })
  expect(await ask(stuck, create)).toEqual(said('USERNAME_TAKEN'))
  expect(stuck.deps.log).toHaveBeenCalledWith(expect.stringContaining('new-id'))
})

test('users are counted by a hash of the address they come from', async () => {
  const hashFrom = async (headers: Record<string, string>) => {
    const t = setup()
    await ask(t, create, headers)
    return (t.calls.find(c => c[0] === 'begin_create')![1] as any).p_address_hash as string
  }
  const here = await hashFrom({})
  expect(here).toMatch(/^[0-9a-f]{64}$/)
  expect(await hashFrom({ 'x-forwarded-for': '9.9.9.9' })).toBe(here)
  expect(await hashFrom({ 'cf-connecting-ip': '1.2.3.5' })).not.toBe(here)
})

test('the address is the one the platform saw, not one that the caller wrote', () => {
  const of = (headers: Record<string, string>) => addressOf(new Headers(headers))
  expect(of({ 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '6.6.6.6' })).toBe('1.2.3.4')
  expect(of({ 'x-forwarded-for': '6.6.6.6, 1.2.3.4' })).toBe('1.2.3.4')
  expect(of({})).toBe('unknown')
})

// ------------------------------------------------------------------------- sign_in

const signIn = { action: 'sign_in', username: ' NOA', password: 'right-password' }

test('sign_in answers with a session and nothing else, and clears the count', async () => {
  const t = setup()
  t.deps.signIn = async () => ({ ...TOKENS, user: { email: 'secret@home.example' } })
  expect(await ask(t, { ...signIn, username: 'noa' })).toEqual({ status: 200, body: TOKENS })
  expect(t.calls.at(-1)).toEqual(['sign_in_ok', { p_username: 'noa' }])
})

test('an unknown username, a wrong password and an impossible username get the same answer', async () => {
  for (const wrong of [{ username: 'nobody' }, { username: 'noa', password: 'wrong-password' }, { username: '!' }, { username: 'noa', password: '' },
    { username: 'noa', password: 'a'.repeat(100) }]) {
    const t = setup()
    expect(await ask(t, { ...signIn, ...wrong })).toEqual(said('invalid_credentials'))
    expect(t.names()).toContain('begin_sign_in')
    expect(t.names()).not.toContain('sign_in_ok')
  }
})

test('over the limit the password is not tried', async () => {
  const t = setup({ allowed: false })
  expect(await ask(t, { ...signIn, username: 'noa' })).toEqual(said('over_request_rate_limit'))
  expect(t.names()).toEqual(['begin_sign_in'])
})

test('Supabase\'s own limit is passed on, and a count that cannot be cleared keeps nobody out', async () => {
  const limited = setup({ breaks: { signIn: refusal('over_request_rate_limit') } })
  expect(await ask(limited, { ...signIn, username: 'noa' })).toEqual(said('over_request_rate_limit'))
  const stuck = setup({ breaks: { sign_in_ok: new Error('down') } })
  expect((await ask(stuck, { ...signIn, username: 'noa' })).body).toEqual(TOKENS)
})

// ------------------------------------------------------------------------- reset_password

const reset = { action: 'reset_password', memberId: 'member-1', password: 'right-password' }
const asParent = { authorization: 'Bearer parent-token' }

test('reset_password asks the database as the caller, then sets the password', async () => {
  const t = setup()
  expect(await ask(t, reset, asParent)).toEqual(OK)
  expect(t.calls).toEqual([
    ['check_password_reset', 'parent-token', { p_member_id: 'member-1' }], ['setPassword', 'noa-id', 'right-password']])
})

test('reset_password sets nothing for whoever may not, nor a weak password', async () => {
  for (const [body, headers, breaks, error] of [
    [reset, {}, {}, 'NOT_ALLOWED'],
    [reset, asParent, { check_password_reset: new Error('NOT_ALLOWED') }, 'NOT_ALLOWED'],
    [reset, asParent, { check_password_reset: new Error('PARENT_LOCKED') }, 'PARENT_LOCKED'],
    [{ ...reset, password: 'seven77' }, asParent, {}, 'weak_password']
  ] as [object, Record<string, string>, Record<string, Error>, string][]) {
    const t = setup({ breaks })
    expect(await ask(t, body, headers)).toEqual(said(error))
    expect(t.names()).not.toContain('setPassword')
  }
  const weak = setup({ breaks: { setPassword: refusal('weak_password') } })
  expect(await ask(weak, reset, asParent)).toEqual(said('weak_password'))
})

// ------------------------------------------------------------------------- the rest

test('what makes no sense is refused', async () => {
  for (const body of ['', 'not json', 'null', '[]', {}, { action: 'toString' }, { action: 'check' }, { action: 'check', username: 5 },
    { action: 'create', username: 'dan' }, { action: 'reset_password', password: 'right-password' },
    // More than bcrypt, and so Supabase, takes. A Hebrew letter is two bytes.
    { ...create, password: 'a'.repeat(73) }, { ...create, password: 'א'.repeat(37) }]) {
    const t = setup()
    expect(await ask(t, body, asParent), JSON.stringify(body)).toEqual({ status: 400, body: { error: 'BAD_INPUT' } })
    expect(t.calls).toEqual([])
  }
})

test('browsers may call from the app\'s address, and only POST does anything', async () => {
  const t = setup()
  const at = 'https://x.supabase.co/functions/v1/account'
  const preflight = await serve(new Request(at, { method: 'OPTIONS' }), t.deps, 'salt')
  expect(preflight.status).toBe(204)
  const answers = [preflight, await serve(post({ action: 'check', username: 'noa' }), t.deps, 'salt'), await serve(post(''), t.deps, 'salt')]
  for (const { headers } of answers) {
    expect(headers.get('access-control-allow-origin')).toBe('*')
    for (const name of ['authorization', 'apikey', 'content-type']) expect(headers.get('access-control-allow-headers')).toContain(name)
  }
  expect(answers[1].headers.get('cache-control')).toBe('no-store')
  expect((await serve(new Request(at), t.deps, 'salt')).status).toBe(405)
})

test('a failure tells the caller nothing, and the log no password, email or token', async () => {
  for (const [name, body] of [['signIn', { ...signIn, username: 'noa' }], ['createUser', create], ['setPassword', reset]] as const) {
    const t = setup({ breaks: { [name]: new Error('database is down') } })
    expect(await ask(t, body, asParent)).toEqual({ status: 500, body: { error: 'UNKNOWN' } })
    const lines = vi.mocked(t.deps.log).mock.calls.flat().join()
    expect(lines).toContain('database is down')
    for (const secret of ['right-password', 'secret@home.example', 'parent-token', '@user.invalid']) expect(lines).not.toContain(secret)
  }
})

test('each key is the new default one, else the legacy one', () => {
  for (const [key, names, legacy] of [
    [serviceKey, 'SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'],
    [publishableKey, 'SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY']] as const) {
    const env = (vars: Record<string, string>) => (name: string) => vars[name]
    expect(key(env({ [legacy]: 'legacy', [names]: '{"default":"sb_x","other":"y"}' }))).toBe('sb_x')
    for (const none of ['', '{}', 'not json', 'null']) expect(key(env({ [legacy]: 'legacy', [names]: none }))).toBe('legacy')
    expect(key(env({ [legacy]: 'legacy' }))).toBe('legacy')
  }
})
