// Google's button, and every way back from Google's page.
import { expect, test, type Page } from '@playwright/test'
import { askCode, fillUser, mailed, typeCode, withCode, withGoogle } from './home.ts'

const api = () => process.env.HC_API_URL!
test.beforeEach(async ({ request, context }) => {
  await request.post(`${api()}/test/reset`, { data: {} })
  await context.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { get: () => true }) })
})

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })
const google = (page: Page) => button(page, 'להמשיך עם Google')
const form = (page: Page) => button(page, 'ליצור משתמש')
const search = (page: Page) => new URL(page.url()).search

const SCREENS = [
  { way: 'יצירת משתמש חדש', title: 'יצירת משתמש חדש' },
  { way: 'כבר יש לי משתמש', title: 'כניסה' }
]

for (const { way, title } of SCREENS) {
  test(`the button is on the screen ״${title}״, as Google wants it`, async ({ page }) => {
    await page.goto('/')
    await button(page, way).click()
    const look = await google(page).evaluate(e => {
      const { backgroundColor, color, borderTopColor } = getComputedStyle(e)
      const [logo, text] = [e.querySelector('svg')!.getBoundingClientRect(), e.querySelector('span')!.getBoundingClientRect()]
      return { backgroundColor, color, borderTopColor, height: e.getBoundingClientRect().height, logo: logo.width, before: logo.left >= text.right }
    })
    expect(look).toMatchObject({ backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(31, 31, 31)', borderTopColor: 'rgb(116, 119, 117)', logo: 20, before: true })
    expect(look.height).toBeGreaterThanOrEqual(44)
  })

  for (const [press, said] of [['Cancel', 'בוטלה או נחסמה'], ['Fail', 'לא הצלחנו']]) {
    test(`from ״${title}״, ${press} at Google comes back there, says so, and the next try works`, async ({ page }) => {
      await page.goto('/?join=ABCD2345')
      await button(page, way).click()
      await google(page).click()
      await page.getByRole('button', { name: press }).click()
      await expect(heading(page, title)).toBeVisible()
      await expect(page.getByRole('alert')).toContainText(said)
      await expect(page.getByRole('alert')).toContainText('קוד למייל')
      await expect(button(page, title === 'כניסה' ? 'קוד למייל' : 'לשלוח לי קוד')).toBeInViewport()
      expect(new URL(page.url()).hash).toBe('')
      expect(search(page)).toBe('?join=ABCD2345')
      // It is old news on any other screen, and after a reload.
      await button(page, 'חזרה').click()
      await expect(button(page, 'יצירת משתמש חדש')).toBeVisible()
      await button(page, way).click()
      await expect(google(page)).toBeVisible()
      await expect(page.getByRole('alert')).toHaveCount(0)
      await withGoogle(page)
      await expect(form(page)).toBeVisible()
      expect(search(page)).toBe('?join=ABCD2345')
    })
  }
}

test('no connection on the way back is said, and tried again', async ({ page }) => {
  await page.goto('/')
  await button(page, 'יצירת משתמש חדש').click()
  await page.route('**/auth/v1/token*', route => route.abort('internetdisconnected'), { times: 1 })
  await withGoogle(page)
  await expect(page.getByRole('alert')).toContainText('לא הצלחנו')
  await withGoogle(page)
  await expect(form(page)).toBeVisible()
})

test('with no connection the button stays on the screen, and says so', async ({ page, context }) => {
  await page.goto('/')
  await button(page, 'כבר יש לי משתמש').click()
  await context.setOffline(true)
  await google(page).click()
  await expect(page.getByRole('alert')).toHaveText('אין חיבור לאינטרנט. נסו שוב.')
  await context.setOffline(false)
  await withGoogle(page)
  await expect(form(page)).toBeVisible()
})

test('a project where Google is off says so, with the way by email', async ({ page }) => {
  await page.route('**/auth/v1/settings', route => route.fulfill({ json: { external: { google: false } } }))
  await page.goto('/')
  await button(page, 'יצירת משתמש חדש').click()
  await google(page).click()
  await expect(page.getByRole('alert')).toContainText('אפשר לקבל קוד למייל')
  await withCode(page)
  await expect(form(page)).toBeVisible()
})

test('the button waits while the page is leaving, and works again when the back button restores the page', async ({ page }) => {
  await page.goto('/')
  await button(page, 'יצירת משתמש חדש').click()
  // An answer that leaves the page where it is.
  await page.route('**/auth/v1/authorize*', route => route.fulfill({ status: 204 }), { times: 1 })
  await google(page).click()
  await expect(button(page, 'רק רגע...')).toHaveAttribute('aria-disabled', 'true')
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await withGoogle(page)
  await expect(form(page)).toBeVisible()
})

test('it works again by itself where nothing says that the person is back', async ({ page }) => {
  await page.goto('/')
  await button(page, 'יצירת משתמש חדש').click()
  await page.route('**/auth/v1/authorize*', route => route.fulfill({ status: 204 }), { times: 1 })
  await google(page).click()
  await expect(button(page, 'רק רגע...')).toBeVisible()
  await expect(google(page)).toBeVisible({ timeout: 10_000 })
})

test('signing in with Google: with a user it is a sign-in, and without one the form', async ({ page, request }) => {
  await request.post(`${api()}/test/user`, { data: { username: 'dan', name: 'דן', email: 'dan@example.com' } })
  await page.goto('/')
  await button(page, 'כבר יש לי משתמש').click()
  await withGoogle(page, 'dan@example.com')
  await expect(heading(page, 'שלום דן!')).toBeVisible()
  await button(page, 'התנתקות').click()
  await button(page, 'כבר יש לי משתמש').click()
  await withGoogle(page, 'new@example.com', 'גל')
  await expect(form(page)).toBeVisible()
  await expect(page.getByLabel('השם שלך')).toHaveValue('גל')
  await expect(page.getByText('new@example.com')).toBeVisible()
})

test('the form that was not finished is what the app opens on next time', async ({ page, context }) => {
  await page.goto('/')
  await button(page, 'יצירת משתמש חדש').click()
  await withGoogle(page)
  await expect(form(page)).toBeVisible()
  await page.close()
  const next = await context.newPage()
  await next.goto('/')
  await fillUser(next)
  await expect(heading(next, 'שלום נועה!')).toBeVisible()
  // And from then on it is the user that it opens on.
  await next.close()
  const last = await context.newPage()
  await last.goto('/')
  await expect(heading(last, 'שלום נועה!')).toBeVisible()
  await expect(button(last, 'מצטרפים עם קוד')).toBeVisible()
  await expect(button(last, 'פותחים בית חדש')).toBeVisible()
})

test('the back button, into Google\'s page and past it, loses nothing', async ({ page }) => {
  await page.goto('/')
  await button(page, 'יצירת משתמש חדש').click()
  await withGoogle(page)
  await fillUser(page)
  await expect(heading(page, 'שלום נועה!')).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Pretend Google' })).toBeVisible()
  // Its old answer once more, which nobody here is waiting for.
  await page.getByRole('button', { name: 'Fail' }).click()
  await expect(heading(page, 'שלום נועה!')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(page.url()).not.toMatch(/error|#/)
})

// ------------------------------------------------------------------------- beside the code by email

test('the two ways stand in their order, with ״או״ between', async ({ page }) => {
  await page.goto('/')
  const order = () => page.locator('main').evaluate(main =>
    [...main.querySelectorAll('input, button.button, button.google, .or')].map(e => (e as HTMLInputElement).name || e.textContent))
  await button(page, 'יצירת משתמש חדש').click()
  expect(await order()).toEqual(['email', 'לשלוח לי קוד', 'או', 'להמשיך עם Google'])
  await button(page, 'חזרה').click()
  await button(page, 'כבר יש לי משתמש').click()
  expect(await order()).toEqual(['login', 'password', 'כניסה', 'או', 'קוד למייל', 'להמשיך עם Google'])
})

const kept = (page: Page) => page.evaluate(() => localStorage.getItem('hc.code'))

for (const [press, said] of [['Cancel', 'בוטלה או נחסמה'], ['Fail', 'לא הצלחנו']]) {
  test(`with a code by email on its way, ${press} at Google is said, and the code still works`, async ({ page }) => {
    await page.goto('/?join=ABCD2345')
    await button(page, 'יצירת משתמש חדש').click()
    await askCode(page)
    await button(page, 'חזרה').click()
    await google(page).click()
    await page.getByRole('button', { name: press }).click()
    await expect(page.getByRole('alert')).toContainText(said)
    await expect(page.getByLabel('כתובת מייל')).toHaveValue('noa@example.com')
    await button(page, 'לשלוח לי קוד').click()
    await typeCode(page, await mailed(page))
    await expect(form(page)).toBeVisible()
    expect(search(page)).toBe('?join=ABCD2345')
    expect(await kept(page)).toBeNull()
  })
}

test('with a code by email on its way, coming in with Google ends the wait', async ({ page }) => {
  await page.goto('/?join=ABCD2345')
  await button(page, 'יצירת משתמש חדש').click()
  await askCode(page)
  await button(page, 'חזרה').click()
  await withGoogle(page)
  await expect(page.getByLabel('השם שלך')).toHaveValue('נועה כהן')
  expect(await kept(page)).toBeNull()
  await fillUser(page)
  await button(page, 'מצטרפים עם קוד').click()
  await expect(page.getByLabel('קוד ההצטרפות')).toHaveValue('ABCD2345')
})

test('a trip to Google that was left for a code by email changes nothing when it ends after all', async ({ page, context }) => {
  await page.goto('/')
  await button(page, 'יצירת משתמש חדש').click()
  await google(page).click()
  await expect(page.getByRole('heading', { name: 'Pretend Google' })).toBeVisible()
  const app = await context.newPage()
  await app.goto('/')
  await button(app, 'יצירת משתמש חדש').click()
  await withCode(app)
  await fillUser(app)
  await expect(heading(app, 'שלום נועה!')).toBeVisible()
  await page.getByLabel('Email').fill('dan@example.com')
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(heading(page, 'שלום נועה!')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a join link leads through both ways to the same field', async ({ browser }) => {
  for (const way of [withGoogle, withCode]) {
    const context = await browser.newContext()
    await context.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { get: () => true }) })
    const page = await context.newPage()
    await page.goto('/?join=ABCD2345')
    await button(page, 'יצירת משתמש חדש').click()
    await way(page, way === withGoogle ? 'noa@example.com' : 'dan@example.com')
    await fillUser(page, { username: way === withGoogle ? 'noa' : 'dan' })
    await button(page, 'מצטרפים עם קוד').click()
    await expect(page.getByLabel('קוד ההצטרפות')).toHaveValue('ABCD2345')
    await context.close()
  }
})

for (const [first, second] of [['Google', 'a code'], ['a code', 'Google']]) {
  test(`one address is one user: made with ${first}, entered with ${second}`, async ({ page }) => {
    const by = (way: string) => way === 'Google' ? withGoogle(page) : withCode(page)
    const id = () => page.evaluate(() => JSON.parse(localStorage.getItem('hc.devUser')!).id)
    await page.goto('/')
    await button(page, 'יצירת משתמש חדש').click()
    await by(first)
    await fillUser(page)
    await expect(heading(page, 'שלום נועה!')).toBeVisible()
    const made = await id()
    await button(page, 'התנתקות').click()
    await button(page, 'כבר יש לי משתמש').click()
    if (second === 'a code') await button(page, 'קוד למייל').click()
    await by(second)
    await expect(heading(page, 'שלום נועה!')).toBeVisible()
    expect(await id()).toBe(made)
  })
}

test('the screens fit a narrow phone, with large letters too', async ({ page }) => {
  const shots = process.env.HC_SHOTS
  const fits = async (name: string) => {
    for (const width of [320, 390]) for (const size of ['100%', '200%']) {
      await page.setViewportSize({ width, height: 720 })
      await page.evaluate(size => { document.documentElement.style.fontSize = size }, size)
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${name} ${width} ${size}`).toBeLessThanOrEqual(width)
      const small = await page.evaluate(() => [...document.querySelectorAll('main button, main input, main a')]
        .filter(e => e.getBoundingClientRect().height < 44 || e.getBoundingClientRect().width < 44).map(e => e.outerHTML))
      expect(small, `${name} ${width} ${size}`).toEqual([])
      if (shots) await page.screenshot({ path: `${shots}/${name}-${width}${size === '200%' ? '-large' : ''}-${test.info().project.name}.png`, fullPage: true })
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = '' })
  }
  await page.goto('/')
  for (const [way, name] of [['יצירת משתמש חדש', 'new'], ['כבר יש לי משתמש', 'signin']]) {
    await button(page, way).click()
    await fits(name)
    await google(page).click()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByRole('alert')).toBeVisible()
    await fits(`${name}-cancelled`)
    await button(page, 'חזרה').click()
  }
})
