// A stand-in for Supabase while developing: RPCs, fake sign-in and change events over a
// throwaway Postgres. It runs any SQL sent to it, so it listens on 127.0.0.1 only and
// refuses web pages that are not on this machine.
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { startCluster } from './cluster.ts'
import { freshDb } from './db.ts'

const LOCAL_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost):\d+$/

async function readJson(req: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  return JSON.parse(Buffer.concat(chunks).toString() || '{}')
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
    const body = await readJson(req)

    if (path.pathname.startsWith('/rpc/')) {
      const id = req.headers['x-dev-user'] as string | undefined
      if (!id) return send(res, 400, { message: 'permission denied: signed out' })
      const user = db.asUser(id, { is_anonymous: req.headers['x-dev-anon'] === 'true' })
      return send(res, 200, await user.rpc(path.pathname.slice('/rpc/'.length), body))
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
      return send(res, 200, { userId: account!.userId })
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
        'access-control-allow-headers': 'content-type, x-dev-user, x-dev-anon'
      })
      return res.end()
    }
    handle(req, res, new URL(req.url!, `http://${host}`)).catch(e => send(res, 400, { message: e.message }))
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
