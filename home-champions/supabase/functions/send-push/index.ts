// Sends the waiting notifications. Cron calls it every minute while there is something to send
// (supabase/cron.sql). Cron sends no user token, so verify_jwt is off (supabase/config.toml):
// the shared secret, checked by the database, is the check. No secret is set by hand.
import { createClient } from 'npm:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3'
import { handle, serviceKey } from './handler.ts'

const env = (name: string) => Deno.env.get(name)

Deno.serve(async request => {
  try {
    const db = createClient(env('SUPABASE_URL')!, serviceKey(env))
    const { status, body } = await handle(request.headers.get('x-send-secret'), {
      rpc: async (name, args) => {
        const { data, error } = await db.rpc(name, args)
        if (error) throw new Error(`${name}: ${error.message}`)
        return data
      },
      send: (phone, payload, options) => webpush.sendNotification(phone, payload, options),
      generateVAPIDKeys: () => webpush.generateVAPIDKeys(),
      subject: env('SUPABASE_URL')!,
      log: line => console.error(line)
    })
    return Response.json(body, { status })
  } catch (e) {
    console.error((e as Error).message)
    return new Response('failed', { status: 500 })
  }
})
