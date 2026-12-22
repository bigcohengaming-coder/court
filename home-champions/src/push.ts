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
  await api.rpc('save_push_subscription', { p: { endpoint, p256dh: keys!.p256dh, auth: keys!.auth } })
  told = mark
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
  void inTurn(async () => {
    told = ''
    try {
      const sub = await (await worker()).pushManager.getSubscription()
      if (!sub) return
      // The phone first: once it has unsubscribed nothing arrives, whatever the server still holds.
      await sub.unsubscribe()
      await api.rpc('delete_push_subscription', { p_endpoint: sub.endpoint ?? sub.toJSON().endpoint })
    } catch { /* a subscription the server still holds is deleted at its first failed send */ }
  })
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
  useEffect(() => {
    if (!memberId) {
      // Whoever comes next, the same member included, may have been forgotten by the server.
      told = ''
      return
    }
    const run = () => sync(memberId, key)
    run()
    // Permission may have been changed in the phone's settings meanwhile.
    const onVisible = () => { if (document.visibilityState === 'visible') run() }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [memberId, key, stale])
}
