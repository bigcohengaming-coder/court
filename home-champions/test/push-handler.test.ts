import { expect, test, vi } from 'vitest'
import { handle, serviceKey, type Deps } from '../supabase/functions/send-push/handler'

const SUBJECT = 'https://project.supabase.co'
const sub = (name: string) => ({ endpoint: `https://push.example/${name}`, p256dh: 'k', auth: 'a' })
const note = (id: string, ...phones: string[]) =>
  ({ id, kind: 'good_news', title: 'כותרת', body: 'תוכן', role: 'child', subscriptions: phones.map(sub) })

/** A database with these notifications waiting, and phones that answer as told by name. */
function setup({ waiting = [note('n1', 'ok')], vapid = { publicKey: 'P', privateKey: 'S' } as object | null,
  phones = {} as Record<string, number | Error>, breaks = [] as string[] } = {}) {
  const calls: [string, any][] = []
  const queue = [waiting]
  const rpc = vi.fn(async (name: string, args: any = {}) => {
    calls.push([name, args])
    if (breaks.includes(`${name}:${args.p_id ?? args.p_endpoint ?? ''}`)) throw new Error(`${name}: down`)
    if (name === 'check_send_secret') return args.p_secret === 'secret'
    if (name === 'get_vapid_keys') return vapid
    // Somebody else stored a pair first.
    if (name === 'store_vapid_keys') return { publicKey: 'THEIRS', privateKey: 'THEIR-SECRET' }
    if (name === 'take_notifications') return queue.shift() ?? []
    return null
  })
  const send = vi.fn(async (s: { endpoint: string }, _payload: string, _options: any) => {
    const answer = phones[s.endpoint.split('/').pop()!]
    if (answer instanceof Error) throw answer
    if (answer) throw Object.assign(new Error('refused'), { statusCode: answer })
  })
  const log = vi.fn()
  const deps: Deps = { rpc, send, generateVAPIDKeys: vi.fn(() => ({ publicKey: 'MINE', privateKey: 'MY-SECRET' })), subject: SUBJECT, log }
  return { deps, calls, send, log, finished: () => calls.filter(c => c[0] === 'finish_notification').map(c => [c[1].p_id, c[1].p_ok]) }
}

test.each([null, '', 'wrong'])('a caller with the secret %j is refused before anything else happens', async presented => {
  const t = setup()
  expect((await handle(presented, t.deps)).status).toBe(403)
  expect(t.calls.filter(c => c[0] !== 'check_send_secret')).toEqual([])
  expect(t.send).not.toHaveBeenCalled()
})

test('sends what waits, with the stored keys and the project address as the VAPID subject', async () => {
  const t = setup()
  expect(await handle('secret', t.deps)).toEqual({ status: 200, body: { sent: 1, failed: 0 } })
  const [phone, payload, options] = t.send.mock.calls[0]
  expect(phone).toEqual({ endpoint: sub('ok').endpoint, keys: { p256dh: 'k', auth: 'a' } })
  expect(JSON.parse(payload)).toEqual({ title: 'כותרת', body: 'תוכן', url: '/?tab=board', tag: 'n1' })
  expect(options.vapidDetails).toEqual({ subject: SUBJECT, publicKey: 'P', privateKey: 'S' })
  expect(t.finished()).toEqual([['n1', true]])
  expect(t.deps.generateVAPIDKeys).not.toHaveBeenCalled()
})

test('with no keys yet it makes a pair, and uses whichever pair was stored', async () => {
  const t = setup({ vapid: null })
  await handle('secret', t.deps)
  expect(t.calls).toContainEqual(['store_vapid_keys', { p_public: 'MINE', p_private: 'MY-SECRET' }])
  expect(t.send.mock.calls[0][2].vapidDetails).toMatchObject({ publicKey: 'THEIRS', privateKey: 'THEIR-SECRET' })
})

test('a phone that is gone is deleted, and a refusal is tried again later', async () => {
  const t = setup({ waiting: [note('gone', 'g404', 'g410'), note('busy', 'b500'), note('half', 'b500', 'ok')],
    phones: { g404: 404, g410: 410, b500: 500 } })
  expect((await handle('secret', t.deps)).body).toEqual({ sent: 2, failed: 1 })
  expect(t.calls.filter(c => c[0] === 'delete_dead_subscription').map(c => c[1].p_endpoint).sort())
    .toEqual([sub('g404').endpoint, sub('g410').endpoint])
  expect(t.finished().sort()).toEqual([['busy', false], ['gone', true], ['half', true]])
  // Failures are reported after the run has stopped taking, so that it cannot take them again.
  expect(t.calls.at(-1)).toEqual(['finish_notification', { p_id: 'busy', p_ok: false }])
})

test('one failure does not stop the rest of the run', async () => {
  const t = setup({
    waiting: [note('a', 'g410'), note('b', 'ok'), note('c', 'ok'), note('d', 'b500'), note('e', 'b500')],
    phones: { g410: 410, b500: new Error('boom') },
    breaks: [`delete_dead_subscription:${sub('g410').endpoint}`, 'finish_notification:b', 'finish_notification:d']
  })
  expect(await handle('secret', t.deps)).toEqual({ status: 200, body: { sent: 3, failed: 2 } })
  expect(t.finished().map(f => f[0]).sort()).toEqual(['a', 'b', 'c', 'd', 'e'])
  expect(t.log).toHaveBeenCalled()
  for (const [line] of t.log.mock.calls) for (const secret of ['secret', 'PRIVATE', 'MY-SECRET']) expect(line).not.toContain(secret)
})

test('the service key is the new default secret key, else the legacy one', () => {
  const env = (vars: Record<string, string>) => (name: string) => vars[name]
  const legacy = { SUPABASE_SERVICE_ROLE_KEY: 'legacy' }
  expect(serviceKey(env({ ...legacy, SUPABASE_SECRET_KEYS: '{"default":"sb_secret_x"}' }))).toBe('sb_secret_x')
  for (const none of [undefined, '', '{}', 'not json', 'null'])
    expect(serviceKey(env(none === undefined ? legacy : { ...legacy, SUPABASE_SECRET_KEYS: none }))).toBe('legacy')
})
