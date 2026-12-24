// Notifications on the phone. Chromium in a test has no push service, so the browser's
// notification objects are stood in for, except in the last test, which runs the built worker.
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { build, preview } from 'vite'
import { enter, leave, makeHome, PASSWORD, signIn, toPart, unfold, type Person } from './home.ts'

type Home = Awaited<ReturnType<typeof makeHome>>

const KEY = Buffer.alloc(65, 4).toString('base64url')
const OTHER_KEY = Buffer.alloc(65, 5).toString('base64url')

type Phone = {
  permission?: 'default' | 'granted' | 'denied'
  /** What the person answers when asked. */
  answer?: 'granted' | 'denied'
  /** An existing subscription, by the key it was made with. */
  subscribed?: string
  installed?: boolean
  supported?: boolean
  /** The browser fails to unsubscribe, until this is taken back. */
  stuck?: boolean
  /** The person answers only at an `answer` event. */
  slow?: boolean
}

/** Replaces Notification, PushManager and the service worker. What it holds survives a reload. */
const fakePush = (page: Page, phone: Phone = {}) => page.addInitScript(({ permission = 'default', answer = 'granted', subscribed, installed = true, supported = true, stuck = false, slow = false, key }) => {
  if (installed) Object.defineProperty(navigator, 'standalone', { get: () => true })
  type Fake = { permission: string; sub: string | null; log: string[]; stuck: boolean; ended: number }
  const saved: Fake = JSON.parse(localStorage.getItem('fake.push') ?? 'null') ??
    { permission, sub: subscribed ?? null, log: [], stuck, ended: 0 }
  const keep = () => localStorage.setItem('fake.push', JSON.stringify(saved))
  keep()
  if (!supported) {
    delete (window as any).PushManager
    return
  }

  // True only until the click's own task ends: a request made after an await finds it false,
  // as Safari would refuse it.
  let inClick = false
  addEventListener('click', () => {
    inClick = true
    setTimeout(() => { inClick = false })
  }, true)
  Object.defineProperty(window, 'Notification', {
    value: {
      get permission() { return saved.permission },
      requestPermission() {
        saved.log.push(inClick ? 'asked on a tap' : 'asked without a tap')
        const reply = () => {
          saved.permission = answer
          keep()
          return answer
        }
        if (!slow) return Promise.resolve(reply())
        return new Promise(resolve => addEventListener('answer', () => resolve(reply()), { once: true }))
      }
    }
  })
  Object.defineProperty(window, 'PushManager', { value: function PushManager() {} })

  const bytes = (b64: string) => Uint8Array.from(atob(b64.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
  // Every subscription has an address of its own.
  const endpointNow = () => 'https://push.example/this-phone' + (saved.ended || '')
  const subscription = (endpoint = endpointNow()) => saved.sub === null ? null : {
    endpoint,
    options: { applicationServerKey: bytes(saved.sub).buffer },
    toJSON: () => ({ endpoint, keys: { p256dh: 'p256dh-of-' + saved.sub!.slice(0, 4), auth: 'auth-of-this-phone' } }),
    async unsubscribe() {
      if (saved.stuck) throw new DOMException('no', 'AbortError')
      saved.log.push('unsubscribed')
      saved.sub = null
      saved.ended++
      keep()
      return true
    }
  }
  const later = <T>(value: T) => new Promise<T>(resolve => setTimeout(resolve, 20, value))
  const registration = {
    pushManager: {
      getSubscription: () => later(subscription()),
      subscribe(options: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }) {
        saved.log.push(options.userVisibleOnly ? 'subscribed' : 'subscribed silently')
        saved.sub = btoa(String.fromCharCode(...options.applicationServerKey)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
        keep()
        return later(subscription())
      }
    }
  }
  const worker = Object.assign(new EventTarget(), {
    register: () => Promise.resolve(registration), getRegistration: () => later(registration)
  })
  Object.defineProperty(worker, 'ready', { get: () => later(registration) })
  Object.defineProperty(navigator, 'serviceWorker', { get: () => worker })
}, { ...phone, key: KEY })

const phoneLog = (page: Page): Promise<string[]> => page.evaluate(() => JSON.parse(localStorage.getItem('fake.push')!).log)
const phoneKey = (page: Page): Promise<string | null> => page.evaluate(() => JSON.parse(localStorage.getItem('fake.push')!).sub)

const setKey = (home: Home, key: string) =>
  home.sql(`update app.push_config set vapid_public = $1, vapid_private = 'private'`, [key])
const saved = (home: Home) => home.sql(`select member_id, endpoint, p256dh, auth from public.push_subscriptions`)
/** `after` this many subscriptions of the phone that ended. */
const row = (who: Person, after = 0) => ({
  member_id: who.memberId, endpoint: 'https://push.example/this-phone' + (after || ''),
  p256dh: 'p256dh-of-' + KEY.slice(0, 4), auth: 'auth-of-this-phone'
})

const enable = (page: Page) => page.getByRole('button', { name: 'הפעלת התראות' })
const card = (page: Page) => page.getByRole('region', { name: 'התראות בטלפון', exact: true })
const panel = (page: Page) => page.getByRole('region', { name: 'ההתראות בטלפון הזה', exact: true })
const greeting = (page: Page) => page.getByRole('heading', { name: /שלום/ })
const nav = (page: Page, name: string) => page.getByRole('link', { name })

async function open(page: Page, who: Person, phone?: Phone, url = '/') {
  await signIn(page.context(), who)
  await fakePush(page, phone)
  await page.goto(url)
}

test('with no key from the server yet there is no button, and the app works', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.kids[0])
  await expect(greeting(page)).toBeVisible()
  await expect(nav(page, 'לוח')).toBeVisible()
  await expect(enable(page)).toHaveCount(0)
  await expect(card(page)).toHaveCount(0)
  await expect(panel(page)).toHaveCount(0)
  expect(await phoneLog(page)).toEqual([])
})

test('permission is asked only on a tap, and the phone is saved', async ({ page, request }) => {
  const home = await makeHome(request)
  await setKey(home, KEY)
  await open(page, home.kids[0])
  await expect(card(page)).toBeVisible()
  // One button, not two: the permanent place waits while the card is up.
  await expect(enable(page)).toHaveCount(1)
  expect(await phoneLog(page)).toEqual([])
  await enable(page).click()
  await expect(card(page).getByRole('status')).toHaveText('ההתראות פועלות בטלפון הזה.')
  expect(await phoneLog(page)).toEqual(['asked on a tap', 'subscribed'])
  expect(await phoneKey(page)).toBe(KEY)
  expect(await saved(home)).toEqual([row(home.kids[0])])

  await page.reload()
  await expect(panel(page)).toContainText('פועלות')
  await expect(card(page)).toHaveCount(0)
  await expect(enable(page)).toHaveCount(0)
  expect(await phoneLog(page)).toEqual(['asked on a tap', 'subscribed'])
})

test('turning off removes the phone, and it stays off', async ({ page, request }) => {
  const home = await makeHome(request)
  await setKey(home, KEY)
  await open(page, home.kids[0], { permission: 'granted', subscribed: KEY })
  await panel(page).getByRole('button', { name: 'לכבות' }).click()
  await expect(panel(page)).toContainText('כבויות')
  await expect.poll(() => phoneKey(page)).toBeNull()
  await expect.poll(() => saved(home)).toEqual([])

  await page.reload()
  await expect(panel(page)).toContainText('כבויות')
  await expect(card(page)).toHaveCount(0)
  expect(await saved(home)).toEqual([])
  await enable(page).click()
  await expect(panel(page)).toContainText('פועלות')
  await expect.poll(() => saved(home)).toEqual([row(home.kids[0], 1)])
})

test('a dismissed card stays away, and the permanent button stays', async ({ page, request }) => {
  const home = await makeHome(request)
  await setKey(home, KEY)
  await open(page, home.kids[0])
  await card(page).getByRole('button', { name: 'לא עכשיו' }).click()
  await expect(card(page)).toHaveCount(0)
  await expect(panel(page)).toContainText('כבויות')
  await page.reload()
  await expect(panel(page)).toBeVisible()
  await expect(card(page)).toHaveCount(0)
  await expect(enable(page)).toHaveCount(1)
  expect(await phoneLog(page)).toEqual([])
})

test('a refusal says how to allow it, and the app goes on working', async ({ page, request }) => {
  const home = await makeHome(request)
  await setKey(home, KEY)
  await home.addTask({ name: 'כלים' })
  await open(page, home.kids[0], { answer: 'denied' })
  await enable(page).click()
  await expect(card(page)).toContainText('ההתראות חסומות')
  await expect(card(page)).toContainText('הגדרות')
  await expect(enable(page)).toHaveCount(0)
  expect(await saved(home)).toEqual([])
  await page.getByRole('button', { name: 'אני על זה!' }).click()
  await expect(page.getByRole('region', { name: 'המטלות שלי' }).getByRole('article', { name: 'כלים' })).toBeVisible()
  await card(page).getByRole('button', { name: 'הבנתי' }).click()
  await expect(card(page)).toHaveCount(0)
  await expect(panel(page)).toContainText('ההתראות חסומות')
  await nav(page, 'היכל הפרסים').click()
  await expect(nav(page, 'היכל הפרסים')).toHaveAttribute('aria-current', 'page')
})

test('an iPhone in the browser is told to install first', async ({ page, request }, { project }) => {
  test.skip(project.name !== 'iphone')
  const home = await makeHome(request)
  await setKey(home, KEY)
  await open(page, home.kids[0], { installed: false })
  await expect(panel(page)).toContainText('הוספה למסך הבית')
  await expect(enable(page)).toHaveCount(0)
  await expect(card(page)).toHaveCount(0)
})

test('a browser with no push says so', async ({ page, request }) => {
  const home = await makeHome(request)
  await setKey(home, KEY)
  await open(page, home.kids[0], { supported: false })
  await expect(panel(page)).toContainText('לא תומך בהתראות')
  await expect(enable(page)).toHaveCount(0)
})

test('a lost subscription is made again on start', async ({ page, request }) => {
  const home = await makeHome(request)
  await setKey(home, KEY)
  await open(page, home.kids[0], { permission: 'granted' })
  await expect.poll(() => saved(home)).toEqual([row(home.kids[0])])
  expect(await phoneLog(page)).toEqual(['subscribed'])
})

test('a subscription made with another key is replaced on start', async ({ page, request }) => {
  const home = await makeHome(request)
  await setKey(home, KEY)
  await open(page, home.kids[0], { permission: 'granted', subscribed: OTHER_KEY })
  await expect.poll(() => saved(home)).toEqual([row(home.kids[0], 1)])
  expect(await phoneLog(page)).toEqual(['unsubscribed', 'subscribed'])
  expect(await phoneKey(page)).toBe(KEY)
})

test('a phone that moves to another member takes its notifications along', async ({ page, request }) => {
  const home = await makeHome(request)
  await setKey(home, KEY)
  const [first, second] = home.kids
  await first.rpc('save_push_subscription', { p: { endpoint: row(first).endpoint, p256dh: row(first).p256dh, auth: row(first).auth } })
  await open(page, second, { permission: 'granted', subscribed: KEY })
  await expect.poll(() => saved(home)).toEqual([row(second)])
  expect(await phoneLog(page)).toEqual([])
})

test('someone who was removed and came back, with the app open throughout, is told again', async ({ page, request }) => {
  const home = await makeHome(request)
  await setKey(home, KEY)
  const [noa] = home.kids
  await open(page, noa, { permission: 'granted', subscribed: KEY })
  await expect.poll(() => saved(home)).toEqual([row(noa)])
  const refreshNow = () => page.evaluate(() => dispatchEvent(new Event('focus')))
  await home.owner.rpc('remove_member', { p_member_id: noa.memberId })
  await refreshNow()
  await expect(page.getByRole('button', { name: 'להצטרף שוב' })).toBeVisible()
  expect(await saved(home)).toEqual([])
  await home.admit(noa, 'נועה')
  await refreshNow()
  await expect(greeting(page)).toBeVisible()
  await expect.poll(() => saved(home)).toEqual([row(noa)])
})

// -------------------------------------------------------------- one phone, one user after another

/** A home with two children who can sign in, and a phone on which the first has notifications on. */
async function shared(page: Page, request: Parameters<typeof makeHome>[0], { unsaved = false, ...phone }: Phone & {
  /** The notifications are not on yet. */
  unsaved?: boolean
} = {}) {
  const home = await makeHome(request, [])
  await setKey(home, KEY)
  const noa = await home.admit(await home.member('noa', PASSWORD), 'נועה')
  const itay = await home.admit(await home.member('itay', PASSWORD), 'איתי')
  await fakePush(page, { permission: 'granted', ...phone })
  await page.goto('/')
  await signInHere(page, 'noa')
  await expect(greeting(page)).toContainText('נועה')
  if (!unsaved) await expect.poll(() => saved(home)).toEqual([row(noa)])
  return { home, noa, itay }
}
/** By the parent who opened the home. */
async function setPassword(home: Home, of: Person, password: string) {
  const res = await fetch(`${process.env.HC_API_URL}/functions/v1/account`, {
    method: 'POST', headers: { authorization: `Bearer dev-${home.owner.userId}` },
    body: JSON.stringify({ action: 'reset_password', memberId: of.memberId, password })
  })
  expect(await res.json()).toEqual({ ok: true })
}
async function signInHere(page: Page, username: string) {
  await page.getByRole('button', { name: 'כבר יש לי משתמש' }).click()
  await enter(page, username)
}
const signedOut = (page: Page) => expect(page.getByRole('button', { name: 'כבר יש לי משתמש' })).toBeVisible({ timeout: 6000 })
const release = (page: Page) => page.evaluate(() => {
  localStorage.setItem('fake.push', JSON.stringify({ ...JSON.parse(localStorage.getItem('fake.push')!), stuck: false }))
})
const backToApp = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

test('signing out ends the notifications, and the next user gets their own', async ({ page, request }) => {
  const { home, itay } = await shared(page, request)
  await leave(page)
  await signedOut(page)
  expect(await saved(home)).toEqual([])
  expect(await phoneKey(page)).toBeNull()

  await signInHere(page, 'itay')
  await expect(greeting(page)).toContainText('איתי')
  await expect.poll(() => saved(home)).toEqual([row(itay, 1)])
  // Nothing was turned off by hand, and the phone has its permission.
  await expect(panel(page)).toContainText('פועלות')
})

test('coming back as the same user turns them on again', async ({ page, request }) => {
  const { home, noa } = await shared(page, request)
  await leave(page)
  await signedOut(page)
  await signInHere(page, 'noa')
  await expect.poll(() => saved(home)).toEqual([row(noa, 1)])
})

test('with no connection signing out works, and the phone stops all the same', async ({ page, request }) => {
  const { home, noa, itay } = await shared(page, request)
  await page.route('**/rpc/**', route => route.abort('internetdisconnected'))
  await leave(page)
  await signedOut(page)
  expect(await phoneKey(page)).toBeNull()
  // The server still holds an address, at which nobody is.
  expect(await saved(home)).toEqual([row(noa)])
  await page.unroute('**/rpc/**')
  await signInHere(page, 'itay')
  await expect.poll(() => saved(home)).toEqual(expect.arrayContaining([row(itay, 1)]))
})

test('a server that never answers does not hold up signing out', async ({ page, request }) => {
  await shared(page, request)
  await page.route('**/rpc/delete_push_subscription', () => { /* no answer */ })
  await leave(page)
  await signedOut(page)
  expect(await phoneKey(page)).toBeNull()
})

test('a phone that could not stop when its user left stops later, with nobody signed in', async ({ page, request }) => {
  await shared(page, request, { stuck: true })
  await page.route('**/rpc/delete_push_subscription', route => route.abort('internetdisconnected'))
  await leave(page)
  await signedOut(page)
  expect(await phoneKey(page)).toBe(KEY)
  await release(page)
  await page.reload()
  await signedOut(page)
  await expect.poll(() => phoneKey(page)).toBeNull()
})

test('and a phone that never could belongs to whoever signs in next', async ({ page, request }) => {
  const { home, itay } = await shared(page, request, { stuck: true })
  await page.route('**/rpc/delete_push_subscription', route => route.abort('internetdisconnected'))
  await leave(page)
  await signedOut(page)
  await signInHere(page, 'itay')
  await expect.poll(() => saved(home)).toEqual([row(itay)])
})

test('coming back to the app while signing out does not subscribe the phone again', async ({ page, request }) => {
  const { home } = await shared(page, request)
  let answer!: () => void
  const held = new Promise<void>(resolve => { answer = resolve })
  await page.route('**/rpc/delete_push_subscription', async route => { await held; await route.continue() })
  await leave(page)
  await expect.poll(() => phoneKey(page)).toBeNull()
  await backToApp(page)
  answer()
  await signedOut(page)
  await page.waitForTimeout(300)
  expect(await phoneKey(page)).toBeNull()
  expect(await saved(home)).toEqual([])
})

test('while signing out it says so, and a second tap changes nothing', async ({ page, request }) => {
  await shared(page, request)
  await page.route('**/rpc/delete_push_subscription', () => { /* no answer */ })
  await leave(page)
  const busy = page.getByRole('dialog').getByRole('button', { name: 'רק רגע...' })
  await expect(busy).toBeDisabled()
  // The focus stays where it was.
  await expect(busy).toBeFocused()
  await busy.click({ force: true })
  await page.waitForTimeout(300)
  await expect(busy).toBeVisible()
  await signedOut(page)
})

test('someone who waits outside also sees that the sign-out is under way', async ({ page, request }) => {
  const { home } = await shared(page, request)
  await home.sql(`update public.members set status = 'removed' where name = 'נועה'`)
  await page.reload()
  await page.route('**/rpc/delete_push_subscription', () => { /* no answer */ })
  await page.getByRole('button', { name: 'התנתקות' }).click()
  await expect(page.getByRole('button', { name: 'רק רגע...' })).toBeDisabled()
  await signedOut(page)
})

test('an answer that comes after signing out turns nothing on', async ({ page, request }) => {
  const { home } = await shared(page, request, { permission: 'default', slow: true, unsaved: true })
  await enable(page).first().click()
  await leave(page)
  await signedOut(page)
  await page.evaluate(() => dispatchEvent(new Event('answer')))
  await page.waitForTimeout(300)
  expect(await phoneLog(page)).toEqual(['asked on a tap'])
  expect(await saved(home)).toEqual([])
})

test('a new password ends the notifications of a phone, and signing in again brings them back', async ({ page, request }) => {
  const { home, noa } = await shared(page, request)
  await setPassword(home, noa, 'other-password-1')
  expect(await saved(home)).toEqual([])
  await page.evaluate(() => dispatchEvent(new Event('focus')))
  await signedOut(page)
  await page.getByRole('button', { name: 'כבר יש לי משתמש' }).click()
  await enter(page, 'noa', 'other-password-1')
  await expect.poll(() => saved(home)).toEqual([row(noa)])
})

test('a parent\'s own new password leaves the notifications of this phone on', async ({ page, request }) => {
  const { home, noa } = await shared(page, request)
  await home.sql(`update public.members set role = 'parent', gender = null where id = $1`, [noa.memberId])
  await noa.rpc('parent_unlock', { p_pin: '1234' })
  await page.goto('/?tab=parents')
  await toPart(page, 'בית')
  await (await unfold(page.getByRole('article', { name: 'נועה' }))).getByRole('button', { name: 'סיסמה חדשה' }).click()
  const reset = page.waitForResponse('**/functions/v1/account')
  await page.getByRole('dialog').getByLabel('סיסמה').fill('other-password-1')
  await page.getByRole('dialog').getByRole('button', { name: 'להחליף סיסמה' }).click()
  await reset
  await expect(page.getByRole('dialog')).toContainText('הסיסמה הוחלפה')
  await expect.poll(() => saved(home)).toEqual([row(noa)])
  expect(await phoneLog(page)).toEqual(['subscribed'])
})

test('after a lost session, someone else who only waits to join does not get the notifications', async ({ page, request }) => {
  const { home } = await shared(page, request)
  const dan = await home.member('dan', PASSWORD)
  await dan.rpc('join_household', { p_code: home.joinCode, p_name: 'דן' })
  await page.evaluate(() => localStorage.removeItem('hc.devUser'))
  await page.reload()
  await signedOut(page)
  // It may well be the same person who comes back.
  await page.waitForTimeout(300)
  expect(await phoneKey(page)).toBe(KEY)
  await signInHere(page, 'dan')
  await expect(page.getByRole('heading', { name: 'ממתין לאישור' })).toBeVisible()
  await expect.poll(() => phoneKey(page)).toBeNull()
})

test('a start with no connection mends by itself', async ({ page, request }) => {
  const home = await makeHome(request)
  await setKey(home, KEY)
  await page.route('**/rpc/save_push_subscription', route => route.abort('internetdisconnected'), { times: 1 })
  const failure = page.waitForEvent('requestfailed')
  await open(page, home.kids[0], { permission: 'granted', subscribed: KEY })
  await failure
  expect(await saved(home)).toEqual([])
  await expect(enable(page)).toHaveCount(0)
  // Coming back to the app.
  await expect.poll(async () => {
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    return saved(home)
  }).toEqual([row(home.kids[0])])
})

test('a tapped notification moves the open app to its tab', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.kids[0])
  await expect(nav(page, 'לוח')).toHaveAttribute('aria-current', 'page')
  const tap = (url: string) => page.evaluate(url =>
    navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open', url } })), url)
  await tap('/?tab=champions')
  await expect(nav(page, 'אלופים')).toHaveAttribute('aria-current', 'page')
  expect(new URL(page.url()).search).toBe('?tab=champions')
  await tap('/?tab=prizes')
  await expect(nav(page, 'היכל הפרסים')).toHaveAttribute('aria-current', 'page')
  await tap('/')
  await expect(nav(page, 'לוח')).toHaveAttribute('aria-current', 'page')
})

test('a notification that opens the app lands on its tab', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner, undefined, '/?tab=parents')
  await expect(nav(page, 'הורים')).toHaveAttribute('aria-current', 'page')
})

test('the built worker shows a push that arrives', async ({ page, context }, { project }) => {
  test.skip(project.name !== 'pixel')
  test.setTimeout(90_000)
  const root = join(import.meta.dirname, '../..')
  const outDir = join(root, 'test-results/built-push')
  process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:9'
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'test'
  await build({ root, logLevel: 'warn', build: { outDir, emptyOutDir: true } })
  const server = await preview({ root, logLevel: 'warn', build: { outDir }, preview: { host: '127.0.0.1', port: 5176, strictPort: true } })
  const origin = 'http://127.0.0.1:5176'
  try {
    await context.grantPermissions(['notifications'], { origin })
    const cdp = await context.newCDPSession(page)
    let registrationId = ''
    cdp.on('ServiceWorker.workerRegistrationUpdated', e => { registrationId ||= e.registrations[0]?.registrationId ?? '' })
    await cdp.send('ServiceWorker.enable')
    await page.goto(origin)
    await page.evaluate(async () => { await navigator.serviceWorker.ready })
    await expect.poll(() => registrationId).not.toBe('')
    const data = JSON.stringify({ title: 'תארי השבוע', body: 'בואו לראות', url: '/?tab=champions', tag: 'n1' })
    const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications())
      .map(n => ({ title: n.title, body: n.body, dir: n.dir, lang: n.lang, tag: n.tag, icon: new URL(n.icon).pathname, data: n.data })))
    // Twice, as after a retry: one notification.
    for (let i = 0; i < 2; i++) await cdp.send('ServiceWorker.deliverPushMessage', { origin, registrationId, data })
    await expect.poll(shown).toEqual([{
      title: 'תארי השבוע', body: 'בואו לראות', dir: 'rtl', lang: 'he', tag: 'n1',
      icon: '/icons/icon-192.png', data: { url: '/?tab=champions' }
    }])
  } finally {
    const http = server.httpServer as import('node:http').Server
    http.closeAllConnections()
    await new Promise(resolve => http.close(resolve))
  }
})
