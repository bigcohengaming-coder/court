// Opened from a link in another app, in the browser that is inside it.
import { expect, test, type Browser, type Page } from '@playwright/test'
import { askCode, fillUser, mailed, typeCode, withCode } from './home.ts'

const AGENTS = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/21F79 Instagram 331.0.3.29.90 (iPhone14,5; iOS 17_5; he_IL; he; scale=3.00; 1170x2532; 600000000)',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UQ1A.240205.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.6367.82 Mobile Safari/537.36 Instagram 331.0.0.37.90 Android (34/14; 420dpi; 1080x2209; Google; Pixel 7; panther; he_IL; 600000000)'
}
test.beforeEach(({ request }) => request.post(`${process.env.HC_API_URL}/test/reset`, { data: {} }))

const PHONES = ['iphone', 'android'] as const
/** `left`: it has gone to Chrome by itself already. Chromium takes no touches for a while after that. */
async function inside(browser: Browser, phone: keyof typeof AGENTS, left = true) {
  const page = await (await browser.newContext({ userAgent: AGENTS[phone] })).newPage()
  // Once, so that a test can take it back.
  if (left) await page.addInitScript(() => {
    if (localStorage.getItem('test.left')) return
    localStorage.setItem('test.left', '1')
    sessionStorage.setItem('hc.outside', '1')
  })
  return page
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const card = (page: Page) => page.getByRole('region', { name: 'כדאי לפתוח בדפדפן הרגיל' })
const google = (page: Page) => page.getByRole('button', { name: 'להמשיך עם Google' })
const copyLink = (page: Page) => button(page, 'להעתיק את הקישור')

for (const phone of PHONES) {
  test(`inside Instagram on ${phone} there is a way out, and Google is not offered`, async ({ browser, baseURL }) => {
    const page = await inside(browser, phone)
    await page.goto('/?join=ABCD2345&igsh=xyz')
    await expect(card(page)).toContainText('Google')
    await expect(card(page)).toContainText('התקנה')
    await expect(card(page)).toContainText('התראות')
    await expect(card(page)).toContainText('•••')
    const chrome = page.getByRole('link', { name: 'לפתוח ב-Chrome' })
    if (phone === 'iphone') {
      await expect(card(page)).toContainText('פתיחה בדפדפן חיצוני')
      await expect(chrome).toHaveCount(0)
    } else {
      await expect(chrome).toHaveAttribute('href',
        `intent://${new URL(baseURL!).host}/?join=ABCD2345#Intent;scheme=http;package=com.android.chrome;end`)
    }
    for (const way of [['יצירת משתמש חדש'], ['כבר יש לי משתמש'], ['כבר יש לי משתמש', 'קוד למייל']]) {
      for (const press of way) await button(page, press).click()
      await expect(card(page)).toBeVisible()
      await expect(page.locator('form')).toBeVisible()
      await expect(google(page)).toHaveCount(0)
      await expect(page.locator('main')).not.toContainText('או עם Google')
      if (way[0] === 'יצירת משתמש חדש') await expect(page.locator('.or')).toHaveCount(0)
      for (const _ of way) await button(page, 'חזרה').click()
    }
    await page.context().close()
  })

  test(`inside Instagram on ${phone} nothing is blocked: a code by email makes a user`, async ({ browser }) => {
    const page = await inside(browser, phone)
    await page.goto('/?join=ABCD2345')
    await button(page, 'יצירת משתמש חדש').click()
    await withCode(page)
    await fillUser(page)
    await button(page, 'מצטרפים עם קוד').click()
    await expect(page.getByLabel('קוד ההצטרפות')).toHaveValue('ABCD2345')
    await page.context().close()
  })
}

test('the link is copied with the join code, and with nothing that Instagram added', async ({ browser, baseURL }) => {
  const page = await inside(browser, 'iphone')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  for (const [query, copied] of [['?join=ABCD2345&igsh=xyz', '/?join=ABCD2345'], ['?igsh=xyz', '/']]) {
    await page.goto('/' + query)
    await copyLink(page).click()
    await expect(card(page).getByRole('status')).toContainText('הקישור הועתק')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(baseURL + copied)
  }
  await page.context().close()
})

test('where copying is refused the address is there to be selected', async ({ browser, baseURL }) => {
  const page = await inside(browser, 'iphone')
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('no')) } })
  })
  await page.goto('/?join=ABCD2345')
  await copyLink(page).click()
  await expect(card(page).getByRole('status')).toContainText('לא הצלחנו להעתיק')
  const address = card(page).getByText(`${baseURL}/?join=ABCD2345`, { exact: true })
  await expect(address).toBeVisible()
  await expect(address).toHaveCSS('user-select', 'all')
  await page.context().close()
})

test('an ordinary browser shows nothing of it', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { get: () => true }) })
  await page.goto('/')
  await expect(button(page, 'יצירת משתמש חדש')).toBeVisible()
  await expect(card(page)).toHaveCount(0)
  await button(page, 'יצירת משתמש חדש').click()
  await expect(google(page)).toBeVisible()
})

test('it fits a narrow phone, with large letters too', async ({ browser }) => {
  const shots = process.env.HC_SHOTS
  for (const phone of PHONES) {
    const page = await inside(browser, phone)
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('no')) } })
    })
    await page.goto('/?join=ABCD2345')
    for (const screen of ['start', 'new']) {
      if (screen === 'new') await button(page, 'יצירת משתמש חדש').click()
      else await copyLink(page).click()
      await expect(card(page)).toBeVisible()
      for (const width of [320, 390]) for (const size of ['100%', '200%']) {
        await page.setViewportSize({ width, height: 720 })
        await page.evaluate(size => { document.documentElement.style.fontSize = size }, size)
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${phone} ${screen} ${width} ${size}`).toBeLessThanOrEqual(width)
        const small = await page.evaluate(() => [...document.querySelectorAll('main a, main button, main input')]
          .filter(e => e.getBoundingClientRect().height < 44 || e.getBoundingClientRect().width < 44).map(e => e.outerHTML))
        expect(small, `${phone} ${screen} ${width} ${size}`).toEqual([])
        if (shots) await page.screenshot({ fullPage: true,
          path: `${shots}/instagram-${phone}-${screen}-${width}${size === '200%' ? '-large' : ''}-${test.info().project.name}.png` })
      }
    }
    await page.context().close()
  }
})

// ------------------------------------------------------------------------- by itself, on Android

/** Every address that the page has tried to leave for. */
async function departures(page: Page) {
  const seen: string[] = []
  await page.exposeFunction('leavingFor', (url: string) => { if (url.startsWith('intent:')) seen.push(url) })
  await page.addInitScript(() => {
    ;(window as any).navigation.addEventListener('navigate', (e: any) => { (window as any).leavingFor(e.destination.url) })
  })
  return seen
}
const start = (page: Page) => button(page, 'יצירת משתמש חדש')
/** As long as it could take, and longer. */
const settled = (page: Page) => page.waitForTimeout(700)

test('on Android it goes to Chrome by itself, once, with the join code', async ({ browser, baseURL }) => {
  const page = await inside(browser, 'android', false)
  const seen = await departures(page)
  await page.goto('/?join=ABCD2345&igsh=xyz')
  const chrome = `intent://${new URL(baseURL!).host}/?join=ABCD2345#Intent;scheme=http;package=com.android.chrome;end`
  await expect.poll(() => seen).toEqual([chrome])
  // Where nothing came of it, the card is there.
  await expect(card(page).getByRole('link', { name: 'לפתוח ב-Chrome' })).toBeVisible()

  await page.reload()
  await expect(start(page)).toBeVisible()
  await page.goto('/privacy.html')
  await page.goBack()
  await expect(start(page)).toBeVisible()
  await page.goto('/')
  await expect(start(page)).toBeVisible()
  await settled(page)
  expect(seen).toHaveLength(1)
  await page.context().close()
})

test('not while a code by email is waited for, and not once somebody is signed in', async ({ browser }) => {
  const page = await inside(browser, 'android')
  await page.goto('/')
  await start(page).click()
  await askCode(page)
  const again = () => page.evaluate(() => sessionStorage.clear())
  const seen = await departures(page)
  await again()
  await page.reload()
  await expect(page.getByLabel('הקוד מהמייל')).toBeVisible()
  await settled(page)
  expect(seen).toEqual([])

  await typeCode(page, await mailed(page))
  await expect(button(page, 'ליצור משתמש')).toBeVisible()
  await again()
  await page.reload()
  await expect(button(page, 'ליצור משתמש')).toBeVisible()
  await settled(page)
  expect(seen).toEqual([])
  await page.context().close()
})

/** On Android, with the page still waiting for its picture, so that it has not left yet. */
async function held(browser: Browser): Promise<{ page: Page; seen: string[]; arrive(): Promise<void> }> {
  const page = await inside(browser, 'android', false)
  const seen = await departures(page)
  let release = () => {}
  const until = new Promise<void>(resolve => { release = resolve })
  await page.route('**/icons/icon.svg', async route => { await until; await route.continue() })
  await page.goto('/', { waitUntil: 'commit' })
  await expect(start(page)).toBeVisible()
  // Now and then this Chromium drops every touch on a page that is still loading, before the page
  // hears of it, or has the picture already. Then another is taken.
  await page.evaluate(() => addEventListener('click', () => { document.title = 'heard' }, { once: true }))
  await page.locator('h1').click()
  await page.waitForTimeout(100)
  if (await page.title() !== 'heard' || await page.evaluate(() => document.readyState) === 'complete') {
    await page.context().close()
    return held(browser)
  }
  return {
    page, seen,
    async arrive() {
      release()
      await page.waitForLoadState('load')
      await settled(page)
    }
  }
}

test('a page that is slow to load goes once it has, if nothing was done meanwhile', async ({ browser }) => {
  const { page, seen, arrive } = await held(browser)
  await settled(page)
  expect(seen).toEqual([])
  await arrive()
  expect(seen).toHaveLength(1)
  await page.context().close()
})

for (const [what, act] of [
  ['asked for a code', async page => { await start(page).click(); await askCode(page) }],
  ['asked for a code and went back to the first screen', async page => {
    await start(page).click()
    await askCode(page)
    await button(page, 'חזרה').click()
    await button(page, 'חזרה').click()
    await expect(start(page)).toBeVisible()
  }],
  ['asked for a code that is still being sent', async page => {
    await page.route('**/auth/v1/otp', () => {})
    await start(page).click()
    await page.getByLabel('כתובת מייל').fill('noa@example.com')
    await button(page, 'לשלוח לי קוד').click()
  }],
  ['signed in', async page => {
    await start(page).click()
    await withCode(page)
    await expect(button(page, 'ליצור משתמש')).toBeVisible()
  }]
] as [string, (page: Page) => Promise<void>][]) {
  test(`a page that is slow to load does not move somebody who has ${what}`, async ({ browser }) => {
    const { page, seen, arrive } = await held(browser)
    await act(page)
    await arrive()
    expect(seen).toEqual([])
    await page.context().close()
  })
}

test('not where it could not be remembered, which would go round and round', async ({ browser }) => {
  for (const how of ['throws', 'forgets']) {
    const page = await inside(browser, 'android', false)
    const seen = await departures(page)
    await page.addInitScript(how => {
      const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (name, value) {
        if (this !== sessionStorage) return set.call(this, name, value)
        if (how === 'throws') throw new DOMException('full', 'QuotaExceededError')
      }
    }, how)
    await page.goto('/')
    await expect(card(page)).toBeVisible()
    await settled(page)
    expect(seen, how).toEqual([])
    await page.context().close()
  }
})

test('not on an iPhone, nor in ordinary Chrome', async ({ browser }) => {
  for (const userAgent of [AGENTS.iphone,
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36']) {
    const page = await (await browser.newContext({ userAgent })).newPage()
    const seen = await departures(page)
    await page.goto('/?join=ABCD2345')
    await expect(start(page)).toBeVisible()
    await settled(page)
    expect(seen).toEqual([])
    await page.context().close()
  }
})

test('the card stands above everything else on the screen', async ({ browser }) => {
  const page = await inside(browser, 'iphone')
  await page.goto('/')
  const above = async (name: string) =>
    expect((await card(page).boundingBox())!.y).toBeLessThan((await button(page, name).boundingBox())!.y)
  await above('יצירת משתמש חדש')
  expect((await card(page).boundingBox())!.y).toBeLessThan((await page.locator('.intro').boundingBox())!.y)
  await start(page).click()
  await above('לשלוח לי קוד')
  // The screen's own heading is what is read out.
  await expect(page.getByRole('heading', { name: 'יצירת משתמש חדש' })).toBeFocused()
  await page.context().close()
})
