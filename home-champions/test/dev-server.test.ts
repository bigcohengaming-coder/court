import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startDevServer } from './dev-server.ts'

let server: Awaited<ReturnType<typeof startDevServer>>
beforeAll(async () => { server = await startDevServer({ port: 0, pgUrl: process.env.HC_PG_URL }) })
afterAll(() => server.close())

const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(server.url + path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body)
  })
  return { status: res.status, body: await res.json() as any }
}
const as = (id: string) => ({ 'x-dev-user': id })
const openHome = (id: string) => post('/rpc/create_household', { p_name: 'הבית', p_owner_name: 'אמא', p_pin: '1234' }, as(id))
/** Someone who has an account already. */
const user = async (username = `user-${randomUUID().slice(0, 8)}`, more = {}): Promise<string> =>
  (await post('/test/user', { username, ...more })).body.userId
const account = (body: object, headers = {}) => post('/functions/v1/account', body, headers)

describe('dev server', () => {
  it('runs RPCs as the calling user and reports the raised code', async () => {
    const id = await user()
    expect((await openHome(id)).status).toBe(200)
    expect((await post('/rpc/get_state', {}, as(id))).body.me.name).toBe('אמא')
    expect(await openHome(id)).toEqual({ status: 400, body: { message: 'BAD_STATE' } })
    expect((await post('/rpc/get_state', {})).status).toBe(400)
  })

  it('sends the home\'s changes to its listeners', async () => {
    const id = await user()
    await openHome(id)
    const { syncKey } = (await post('/rpc/get_state', {}, as(id))).body.household
    const abort = new AbortController()
    const res = await fetch(`${server.url}/events?topic=house:${syncKey}`, { signal: abort.signal })
    const reader = res.body!.getReader()
    await post('/rpc/parent_unlock', { p_pin: '1234' }, as(id))
    let text = ''
    while (!text.includes('event: changed')) text += new TextDecoder().decode((await reader.read()).value)
    abort.abort()
  })

  // ----------------------------------------------------------------------- codes by email

  const ask = (email: string) => post('/auth/v1/otp', { email, create_user: true })
  const verify = (email: string, token: string) => post('/auth/v1/verify', { email, token, type: 'email' })
  /** The last code that was sent there. */
  const codeOf = async (email: string): Promise<string> => (await post('/test/code', { email })).body.code
  const later = (seconds: number) => post('/test/later', { seconds })
  const session = async (email: string) => {
    expect((await ask(email)).status).toBe(200)
    return (await verify(email, await codeOf(email))).body
  }
  const EXPIRED = { status: 403, body: { code: 'otp_expired', message: 'Token has expired or is invalid' } }

  it('sends a code, which signs in once', async () => {
    expect(await ask('Noa@example.com')).toEqual({ status: 200, body: {} })
    const code = await codeOf('noa@example.com')
    expect(code).toMatch(/^\d{6}$/)
    expect(await verify('noa@example.com', code === '000000' ? '000001' : '000000')).toEqual(EXPIRED)
    const { status, body } = await verify('noa@example.com', code)
    expect(status).toBe(200)
    expect(body.user).toMatchObject({ email: 'noa@example.com', email_confirmed_at: expect.any(String) })
    expect(body.access_token).toBe(`dev-${body.user.id}`)
    expect(await verify('noa@example.com', code)).toEqual(EXPIRED)
    await later(60)
    // The same person the next time.
    expect((await session('noa@example.com')).user.id).toBe(body.user.id)
    expect((await session('dan@example.com')).user.id).not.toBe(body.user.id)
  })

  it('a new code takes a minute, and ends the one before it; an hour ends any', async () => {
    const email = 'gal@example.com'
    await ask(email)
    const first = await codeOf(email)
    await later(59)
    expect(await ask(email)).toMatchObject({ status: 429, body: { code: 'over_email_send_rate_limit' } })
    expect(await codeOf(email)).toBe(first)
    await later(1)
    expect((await ask(email)).status).toBe(200)
    const second = await codeOf(email)
    expect(second).not.toBe(first)
    expect(await verify(email, first)).toEqual(EXPIRED)
    await later(3600)
    expect(await verify(email, second)).toEqual(EXPIRED)
    expect((await session(email)).user.email).toBe(email)
  })

  it('refuses what is not an address, and other kinds of codes', async () => {
    expect(await ask('noa')).toMatchObject({ status: 400, body: { code: 'validation_failed' } })
    expect(await verify('nobody@example.com', '123456')).toEqual(EXPIRED)
    await ask('kind@example.com')
    expect((await post('/auth/v1/verify', { email: 'kind@example.com', token: await codeOf('kind@example.com'), type: 'sms' })).status).toBe(400)
  })

  it('takes a new user from the code to a home, and signs them in with the password they chose', async () => {
    const { user: { id } } = await session('tamar@example.com')
    expect((await openHome(id)).body.message).toBe('NOT_ALLOWED')
    const password = { password: 'password-123' }
    expect((await post('/auth/v1/user', password, as(id))).status).toBe(200)
    // As Supabase answers to the password that is set already.
    expect(await post('/auth/v1/user', password, as(id))).toMatchObject({ status: 422, body: { code: 'same_password' } })
    expect((await post('/rpc/create_account', { p_username: 'Tamar', p_name: 'תמר' }, as(id))).body).toEqual({ ok: true })
    expect((await openHome(id)).status).toBe(200)
    expect((await account({ action: 'sign_in', username: 'tamar', ...password })).body.access_token).toBe(`dev-${id}`)
    expect((await account({ action: 'create', username: 'dan', ...password })).status).toBe(400)
  })

  it('a user made with Google is the same user with a code', async () => {
    const id = await user('ronit', { email: 'ronit@example.com', provider: 'google' })
    expect((await session('ronit@example.com')).user.id).toBe(id)
  })

  it('someone who took an address without confirming it has no account, until its owner comes', async () => {
    const id = (await post('/test/user', { email: 'taken@example.com', password: 'of-a-stranger', confirmed: false })).body.userId
    expect((await post('/rpc/create_account', { p_username: 'taken', p_name: 'x' }, as(id))).body.message).toBe('NOT_ALLOWED')
    expect((await session('taken@example.com')).user.id).toBe(id)
    expect((await post('/rpc/create_account', { p_username: 'taken', p_name: 'x' }, as(id))).body).toEqual({ ok: true })
  })

  it('a new password set by a parent signs that user out everywhere, and nobody else', async () => {
    const noa = { username: 'noa', password: 'password-123' }
    const id = await user('Noa', { password: noa.password })
    const mom = await user()
    const { access_token } = (await account({ action: 'sign_in', ...noa, username: ' noa ' })).body
    expect(access_token).toBe(`dev-${id}`)
    expect((await account({ action: 'sign_in', ...noa, password: 'password-124' })).body).toEqual({ error: 'invalid_credentials' })

    const { join_code } = (await openHome(mom)).body
    expect((await post('/rpc/join_household', { p_code: join_code, p_name: 'נועה' }, as(id))).body).toEqual({ ok: true })
    await post('/rpc/parent_unlock', { p_pin: '1234' }, as(mom))
    const memberId = (await post('/rpc/get_state', {}, as(mom))).body.members.find((m: any) => m.username === 'noa').id
    const reset = { action: 'reset_password', memberId, password: 'password-456' }
    const asMom = { authorization: `Bearer dev-${mom}` }
    expect((await account(reset, asMom)).body).toEqual({ error: 'NOT_ALLOWED' })
    await post('/rpc/decide_member', { p_member_id: memberId, p_approve: true, p_role: 'child', p_gender: 'female' }, as(mom))
    expect((await account(reset)).body).toEqual({ error: 'NOT_ALLOWED' })
    expect((await account(reset, asMom)).body).toEqual({ ok: true })
    expect((await account({ action: 'sign_in', ...noa })).body).toEqual({ error: 'invalid_credentials' })

    expect(await post('/rpc/get_state', {}, as(id))).toMatchObject({ status: 401, body: { message: 'NOT_ALLOWED' } })
    expect((await account(reset, { authorization: `Bearer ${access_token}` })).body).toEqual({ error: 'NOT_ALLOWED' })
    const again = (await account({ action: 'sign_in', ...noa, password: 'password-456' })).body.access_token
    expect((await post('/rpc/get_state', {}, as(again.replace('dev-', '')))).body.me.name).toBe('נועה')
    expect((await post('/rpc/get_state', {}, as(mom))).status).toBe(200)
  })

  it('runs set-up SQL and resets to empty', async () => {
    await openHome(await user())
    const count = async () => (await post('/test/sql', { sql: 'select count(*)::int n from households' })).body[0].n
    expect(await count()).toBeGreaterThan(0)
    await post('/test/reset', {})
    expect(await count()).toBe(0)
  })

  it('refuses other web sites and other host names', async () => {
    const foreign = await post('/test/sql', { sql: 'select 1' }, { origin: 'https://example.com' })
    expect(foreign.status).toBe(403)
    // A name of someone's own pointing at 127.0.0.1. fetch will not set Host, so go lower.
    const status = await new Promise(resolve =>
      request(server.url + '/test/reset', { method: 'POST', headers: { host: 'example.com' } }, r => resolve(r.statusCode)).end())
    expect(status).toBe(403)
  })
})
