import { randomUUID } from 'node:crypto'
import pg from 'pg'

pg.types.setTypeParser(1082, v => v) // keep dates as plain text

export type Json = any
export type User = { id: string; rpc(name: string, args?: Record<string, unknown>): Promise<Json> }
export type Db = Awaited<ReturnType<typeof freshDb>>

export async function freshDb(url = process.env.HC_PG_URL!) {
  const name = 't_' + randomUUID().replaceAll('-', '')
  const admin = new pg.Client(`${url}/postgres`)
  await admin.connect()
  for (let i = 0; ; i++) {
    try { await admin.query(`create database ${name} template base`); break }
    catch (e) { if (i > 30) throw e; await new Promise(r => setTimeout(r, 100)) }
  }
  await admin.end()
  const pool = new pg.Pool({ connectionString: `${url}/${name}`, max: 10 })

  // Those who have a row in auth.users, as whoever holds a token has on the real thing.
  const registered = new Map<string, Promise<unknown>>()
  const register = (id: string) => {
    if (!registered.has(id)) registered.set(id, pool.query('insert into auth.users (id) values ($1) on conflict do nothing', [id]))
    return registered.get(id)!
  }

  /** Someone whose email Supabase has confirmed, or not yet, with no account. */
  async function newcomer(id: string = randomUUID(), { provider = 'email', email = `${id}@example.com`, confirmed = true } = {}) {
    await register(id)
    await pool.query('update auth.users set email = $2, email_confirmed_at = case when $3 then now() end where id = $1',
      [id, email, confirmed])
    await pool.query(`insert into auth.identities (provider_id, user_id, identity_data, provider)
      values ($1, $2, $3, $4) on conflict do nothing`,
      [provider === 'email' ? id : `${provider}-${id}`, id, { sub: id, email, email_verified: confirmed }, provider])
    return asUser(id, { email })
  }

  const asUser = (id: string = randomUUID(), claims: object = {}): User => ({
    id, async rpc(fn, args = {}) {
      await register(id)
      return call('authenticated', { sub: id, email: `${id}@example.com`, ...claims }, fn, args)
    }
  })
  const service = (fn: string, args: Record<string, unknown> = {}) => call('service_role', {}, fn, args)

  /** As the REST API reads a call's body: by the types that the function's parameters have. */
  const jsonParams = new Map<string, Promise<Set<string>>>()
  const jsonParamsOf = (fn: string) => {
    if (!jsonParams.has(fn)) jsonParams.set(fn, pool.query(`select a.name from pg_proc p,
        unnest(p.proargnames, p.proargtypes::oid[]) a (name, type)
      where p.pronamespace = 'public'::regnamespace and p.proname = $1 and a.type = 'jsonb'::regtype`, [fn])
      .then(r => new Set(r.rows.map(x => x.name))))
    return jsonParams.get(fn)!
  }

  async function call(role: string, claims: object, fn: string, args: Record<string, unknown>) {
    if (!/^[a-z_]+$/.test(fn) || !Object.keys(args).every(k => /^[a-z_]+$/.test(k))) throw new Error('bad name')
    const json = await jsonParamsOf(fn)
    const encode = (k: string) => (json.has(k) && args[k] != null ? JSON.stringify(args[k]) : args[k])
    const c = await pool.connect()
    try {
      await c.query('begin')
      await c.query(`set local role ${role}`)
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)])
      const keys = Object.keys(args)
      const r = await c.query(
        `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`,
        keys.map(encode))
      await c.query('commit')
      return r.rows[0]?.r
    } catch (e) {
      await c.query('rollback')
      throw e
    } finally { c.release() }
  }

  return {
    /** Someone who holds a token, and nothing more. */
    asUser,
    newcomer,
    /** Someone with an account. Made with Google, which every version of the rules takes. */
    async member(username = 'user-' + randomUUID().slice(0, 13), name = 'בן בית') {
      const u = await newcomer(undefined, { provider: 'google' })
      await u.rpc('create_account', { p_username: username, p_name: name })
      return u
    },
    register,
    service,
    sql: async (text: string, params: unknown[] = []): Promise<Json[]> => (await pool.query(text, params)).rows,
    sqlAs: async (role: string, text: string) => {
      const c = await pool.connect()
      try { await c.query(`set role ${role}`); return (await c.query(text)).rows }
      finally { await c.query('reset role'); c.release() }
    },
    /** A connection of its own, for holding a transaction open. Release it. */
    connect: () => pool.connect(),
    close: () => pool.end()
  }
}

export type Person = User & { memberId: string }

const GIRLS = ['נועה', 'מיה', 'מאיה', 'תמר']

/** A home with an owner, optionally another parent, and named children. PIN is 1234. */
export async function makeHome(db: Db, children = ['נועה', 'איתי', 'מיה'], secondParent = false) {
  const owner = await db.member() as Person
  const { join_code } = await owner.rpc('create_household', { p_name: 'הבית', p_owner_name: 'אמא', p_pin: '1234' })
  await unlock(owner)
  owner.memberId = (await owner.rpc('get_state')).me.id
  const add = async (name: string, role: string) => {
    const u = await db.member() as Person
    const r = await u.rpc('join_household', { p_code: join_code, p_name: name })
    if (!r.ok) throw new Error(r.reason)
    u.memberId = (await db.sql('select id from public.members where user_id=$1', [u.id]))[0].id
    await owner.rpc('decide_member', { p_member_id: u.memberId, p_approve: true, p_role: role,
      p_gender: role === 'child' ? (GIRLS.includes(name) ? 'female' : 'male') : null })
    return u
  }
  const kids: Person[] = []
  for (const c of children) kids.push(await add(c, 'child'))
  const parent2 = secondParent ? await add('אבא', 'parent') : undefined
  if (parent2) await unlock(parent2)
  return { owner, kids, parent2: parent2!, join_code: join_code as string, add }
}

async function unlock(u: User) {
  await u.rpc('parent_unlock', { p_pin: '1234' })
}
