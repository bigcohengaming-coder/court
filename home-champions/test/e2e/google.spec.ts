// Google's button, and every way back from Google's page.
import { expect, test, type Page } from '@playwright/test'
import { enter, fillUser, newUser, withGoogle } from './home.ts'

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

  for (const [press, said] of [['Cancel', 'בוטלה'], ['Fail', 'לא הצלחנו']]) {
    test(`from ״${title}״, ${press} at Google comes back there, says so, and the next try works`, async ({ page }) => {
      await page.goto('/?join=ABCD2345')
      await button(page, way).click()
      await google(page).click()
      await page.getByRole('button', { name: press }).click()
      await expect(heading(page, title)).toBeVisible()
      await expect(page.getByRole('alert')).toContainText(said)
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
  await newUser(page)
  await expect(heading(page, 'שלום נועה!')).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Pretend Google' })).toBeVisible()
  // Its old answer once more, which nobody here is waiting for.
  await page.getByRole('button', { name: 'Fail' }).click()
  await expect(heading(page, 'שלום נועה!')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(page.url()).not.toMatch(/error|#/)
})

for (const hash of [
  'error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired',
  'access_token=aaa.bbb.ccc&expires_in=3600&refresh_token=ddd&token_type=bearer&type=signup'
]) {
  test(`an old link (#${hash.split('=')[0]}) opens the first screen, with a clean address`, async ({ page }) => {
    await page.goto(`/?join=ABCD2345#${hash}`)
    await expect(button(page, 'יצירת משתמש חדש')).toBeVisible()
    expect(page.url()).not.toContain('#')
    expect(search(page)).toBe('?join=ABCD2345')
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('aaa.bbb.ccc')
  })
}

test('after signing out, the last username on the phone is filled in', async ({ page }) => {
  await page.goto('/')
  await button(page, 'כבר יש לי משתמש').click()
  await expect(page.getByLabel('שם משתמש')).toHaveValue('')
  await button(page, 'חזרה').click()
  await newUser(page, { username: 'Noa.K' })
  await expect(heading(page, 'שלום נועה!')).toBeVisible()
  await button(page, 'התנתקות').click()
  await button(page, 'כבר יש לי משתמש').click()
  await expect(page.getByLabel('שם משתמש')).toHaveValue('noa.k')
  await enter(page, 'noa.k')
  await expect(heading(page, 'שלום נועה!')).toBeVisible()
})
