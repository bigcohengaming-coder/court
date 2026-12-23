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
const openHome = (id: string, p_username = `mom-${id.slice(0, 8)}`) =>
  post('/rpc/create_household', { p_name: 'הבית', p_owner_name: 'אמא', p_pin: '1234', p_username }, as(id))
const account = (body: object, headers = {}) => post('/functions/v1/account', body, headers)

describe('dev server', () => {
  it('runs RPCs as the calling user and reports the raised code', async () => {
    const id = randomUUID()
    expect((await openHome(id)).status).toBe(200)
    expect((await post('/rpc/get_state', {}, as(id))).body.me.name).toBe('אמא')
    expect(await openHome(id)).toEqual({ status: 400, body: { message: 'BAD_STATE' } })
    expect((await post('/rpc/get_state', {})).status).toBe(400)
  })

  it('sends the home\'s changes to its listeners', async () => {
    const id = randomUUID()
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

  it('keeps accounts for email sign-in', async () => {
    const mom = { email: 'a@example.com', password: 'secret1' }
    const made = await post('/auth', { action: 'signUp', ...mom })
    expect(await post('/auth', { action: 'signIn', ...mom })).toEqual(made)
    expect((await post('/auth', { action: 'signUp', ...mom })).body.code).toBe('user_already_exists')
    expect((await post('/auth', { action: 'signIn', ...mom, password: 'other12' })).body.code).toBe('invalid_credentials')
  })

  it('makes users with the real account function, who join and never open a home', async () => {
    const noa = { username: 'Noa', password: 'password-123' }
    expect(await account({ action: 'create', ...noa })).toEqual({ status: 200, body: { ok: true } })
    expect((await account({ action: 'create', ...noa })).body).toEqual({ error: 'USERNAME_TAKEN' })
    expect((await account({ action: 'sign_in', ...noa, password: 'password-124' })).body).toEqual({ error: 'invalid_credentials' })
    const { access_token } = (await account({ action: 'sign_in', ...noa, username: ' noa ' })).body
    const id = access_token.replace('dev-', '')
    expect((await openHome(id)).body).toEqual({ message: 'NOT_ALLOWED' })

    const mom = randomUUID()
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

    // As with Supabase, everyone who was signed in as that user is signed out, and only they.
    expect(await post('/rpc/get_state', {}, as(id))).toEqual({ status: 401, body: { message: 'NOT_ALLOWED' } })
    expect((await account(reset, { authorization: `Bearer ${access_token}` })).body).toEqual({ error: 'NOT_ALLOWED' })
    const again = (await account({ action: 'sign_in', ...noa, password: 'password-456' })).body.access_token
    expect((await post('/rpc/get_state', {}, as(again.replace('dev-', '')))).body.me.name).toBe('נועה')
    expect((await post('/rpc/get_state', {}, as(mom))).status).toBe(200)
  })

  it('signs the opening parent in by username too', async () => {
    const { userId } = (await post('/auth', { action: 'signUp', email: 'dad@example.com', password: 'password-123' })).body
    await openHome(userId, 'dad')
    expect((await account({ action: 'sign_in', username: 'DAD', password: 'password-123' })).body.access_token).toBe(`dev-${userId}`)
  })

  it('runs set-up SQL and resets to empty', async () => {
    await openHome(randomUUID())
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
