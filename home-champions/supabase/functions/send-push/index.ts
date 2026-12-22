// Sends the waiting notifications. Cron calls it every minute (supabase/cron.sql).
// Cron sends no user token, so deploy it with `--no-verify-jwt`: the shared secret is the check.
import { createClient } from 'npm:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3'
import { toPayload, type Outgoing } from './payload.ts'

type Subscription = { endpoint: string; p256dh: string; auth: string }
type Notification = Outgoing & { id: string; subscriptions: Subscription[] }

const env = (name: string) => Deno.env.get(name) ?? ''

Deno.serve(async request => {
  const secret = env('SEND_SECRET')
  if (!secret || request.headers.get('x-send-secret') !== secret) return new Response('forbidden', { status: 403 })

  webpush.setVapidDetails(env('VAPID_SUBJECT'), env('VAPID_PUBLIC_KEY'), env('VAPID_PRIVATE_KEY'))
  const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'))
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await db.rpc(name, args)
    if (error) throw new Error(`${name}: ${error.message}`)
    return data
  }

  // Whether the notification is dealt with: it reached a phone, or no phone is left to reach.
  const send = async (n: Notification) => {
    const payload = JSON.stringify(toPayload(n))
    const results = await Promise.all(n.subscriptions.map(async s => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload,
          { TTL: 12 * 60 * 60, timeout: 10_000 })
        return 'sent'
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode
        if (status === 404 || status === 410) {
          await rpc('delete_dead_subscription', { p_endpoint: s.endpoint })
          return 'dead'
        }
        console.error(`push failed for notification ${n.id}: ${status ?? (e as Error).message}`)
        return 'failed'
      }
    }))
    return results.includes('sent') || results.every(r => r === 'dead')
  }

  const failed: string[] = []
  let sent = 0
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const batch: Notification[] = await rpc('take_notifications', { p_limit: 20 })
    if (!batch.length) break
    await Promise.all(batch.map(async n => {
      if (!await send(n)) return void failed.push(n.id)
      await rpc('finish_notification', { p_id: n.id, p_ok: true })
      sent++
    }))
  }
  // Reported only now: a failure frees the row, and this run would take it again at once
  // and use up its five attempts within seconds.
  for (const id of failed) await rpc('finish_notification', { p_id: id, p_ok: false })
  return Response.json({ sent, failed: failed.length })
})
