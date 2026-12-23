// Notifications on this phone: whether they can be had, turning them on and off, and keeping
// the server's copy of the subscription right. One store for the whole app.
import { useEffect, useState } from 'preact/hooks'
import { api } from './api'
import { isInstalled, isIOS } from './device'
import { codeOf } from './errors'

export type PushStatus =
  | 'checking'     // not known yet; nothing is shown
  | 'unavailable'  // the server has no key yet
  | 'install'      // an iPhone in the browser
  | 'unsupported'
  | 'blocked'      // permission refused
  | 'off'
  | 'on'

type View = {
  status: PushStatus
  /** Turned on from the card just now, which then says so. */
  justOn: boolean
  busy: boolean
  failed: boolean
  /** The member who has seen the card and put it away. */
  dismissed: boolean
}

const OFF = 'hc.push.off'              // this phone was turned off by hand
const DISMISSED = 'hc.push.dismissed'  // the members who put the card away
const SERVES = 'hc.push.serves'        // the user whose notifications this phone gets
const NOBODY = '-'                     // there, for a user who signed out and may still be served

// Storage can be full or forbidden; the choice then lasts until the app is closed.
const read = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
const write = (key: string, value: string | null) => {
  try { value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value) } catch { /* see above */ }
}
const dismissers = (): string[] => { try { return JSON.parse(read(DISMISSED) ?? '[]') } catch { return [] } }

let view: View = { status: 'checking', justOn: false, busy: false, failed: false, dismissed: false }
let member = ''
const listeners = new Set<() => void>()
const set = (change: Partial<View>) => {
  view = { ...view, ...change }
  listeners.forEach(f => f())
}

/** Why notifications cannot be on, if they cannot. */
function blocker(key: string | null): PushStatus | null {
  if (!key) return 'unavailable'
  // Checked first: an iPhone's browser has none of the objects below.
  if (isIOS() && !isInstalled()) return 'install'
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) return 'unsupported'
  return Notification.permission === 'denied' ? 'blocked' : null
}

const toBytes = (base64url: string) =>
  Uint8Array.from(atob(base64url.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))

const madeWith = (sub: PushSubscription, key: Uint8Array) => {
  const used = sub.options?.applicationServerKey
  if (!used) return true
  const bytes = new Uint8Array(used)
  return bytes.length === key.length && bytes.every((b, i) => b === key[i])
}

/** The worker, or a failure if there is none, rather than waiting for ever. */
function worker() {
  return new Promise<ServiceWorkerRegistration>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no service worker')), 10_000)
    void navigator.serviceWorker.ready.then(r => { clearTimeout(timer); resolve(r) })
  })
}

/** The phone's subscription, if it has one. Does not wait for a worker. */
const current = async () =>
  (await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription()) ?? null

/** What this run has already told the server. */
let told = ''

/** Makes sure that the phone is subscribed with the server's key, and that the server knows. */
async function subscribeAndSave(memberId: string, key: string) {
  const { pushManager } = await worker()
  const wanted = toBytes(key)
  let sub = await pushManager.getSubscription()
  if (sub && !madeWith(sub, wanted)) {
    await sub.unsubscribe()
    sub = null
  }
  sub ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted })
  const { endpoint, keys } = sub.toJSON()
  const mark = `${memberId} ${endpoint}`
  if (told === mark) return
  const user = api.storedUserId()
  await api.rpc('save_push_subscription', { p: { endpoint, p256dh: keys!.p256dh, auth: keys!.auth } })
  told = mark
  write(SERVES, user)
}

/** Ends the phone's subscription. Once the browser has ended it nothing arrives, whatever the
 * server still holds: that is deleted at its first failed send. Failing that, the server's part is
 * enough too. Throws if the browser did not end it. */
async function unsubscribe({ tellServer }: { tellServer: boolean }) {
  told = ''
  const sub = await current()
  if (sub) {
    const [ended] = await Promise.allSettled([
      sub.unsubscribe(),
      tellServer && api.rpc('delete_push_subscription', { p_endpoint: sub.endpoint ?? sub.toJSON().endpoint })
    ])
    if (ended.status === 'rejected') throw ended.reason
  }
  write(SERVES, null)
}

/** Ends what was left on the phone for another user: one who signed out while it could not be
 * ended, or one whose session was lost before somebody else signed in. With nobody signed in, a
 * lost session changes nothing, since the same person is likely to come back. */
async function endOthers() {
  const serves = read(SERVES), user = api.storedUserId()
  if (!serves || serves === user || (!user && serves !== NOBODY)) return
  // The server would not take it from anyone but that user.
  await unsubscribe({ tellServer: false }).catch(() => { /* tried again the next time */ })
}

// One change at a time, so that a start and a tap cannot subscribe over each other.
let queue: Promise<unknown> = Promise.resolve()
const inTurn = (task: () => Promise<void>) => (queue = queue.then(task, task))

/** On start, and whenever the answer may have changed. Asks the person nothing. */
function sync(memberId: string, key: string | null) {
  if (memberId !== member) {
    member = memberId
    set({ status: 'checking', justOn: false, failed: false, dismissed: dismissers().includes(memberId) })
  }
  void inTurn(async () => {
    if (isLeaving()) return
    await endOthers()
    const cannot = blocker(key)
    if (cannot) return set({ status: cannot, justOn: false })
    if (Notification.permission !== 'granted' || read(OFF)) return set({ status: 'off', justOn: false })
    try {
      await subscribeAndSave(memberId, key!)
      set({ status: 'on' })
    } catch (e) {
      // With no connection there is nothing to tell yet; it is tried again when there is.
      set({ status: codeOf(e) === 'OFFLINE' ? 'checking' : 'off' })
    }
  })
}

/** Only from a tap: an iPhone refuses a permission request that does not come straight from one,
 * so nothing may be awaited before it. */
function enable(key: string, fromCard = false) {
  const asked = Notification.requestPermission()
  set({ busy: true, failed: false })
  void inTurn(async () => {
    try {
      const answer = await asked
      if (answer !== 'granted') return set({ status: answer === 'denied' ? 'blocked' : 'off' })
      write(OFF, null)
      await subscribeAndSave(member, key)
      set({ status: 'on', justOn: fromCard })
    } catch {
      set({ status: 'off', failed: true })
    } finally {
      set({ busy: false })
    }
  })
}

function dismiss() {
  write(DISMISSED, JSON.stringify([...new Set([...dismissers(), member])]))
  set({ dismissed: true, justOn: false })
}

function disable() {
  write(OFF, '1')
  dismiss()
  set({ status: 'off', failed: false })
  void inTurn(() => unsubscribe({ tellServer: true }).catch(() => {}))
}

// ------------------------------------------------------------------------- signing out

const PATIENCE = 3000

/** Who is on the way out, for whom nothing may be turned on again meanwhile. */
let leaving: string | null = null
const isLeaving = () => leaving !== null && leaving === api.storedUserId()

/** Signs out on this phone, whose notifications were the user's. Works offline too. */
export async function signOut() {
  if (isLeaving()) return
  leaving = api.storedUserId()
  // At once, in case the app is closed now; and again in its turn, after a save that was under way.
  write(SERVES, NOBODY)
  const ended = inTurn(async () => {
    write(SERVES, NOBODY)
    await unsubscribe({ tellServer: true }).catch(() => { /* endOthers tries again */ })
  })
  try {
    // While still signed in, or the server would refuse. But nobody is kept in by a slow server.
    await Promise.race([ended, new Promise(resolve => setTimeout(resolve, PATIENCE))])
    await api.signOut()
  } finally {
    leaving = null
  }
}

export function usePush() {
  const [seen, setSeen] = useState(view)
  useEffect(() => {
    const listen = () => setSeen(view)
    listeners.add(listen)
    listen()
    return () => { listeners.delete(listen) }
  }, [])
  return { ...seen, enable, disable, dismiss }
}

/** Call once, at the top of the app. `stale` retries after a connection is back. */
export function useKeepPush(memberId: string | null, key: string | null, stale: boolean) {
  const user = api.storedUserId()
  useEffect(() => {
    // Whoever comes next, the same member included, may have been forgotten by the server.
    if (!memberId) told = ''
    const run = () => memberId ? sync(memberId, key) : void inTurn(endOthers)
    run()
    // Permission may have been changed in the phone's settings meanwhile.
    const onVisible = () => { if (document.visibilityState === 'visible') run() }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [memberId, user, key, stale])
}
