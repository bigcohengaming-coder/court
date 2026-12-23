// A stand-in for Supabase while developing: RPCs, fake sign-in and change events over a
// throwaway Postgres. It runs any SQL sent to it, so it listens on 127.0.0.1 only and
// refuses web pages that are not on this machine.
import { randomUUID } from 'node:crypto'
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
export async function startDevServer({ port = 8787, pgUrl }: { port?: number; pgUrl?: string } = {}) {
  const cluster = pgUrl ? undefined : await startCluster()
  const db = await freshDb(pgUrl ?? cluster!.url)
  const accounts = new Map<string, { password: string; userId: string; confirmed: boolean }>()
  // Off until /test/confirmation, which makes sign-up behave as with Supabase's "Confirm email".
  let confirmation: { mailError?: string } | null = null
  const outbox: { email: string; redirectTo: string }[] = []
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

  // For the real account function: what Supabase's admin calls and sign-in do.
  const refuse = (code: string) => { throw Object.assign(new Error(code), { code }) }
  const accountDeps: Deps = {
    rpc: db.service,
    rpcAs: async (token, name, args) => signedIn(token.replace('dev-', '')).rpc(name, args),
    async createUser(email, password) {
      const userId = randomUUID()
      await db.register(userId)
      accounts.set(email, { password, userId, confirmed: true })
      return userId
    },
    async deleteUser(id) {
      accounts.delete(accountOf(id)![0])
      await db.sql('delete from auth.users where id = $1', [id])
    },
    emailOf: async id => accountOf(id)?.[0] ?? null,
    async signIn(email, password) {
      const account = accounts.get(email)
      if (account?.password !== password) refuse('invalid_credentials')
      return { access_token: `dev-${sessionOf(account!.userId)}`, refresh_token: email }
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
    if (path.pathname === '/auth') {
      const { action, email, password, redirectTo } = body
      const account = accounts.get(email)
      const refuse = (code: string) => send(res, 400, { message: code, code })
      const mail = () => {
        if (confirmation?.mailError) return refuse(confirmation.mailError)
        outbox.push({ email, redirectTo })
        return send(res, 200, {})
      }
      if (action === 'resend') return mail()
      if (action === 'signUp') {
        // Supabase answers a second sign-up of an unconfirmed address with another mail,
        // and keeps the first password.
        if (account) return account.confirmed ? refuse('user_already_exists') : mail()
        if (String(password).length < 6) return refuse('weak_password')
        const userId = randomUUID()
        if (confirmation?.mailError) return mail()
        accounts.set(email, { password, userId, confirmed: !confirmation })
        return confirmation ? mail() : send(res, 200, { userId })
      }
      if (account?.password !== password) return refuse('invalid_credentials')
      if (!account!.confirmed) return refuse('email_not_confirmed')
      return send(res, 200, { userId: sessionOf(account!.userId) })
    }
    if (path.pathname === '/test/confirmation') {
      confirmation = { mailError: body.mailError }
      return send(res, 200, null)
    }
    // As clicking the emailed link does.
    if (path.pathname === '/test/confirm') {
      accounts.get(body.email)!.confirmed = true
      return send(res, 200, null)
    }
    if (path.pathname === '/test/outbox') return send(res, 200, outbox)
    if (path.pathname === '/test/sql') return send(res, 200, await db.sql(body.sql, body.params))
    if (path.pathname === '/test/reset') {
      const tables = await db.sql(`select format('%I.%I', schemaname, tablename) as name
        from pg_tables where schemaname = 'public' or (schemaname, tablename) = ('realtime', 'sent')`)
      await db.sql(`truncate ${tables.map(t => t.name).join(', ')} cascade`)
      await db.sql('update app.push_config set vapid_public = null, vapid_private = null, function_url = null')
      accounts.clear()
      resets.clear()
      confirmation = null
      outbox.length = 0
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
    handle(req, res, new URL(req.url!, `http://${host}`)).catch(e => send(res, e.status ?? 400, { message: e.message }))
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
