// A project with "Confirm email" on: the opening parent's way from the form to the home, and
// the page that the emailed link opens.
import { expect, test, type Page } from '@playwright/test'
import { enter, newUser, PASSWORD } from './home.ts'

const api = () => process.env.HC_API_URL!
const EMAIL = 'mom@example.com'
const NOT_YET = 'האימייל עוד לא אושר'

type Mail = { email: string; redirectTo: string }

test.beforeEach(async ({ request, context }) => {
  await request.post(`${api()}/test/reset`, { data: {} })
  await request.post(`${api()}/test/confirmation`, { data: {} })
  // As opened from the home-screen icon, which is where an iPhone opens a home.
  await context.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { get: () => true }) })
})

const outbox = async (page: Page): Promise<Mail[]> => (await page.request.post(`${api()}/test/outbox`, { data: {} })).json()
const clickTheLink = (page: Page, email = EMAIL) => page.request.post(`${api()}/test/confirm`, { data: { email } })

async function fillHome(page: Page, email = EMAIL) {
  await page.getByLabel('שם הבית').fill('משפחת כהן')
  await page.getByLabel('אימייל').fill(email)
  await page.getByLabel('קוד סודי להורים', { exact: true }).fill('1234')
  await page.getByLabel('שוב את הקוד הסודי').fill('1234')
}
const submit = (page: Page) => page.getByRole('button', { name: 'לפתוח את הבית' }).click()
const checkStep = (page: Page) => page.getByRole('heading', { name: 'בדקו את המייל' })
const proceed = (page: Page) => page.getByRole('button', { name: 'אישרתי, להמשיך' })
const resend = (page: Page) => page.getByRole('button', { name: /לשלוח שוב/ })

async function upToCheck(page: Page, email = EMAIL) {
  await page.goto('/')
  await newUser(page, { name: 'אמא', username: 'mom' })
  await page.getByRole('button', { name: 'פותחים בית חדש' }).click()
  await fillHome(page, email)
  await submit(page)
}

test('the home is opened after the link is clicked, from what was already typed', async ({ page }) => {
  await upToCheck(page)
  await expect(checkStep(page)).toBeFocused()
  await expect(page.getByText(EMAIL)).toBeVisible()
  await expect(page.getByText('לוחצים על הקישור במייל וחוזרים לכאן')).toBeVisible()
  await expect(page.getByLabel('שם הבית')).toBeHidden()
  expect(await outbox(page)).toEqual([{ email: EMAIL, redirectTo: new URL(page.url()).origin }])

  await proceed(page).click()
  await expect(page.getByRole('alert')).toContainText(NOT_YET)
  await expect(checkStep(page)).toBeVisible()

  await clickTheLink(page)
  await proceed(page).click()
  await expect(page.getByTestId('join-code')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'משפחת כהן' })).toBeVisible()
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state]))
  expect(stored).not.toContain(PASSWORD)
})

test('a username that was taken while the email waited is chosen again, with the rest kept', async ({ page, request }) => {
  await upToCheck(page)
  await request.post(`${api()}/functions/v1/account`, { data: { action: 'create', username: 'mom', password: 'someone-else' } })
  await clickTheLink(page)
  await proceed(page).click()
  const username = page.getByLabel('שם משתמש')
  await expect(username).toHaveAccessibleDescription(/כבר תפוס/)
  await expect(username).toBeFocused()
  await expect(checkStep(page)).toHaveCount(0)
  await expect(page.getByLabel('שם הבית')).toHaveValue('משפחת כהן')
  await expect(page.getByLabel('קוד סודי להורים', { exact: true })).toHaveValue('1234')
  await expect(page.getByLabel('שוב את הקוד הסודי')).toHaveValue('1234')
  await username.fill('ima')
  await submit(page)
  await expect(page.getByTestId('join-code')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'משפחת כהן' })).toBeVisible()
  expect(await outbox(page)).toHaveLength(1)
})

test('a lost answer to signing up, with the link clicked meanwhile, goes on', async ({ page }) => {
  await page.route('**/auth', async route => {
    await route.fetch()
    await route.abort('internetdisconnected')
  }, { times: 1 })
  await upToCheck(page)
  await expect(page.getByRole('alert')).toBeVisible()
  await clickTheLink(page)
  await submit(page)
  await expect(page.getByTestId('join-code')).toBeVisible()
})

test('a lost answer to opening the home shows its join code all the same', async ({ page }) => {
  await upToCheck(page)
  await clickTheLink(page)
  await page.route('**/rpc/create_household', async route => {
    await route.fetch()
    await route.abort('internetdisconnected')
  }, { times: 1 })
  await proceed(page).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await proceed(page).click()
  await expect(page.getByTestId('join-code')).toBeVisible()
})

test('the mail can be sent again, after a wait', async ({ page }) => {
  await page.clock.install()
  await upToCheck(page)
  await expect(resend(page)).toBeDisabled()
  await expect(resend(page)).toHaveText(/בעוד \d+ שניות/)
  await page.clock.fastForward(61_000)
  await expect(resend(page)).toHaveText('לשלוח שוב את המייל')
  await resend(page).click()
  await expect(page.getByRole('status').filter({ hasText: 'נשלח' })).toBeVisible()
  expect(await outbox(page)).toHaveLength(2)
  await expect(resend(page)).toBeDisabled()
})

test('a mistyped address can be corrected, with the rest still filled in', async ({ page }) => {
  await upToCheck(page, 'mon@example.com')
  await page.getByRole('button', { name: 'לתקן את הכתובת' }).click()
  await expect(page.getByLabel('שם הבית')).toHaveValue('משפחת כהן')
  await expect(page.getByLabel('קוד סודי להורים', { exact: true })).toHaveValue('1234')
  // Unchanged, no second mail: the built-in mailer sends only a few an hour.
  await submit(page)
  await expect(checkStep(page)).toBeVisible()
  expect(await outbox(page)).toHaveLength(1)
  await page.getByRole('button', { name: 'לתקן את הכתובת' }).click()
  await page.getByLabel('אימייל').fill(EMAIL)
  await submit(page)
  await expect(page.getByText(EMAIL)).toBeVisible()
  expect((await outbox(page)).map(m => m.email)).toEqual(['mon@example.com', EMAIL])
})

test('every way back from the mail screen leads to the form, with everything kept', async ({ page }) => {
  await upToCheck(page)
  await expect(checkStep(page)).toBeVisible()
  const kept = async () => {
    await expect(page.getByRole('heading', { name: 'פותחים בית חדש' })).toBeVisible()
    await expect(page.getByLabel('שם הבית')).toHaveValue('משפחת כהן')
    await expect(page.getByLabel('אימייל')).toHaveValue(EMAIL)
    await expect(page.getByLabel('קוד סודי להורים', { exact: true })).toHaveValue('1234')
    await expect(page.getByLabel('שוב את הקוד הסודי')).toHaveValue('1234')
  }
  // One button leads back, not two that lead to different places.
  await expect(page.getByRole('button', { name: 'חזרה' })).toHaveCount(0)
  await page.getByRole('button', { name: 'לתקן את הכתובת' }).click()
  await kept()
  await expect(page.getByLabel('אימייל')).toBeFocused()
  await submit(page)
  await expect(checkStep(page)).toBeVisible()
  await page.goBack()
  await kept()
  await expect(page.getByLabel('אימייל')).toBeFocused()

  // Even from a step further back.
  await page.goBack()
  await page.getByRole('button', { name: 'פותחים בית חדש' }).click()
  await kept()
  await submit(page)
  await expect(checkStep(page)).toBeVisible()
  expect(await outbox(page)).toHaveLength(1)
})

test('whoever goes back before the mail was sent is not moved on to its screen', async ({ page }) => {
  let answer!: () => void
  const held = new Promise<void>(resolve => { answer = resolve })
  await page.route('**/auth', async route => {
    await held
    await route.continue()
  })
  await upToCheck(page)
  await page.getByRole('button', { name: 'חזרה' }).click()
  const open = page.getByRole('button', { name: 'פותחים בית חדש' })
  await expect(open).toBeVisible()
  const answered = page.waitForResponse('**/auth')
  answer()
  await answered
  await page.waitForTimeout(300)
  await expect(checkStep(page)).toHaveCount(0)
  // The mail that went out counts all the same.
  await open.click()
  await submit(page)
  await expect(checkStep(page)).toBeVisible()
  expect(await outbox(page)).toHaveLength(1)
})

test('going back from the mail screen after signing in leads to signing in', async ({ page, request }) => {
  await request.post(`${api()}/auth`, { data: { action: 'signUp', email: EMAIL, password: PASSWORD } })
  await page.goto('/')
  await page.getByRole('button', { name: 'כבר יש לי משתמש' }).click()
  await enter(page, EMAIL)
  await expect(checkStep(page)).toBeFocused()
  const login = page.getByLabel('שם משתמש או אימייל')
  for (const back of [() => page.getByRole('button', { name: 'חזרה' }).click(), () => page.goBack()]) {
    await back()
    await expect(login).toHaveValue(EMAIL)
    await expect(login).toBeFocused()
    await page.getByRole('button', { name: 'כניסה', exact: true }).click()
    await expect(checkStep(page)).toBeVisible()
  }
  // From further back, forward again.
  for (const _ of [1, 2]) await page.goBack()
  await expect(page.getByRole('button', { name: 'יצירת משתמש חדש' })).toBeVisible()
  for (const _ of [1, 2]) await page.goForward()
  await expect(checkStep(page)).toBeVisible()
  await expect(page.getByText(EMAIL)).toBeVisible()
})

test('an address that is already registered says so', async ({ page, request }) => {
  await request.post(`${api()}/auth`, { data: { action: 'signUp', email: EMAIL, password: 'another-password' } })
  await clickTheLink(page)
  await upToCheck(page)
  await expect(page.getByLabel('אימייל')).toHaveAccessibleDescription(/כבר יש חשבון/)
  await expect(checkStep(page)).toHaveCount(0)
})

for (const [code, words] of [['over_email_send_rate_limit', /יותר מדי מיילים/], ['email_address_not_authorized', /Supabase/]] as const) {
  test(`${code} is explained`, async ({ page, request }) => {
    await request.post(`${api()}/test/confirmation`, { data: { mailError: code } })
    await upToCheck(page)
    await expect(page.getByText(words)).toBeVisible()
    await expect(checkStep(page)).toHaveCount(0)
  })
}

test('after the app was closed, signing in leads to opening the home', async ({ page: before, context }) => {
  await upToCheck(before)
  await expect(checkStep(before)).toBeVisible()
  await before.close()
  const page = await context.newPage()
  await page.goto('/')
  await page.getByRole('button', { name: 'כבר יש לי משתמש' }).click()
  await enter(page, EMAIL)
  await expect(checkStep(page)).toBeVisible()
  // No mail was just sent from here, so there is no wait.
  await expect(resend(page)).toBeEnabled()
  await expect(page.getByText('שלחנו קישור')).toHaveCount(0)
  await expect(page.getByText('עוד לא אושרה')).toBeVisible()
  await expect(page.getByRole('button', { name: 'לתקן את הכתובת' })).toHaveCount(0)
  await proceed(page).click()
  await expect(page.getByRole('alert')).toContainText(NOT_YET)

  await clickTheLink(page)
  await proceed(page).click()
  await expect(page.getByRole('heading', { name: 'פותחים בית חדש' })).toBeVisible()
  await expect(page.getByText(EMAIL)).toBeVisible()
  await page.getByLabel('שם הבית').fill('משפחת כהן')
  await page.getByLabel('השם שלך').fill('אמא')
  await page.getByLabel('שם משתמש').fill('mom')
  await page.getByLabel('קוד סודי להורים', { exact: true }).fill('1234')
  await page.getByLabel('שוב את הקוד הסודי').fill('1234')
  await submit(page)
  await expect(page.getByTestId('join-code')).toBeVisible()
})

const CONFIRMED = '/#access_token=aaa.bbb.ccc&expires_in=3600&refresh_token=ddd&token_type=bearer&type=signup'
const EXPIRED = '/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired'
const confirmed = (page: Page) => page.getByRole('heading', { name: 'האימייל אושר, אפשר לחזור לאפליקציה' })
const here = (page: Page) => page.getByRole('button', { name: 'להמשיך כאן' })

test('the emailed link opens a page that says so, with the tokens gone from the address', async ({ browser }, { project }) => {
  // A browser, not the installed app.
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(CONFIRMED)
  await expect(confirmed(page)).toBeVisible()
  await expect(page.getByText('הוספה למסך הבית', { exact: false })).toHaveCount(0)
  expect(new URL(page.url()).hash).toBe('')
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('aaa.bbb.ccc')
  if (project.name === 'iphone') await expect(here(page)).toHaveCount(0)
  else {
    await here(page).click()
    await expect(page.getByRole('heading', { name: 'כניסה', exact: true })).toBeVisible()
  }
  await context.close()
})

test('a link that expired or was used says so', async ({ page }) => {
  await page.goto(EXPIRED)
  await expect(page.getByRole('heading', { name: 'הקישור כבר לא בתוקף' })).toBeVisible()
  await expect(confirmed(page)).toHaveCount(0)
  expect(new URL(page.url()).hash).toBe('')
})
