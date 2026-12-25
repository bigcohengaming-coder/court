// A stand-in for Supabase while developing: RPCs, sign-in, codes by email and change events over a
// throwaway Postgres. It runs any SQL sent to it, so it listens on 127.0.0.1 only and
// refuses web pages that are not on this machine.
import { randomInt, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { serve, type Deps } from '../supabase/functions/account/handler.ts'
import { startCluster } from './cluster.ts'
import { freshDb } from './db.ts'

const LOCAL_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost):\d+$/

async function readText(req: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString()
}

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body ?? null))
}

/** With no pgUrl, starts a Postgres of its own and stops it on close. */
export async function startDevServer({ port = 8787, pgUrl, onMail }: {
  port?: number; pgUrl?: string
  /** In place of a mailbox. */
  onMail?: (email: string, code: string) => void
} = {}) {
  const cluster = pgUrl ? undefined : await startCluster()
  const db = await freshDb(pgUrl ?? cluster!.url)
  /** By email. No password until one is chosen in the app. */
  const accounts = new Map<string, { userId: string; password?: string; confirmedAt?: string }>()
  /** The last code sent to an address, whether it was used or not. Only the last one works. */
  const codes = new Map<string, { code: string; sentAt: number; used?: true }>()
  /** How far a test has moved the time that codes go by. */
  let ahead = 0
  const clock = () => Date.now() + ahead
  // A new password ends the user's sessions, as it does with Supabase. There they last until the
  // phone needs a new token, an hour at most; here they end at once.
  const resets = new Map<string, number>()
  /** Names a user's session: the user's id, with a number after the first new password. */
  const sessionOf = (userId: string) => resets.has(userId) ? `${userId}.${resets.get(userId)}` : userId
  const accountOf = (userId: string) => [...accounts].find(([, a]) => a.userId === userId)
  const as = (userId: string) => {
    const email = accountOf(userId)?.[0]
    return db.asUser(userId, email ? { email } : {})
  }
  /** The user of a session, unless it has ended. */
  const signedIn = (session: string) => {
    const [userId] = session.split('.')
    if (session !== sessionOf(userId)) throw Object.assign(new Error('NOT_ALLOWED'), { status: 401 })
    return as(userId)
  }

  /** The user of an address, made at the first time. Once confirmed, for good. */
  async function userOf(email: string, { confirmed = true, provider = 'email' } = {}) {
    let account = accounts.get(email)
    if (!account) accounts.set(email, account = { userId: randomUUID() })
    if (confirmed) account.confirmedAt ??= new Date().toISOString()
    await db.newcomer(account.userId, { email, provider, confirmed: account.confirmedAt !== undefined })
    return account
  }
  /** As much of Supabase's session as the app looks at. */
  function sessionFor(email: string) {
    const { userId, confirmedAt } = accounts.get(email)!
    return { access_token: `dev-${sessionOf(userId)}`, user: { id: userId, email, email_confirmed_at: confirmedAt } }
  }

  // For the real account function: what Supabase's admin calls and sign-in do.
  const refuse = (code: string, status?: number, message = code): never => { throw Object.assign(new Error(message), { code, status }) }
  const accountDeps: Deps = {
    rpc: db.service,
    rpcAs: async (token, name, args) => signedIn(token.replace('dev-', '')).rpc(name, args),
    emailOf: async id => accountOf(id)?.[0] ?? null,
    async signIn(email, password) {
      const account = accounts.get(email)
      if (!account || account.password !== password) return refuse('invalid_credentials')
      const { user, access_token } = sessionFor(email)
      // The app has no other way to learn who it is.
      return { access_token, refresh_token: JSON.stringify(user) }
    },
    async setPassword(id, password) {
      accountOf(id)![1].password = password
      resets.set(id, (resets.get(id) ?? 0) + 1)
    },
    now: () => performance.now(),
    // Nobody is guessing usernames here.
    sleep: async () => {},
    log: line => console.error(line)
  }
  const streams = new Map<ServerResponse, string>()

  const listener = await db.connect()
  listener.on('notification', n => {
    const { topic, event } = JSON.parse(n.payload!)
    for (const [res, wanted] of streams) if (wanted === topic) res.write(`event: ${event}\ndata: {}\n\n`)
  })
  await listener.query('listen realtime')

  async function handle(req: IncomingMessage, res: ServerResponse, path: URL) {
    if (req.method === 'GET' && path.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write(':\n\n')
      streams.set(res, path.searchParams.get('topic') ?? '')
      res.on('close', () => streams.delete(res))
      return
    }
    if (req.method !== 'POST') return send(res, 404, { message: 'NOT_FOUND' })
    if (path.pathname === '/functions/v1/account') {
      const { authorization = '' } = req.headers
      const answer = await serve(
        new Request(path, { method: 'POST', headers: { authorization }, body: await readText(req) }), accountDeps, 'dev')
      return send(res, answer.status, await answer.json())
    }
    const body = JSON.parse(await readText(req) || '{}')

    if (path.pathname.startsWith('/rpc/')) {
      const session = req.headers['x-dev-user'] as string | undefined
      if (!session) return send(res, 400, { message: 'permission denied: signed out' })
      return send(res, 200, await signedIn(session).rpc(path.pathname.slice('/rpc/'.length), body))
    }
    if (path.pathname === '/auth/v1/otp') {
      const email = String(body.email).trim().toLowerCase()
      if (!/^[^\s@]+@[^\s@]+$/.test(email)) refuse('validation_failed', 400, 'Unable to validate email address: invalid format')
      const last = codes.get(email)
      const wait = last ? Math.ceil(60 - (clock() - last.sentAt) / 1000) : 0
      if (wait > 0) refuse('over_email_send_rate_limit', 429, `For security purposes, you can only request this after ${wait} seconds.`)
      if (!accounts.has(email)) await userOf(email, { confirmed: false })
      let code: string
      do code = String(randomInt(1e6)).padStart(6, '0'); while (code === last?.code)
      codes.set(email, { code, sentAt: clock() })
      onMail?.(email, code)
      return send(res, 200, {})
    }
    if (path.pathname === '/auth/v1/verify') {
      if (body.type !== 'email') refuse('validation_failed', 400)
      const email = String(body.email).trim().toLowerCase(), last = codes.get(email)
      if (!last || last.used || last.code !== body.token || clock() - last.sentAt >= 3_600_000)
        return refuse('otp_expired', 403, 'Token has expired or is invalid')
      last.used = true
      await userOf(email)
      return send(res, 200, sessionFor(email))
    }
    // Sets the caller's own password. Supabase also ends the user's other sessions; here they stay.
    if (path.pathname === '/auth/v1/user') {
      const account = accountOf(signedIn(String(req.headers['x-dev-user'])).id)![1]
      if (String(body.password).length < 6) refuse('weak_password', 422)
      if (account.password === body.password) refuse('same_password', 422)
      account.password = body.password
      return send(res, 200, {})
    }
    // Someone whose email is confirmed, unless told otherwise, with an account if there is a username,
    // and a password if given.
    if (path.pathname === '/test/user') {
      const { username, password, name = 'בן בית', email = `${randomUUID()}@example.com`, provider, confirmed } = body
      const account = await userOf(email, { provider, confirmed })
      account.password = password
      if (username) await as(account.userId).rpc('create_account', { p_username: username, p_name: name })
      return send(res, 200, { userId: account.userId })
    }
    // What the person would read in the mail.
    if (path.pathname === '/test/code') return send(res, 200, { code: codes.get(body.email)?.code ?? null })
    if (path.pathname === '/test/later') {
      ahead += body.seconds * 1000
      return send(res, 200, null)
    }
    if (path.pathname === '/test/sql') return send(res, 200, await db.sql(body.sql, body.params))
    if (path.pathname === '/test/reset') {
      const tables = await db.sql(`select format('%I.%I', schemaname, tablename) as name
        from pg_tables where schemaname = 'public' or (schemaname, tablename) = ('realtime', 'sent')`)
      await db.sql(`truncate ${tables.map(t => t.name).join(', ')} cascade`)
      await db.sql('update app.push_config set vapid_public = null, vapid_private = null, function_url = null')
      accounts.clear()
      resets.clear()
      codes.clear()
      ahead = 0
      return send(res, 200, null)
    }
    send(res, 404, { message: 'NOT_FOUND' })
  }

  const server = createServer((req, res) => {
    const { port } = server.address() as AddressInfo
    const { origin, host } = req.headers
    // The host check stops a foreign name that resolves to 127.0.0.1.
    if ((host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) || (origin && !LOCAL_ORIGIN.test(origin)))
      return send(res, 403, { message: 'FORBIDDEN' })
    if (origin) res.setHeader('access-control-allow-origin', origin)
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-methods': 'GET, POST',
        'access-control-allow-headers': 'authorization, content-type, x-dev-user'
      })
      return res.end()
    }
    handle(req, res, new URL(req.url!, `http://${host}`)).catch(e => send(res, e.status ?? 400, { message: e.message, code: /^[a-z_]+$/.test(e.code) ? e.code : undefined }))
  })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    /** Synchronous, so it can run as the process exits. */
    stopPostgres: () => cluster?.stop(),
    async close() {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
      listener.release(true)
      await db.close()
      cluster?.stop()
    }
  }
}
