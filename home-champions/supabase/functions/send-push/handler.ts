// What one call of send-push does. Imports nothing from Deno, so that it can be tested.
import { toPayload, type Outgoing } from './payload.ts'

type Subscription = { endpoint: string; p256dh: string; auth: string }
type Notification = Outgoing & { id: string; subscriptions: Subscription[] }
type Vapid = { publicKey: string; privateKey: string }

export type Deps = {
  /** A database function, as the service role. Throws on failure. */
  rpc(name: string, args?: Record<string, unknown>): Promise<any>
  /** One push to one phone. Throws with a statusCode when the push service refuses. */
  send(
    phone: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: { vapidDetails: Vapid & { subject: string }; TTL: number; timeout: number }
  ): Promise<unknown>
  generateVAPIDKeys(): Vapid
  /** The VAPID subject: the project's https address. */
  subject: string
  log(line: string): void
}

/** The service key: the new default secret key, else the legacy one, which stops working after 2026. */
export function serviceKey(env: (name: string) => string | undefined): string {
  try {
    const key = JSON.parse(env('SUPABASE_SECRET_KEYS') ?? '')?.default
    if (typeof key === 'string' && key) return key
  } catch { /* not there, or not JSON */ }
  return env('SUPABASE_SERVICE_ROLE_KEY') ?? ''
}

/** The stored VAPID pair, made on the first run ever. */
async function vapidKeys({ rpc, generateVAPIDKeys }: Deps): Promise<Vapid> {
  const stored = await rpc('get_vapid_keys')
  if (stored) return stored
  const made = generateVAPIDKeys()
  // Another run may have been first: then its pair comes back, and is the one to use.
  return rpc('store_vapid_keys', { p_public: made.publicKey, p_private: made.privateKey })
}

/** `secret` is what the caller presented; nothing happens unless the database agrees. */
export async function handle(secret: string | null, deps: Deps): Promise<{ status: number; body: unknown }> {
  const { rpc, send, subject, log } = deps
  if (!secret || (await rpc('check_send_secret', { p_secret: secret })) !== true) return { status: 403, body: 'forbidden' }

  const vapidDetails = { subject, ...await vapidKeys(deps) }

  /** For failures that must not stop the run. */
  const attempt = async (what: string, call: () => Promise<unknown>) => {
    try { await call() } catch (e) { log(`${what}: ${(e as Error).message}`) }
  }

  // Whether the notification is dealt with: it reached a phone, or no phone is left to reach.
  const deliver = async (n: Notification) => {
    const payload = JSON.stringify(toPayload(n))
    const results = await Promise.all(n.subscriptions.map(async s => {
      try {
        await send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload,
          { vapidDetails, TTL: 12 * 60 * 60, timeout: 10_000 })
        return 'sent'
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode
        if (status === 404 || status === 410) {
          await attempt(`deleting a phone of notification ${n.id}`,
            () => rpc('delete_dead_subscription', { p_endpoint: s.endpoint }))
          return 'dead'
        }
        log(`push failed for notification ${n.id}: ${status ?? (e as Error).message}`)
        return 'failed'
      }
    }))
    return results.includes('sent') || results.every(r => r === 'dead')
  }

  const failed: string[] = []
  let sent = 0
  const deadline = Date.now() + 20_000
  try {
    while (Date.now() < deadline) {
      const batch: Notification[] = await rpc('take_notifications', { p_limit: 20 })
      if (!batch.length) break
      await Promise.all(batch.map(async n => {
        try {
          if (!await deliver(n)) return void failed.push(n.id)
          sent++
          // If this fails the row stays leased, and is sent again in two minutes under the same tag.
          await rpc('finish_notification', { p_id: n.id, p_ok: true })
        } catch (e) {
          log(`notification ${n.id}: ${(e as Error).message}`)
        }
      }))
    }
  } finally {
    // Reported only now: a failure frees the row, and this run would take it again at once
    // and use up its five attempts within seconds.
    for (const id of failed) {
      await attempt(`reporting notification ${id}`, () => rpc('finish_notification', { p_id: id, p_ok: false }))
    }
  }
  return { status: 200, body: { sent, failed: failed.length } }
}
