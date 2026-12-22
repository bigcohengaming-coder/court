import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'

const OFFLINE = 'אין חיבור לאינטרנט. נסו שוב.'
const api = () => process.env.HC_API_URL!

test.beforeEach(async ({ request }) => { await request.post(`${api()}/test/reset`, { data: {} }) })

/** As opened from the home-screen icon, which is where an iPhone may join. */
const asInstalled = (context: BrowserContext) => context.addInitScript(() => {
  Object.defineProperty(navigator, 'standalone', { get: () => true })
})
test.beforeEach(async ({ context }) => { await asInstalled(context) })

async function newPhone(browser: Browser) {
  const context = await browser.newContext()
  await asInstalled(context)
  return context.newPage()
}

async function fillHome(page: Page, email = 'mom@example.com') {
  await page.getByLabel('שם הבית').fill('משפחת כהן')
  await page.getByLabel('השם שלך').fill('אמא')
  if (email) {
    await page.getByLabel('אימייל').fill(email)
    await page.getByLabel('סיסמה', { exact: true }).fill('password-123')
  }
  await page.getByLabel('קוד סודי להורים', { exact: true }).fill('1234')
  await page.getByLabel('שוב את הקוד הסודי').fill('1234')
}
const submitHome = (page: Page) => page.getByRole('button', { name: 'לפתוח את הבית' }).click()

async function openHome(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: 'פותחים בית חדש' }).click()
  await fillHome(page)
  await submitHome(page)
  const code = page.getByTestId('join-code')
  await expect(code).toHaveText(/^[A-Z2-9]{8}$/)
  return (await code.textContent())!
}

/** An RPC as the person signed in on that page. */
async function rpc(page: Page, name: string, args: Record<string, unknown> = {}) {
  const user = await page.evaluate(() => JSON.parse(localStorage.getItem('hc.devUser')!))
  const res = await page.request.post(`${api()}/rpc/${name}`, {
    data: args, headers: { 'x-dev-user': user.id, 'x-dev-anon': String(user.anon) }
  })
  expect(res.ok()).toBe(true)
  return res.json()
}

async function decide(owner: Page, name: string, approve: boolean) {
  await rpc(owner, 'parent_unlock', { p_pin: '1234' })
  const { members } = await rpc(owner, 'get_state')
  const member = members.find((m: { name: string }) => m.name === name)
  await rpc(owner, 'decide_member', { p_member_id: member.id, p_approve: approve, p_role: 'child', p_gender: 'female' })
}

async function askToJoin(page: Page, code: string, name = 'נועה') {
  await page.goto(`/?join=${code}`)
  await expect(page.getByLabel('קוד ההצטרפות')).toHaveValue(code)
  await page.getByLabel('השם שלך').fill(name)
  await page.getByRole('button', { name: 'לבקש להצטרף' }).click()
  await expect(page.getByRole('heading', { name: 'ממתין לאישור' })).toBeVisible()
}

const board = (page: Page) => page.getByRole('navigation', { name: 'ניווט ראשי' })

test('the first screen offers to join, to open a home, and two ways back in', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'אלופי הבית' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'מצטרפים לבית' })).toHaveClass(/button-go/)
  await expect(page.getByRole('button', { name: 'פותחים בית חדש' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'יש לי קוד כניסה לטלפון חדש' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'כניסה להורה שפתח את הבית' })).toBeVisible()
  // The phone's back button returns here from a form.
  await page.getByRole('button', { name: 'מצטרפים לבית' }).click()
  await expect(page.getByLabel('קוד ההצטרפות')).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('button', { name: 'פותחים בית חדש' })).toBeVisible()
  // Going back from a link's form keeps its code.
  await page.goto('/?join=ABCD2345')
  await page.getByRole('button', { name: 'חזרה' }).click()
  await page.getByRole('button', { name: 'מצטרפים לבית' }).click()
  await expect(page.getByLabel('קוד ההצטרפות')).toHaveValue('ABCD2345')
})

test('opening a home shows the join code, to share', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.share = async data => { (window as any).shared = data }
  })
  const code = await openHome(page)
  await page.getByRole('button', { name: 'לשתף את הקוד' }).click()
  const { text } = await page.evaluate(() => (window as any).shared)
  expect(text).toContain(`${new URL(page.url()).origin}/?join=${code}`)
  expect(text).toContain('אלופי הבית')

  // The code stays up over a reload, until the parent moves on.
  await page.reload()
  await expect(page.getByTestId('join-code')).toHaveText(code)
  await page.getByRole('button', { name: 'ממשיכים' }).click()
  await expect(board(page)).toBeVisible()
  await page.reload()
  await expect(board(page)).toBeVisible()
  await expect(page.getByTestId('join-code')).toHaveCount(0)
})

test('without a share sheet the message is copied', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.addInitScript(() => { Object.defineProperty(navigator, 'share', { value: undefined }) })
  const code = await openHome(page)
  await page.getByRole('button', { name: 'לשתף את הקוד' }).click()
  await expect(page.getByText('ההודעה הועתקה')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`/?join=${code}`)
})

test('form mistakes are shown on their fields', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'פותחים בית חדש' }).click()
  await fillHome(page)
  await page.getByLabel('סיסמה', { exact: true }).fill('short')
  await page.getByLabel('שוב את הקוד הסודי').fill('9999')
  await submitHome(page)
  const password = page.getByLabel('סיסמה', { exact: true })
  await expect(password).toHaveAttribute('aria-invalid', 'true')
  await expect(password).toHaveAccessibleDescription(/לפחות 8 תווים/)
  await expect(password).toBeFocused()
  await expect(page.getByLabel('שוב את הקוד הסודי')).toHaveAccessibleDescription(/לא זהים/)
  await expect(page.getByLabel('קוד סודי להורים', { exact: true })).toHaveAttribute('inputmode', 'numeric')
})

test('a retry after a failed creation does not sign up again', async ({ page }) => {
  let signUps = 0
  page.on('request', r => { if (r.url().endsWith('/auth')) signUps++ })
  await page.route('**/rpc/create_household', route => route.abort('internetdisconnected'), { times: 1 })
  await page.goto('/')
  await page.getByRole('button', { name: 'פותחים בית חדש' }).click()
  await fillHome(page)
  await submitHome(page)
  await expect(page.getByRole('alert')).toHaveText(OFFLINE)
  await expect(page.getByLabel('שם הבית')).toHaveValue('משפחת כהן')
  expect(await page.evaluate(() => localStorage.getItem('hc.showCode'))).toBeNull()
  await submitHome(page)
  await expect(page.getByTestId('join-code')).toBeVisible()
  expect(signUps).toBe(1)
})

test('an owner who never finished opening the home can, after signing in', async ({ page, request }) => {
  await request.post(`${api()}/auth`, { data: { action: 'signUp', email: 'mom@example.com', password: 'password-123' } })
  await page.goto('/')
  await page.getByRole('button', { name: 'כניסה להורה שפתח את הבית' }).click()
  await page.getByLabel('אימייל').fill('mom@example.com')
  await page.getByLabel('סיסמה').fill('wrong-password')
  await page.getByRole('button', { name: 'כניסה', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('האימייל או הסיסמה לא נכונים.')
  await page.getByLabel('סיסמה').fill('password-123')
  await page.getByRole('button', { name: 'כניסה', exact: true }).click()

  await expect(page.getByText('mom@example.com')).toBeVisible()
  await expect(page.getByLabel('אימייל')).toHaveCount(0)
  await fillHome(page, '')
  await submitHome(page)
  await expect(page.getByTestId('join-code')).toBeVisible()
})

test('an email that is already registered says so', async ({ page, request }) => {
  await request.post(`${api()}/auth`, { data: { action: 'signUp', email: 'mom@example.com', password: 'password-123' } })
  await page.goto('/')
  await page.getByRole('button', { name: 'פותחים בית חדש' }).click()
  await fillHome(page)
  await submitHome(page)
  await expect(page.getByLabel('אימייל')).toHaveAccessibleDescription(/כבר יש חשבון/)
})

test('joining waits for approval, then moves on by itself', async ({ page, browser }) => {
  const code = await openHome(page)
  const child = await newPhone(browser)
  await askToJoin(child, code)
  await expect(child.getByText('ההורה שפתח את הבית צריך לאשר')).toBeVisible()
  expect(new URL(child.url()).search).toBe('')
  await decide(page, 'נועה', true)
  await expect(board(child)).toBeVisible({ timeout: 15_000 })
})

test('a rejected request can be sent again', async ({ page, browser }) => {
  const code = await openHome(page)
  const child = await newPhone(browser)
  await askToJoin(child, code)
  await decide(page, 'נועה', false)
  await expect(child.getByRole('heading', { name: 'הבקשה לא אושרה' })).toBeVisible({ timeout: 15_000 })
  await expect(child.getByRole('button', { name: 'פותחים בית חדש' })).toBeVisible()
  await child.getByRole('button', { name: 'לבקש שוב' }).click()
  await child.getByLabel('קוד ההצטרפות').fill(code.toLowerCase())
  await child.getByLabel('השם שלך').fill('נועה')
  await child.getByRole('button', { name: 'לבקש להצטרף' }).click()
  await expect(child.getByRole('heading', { name: 'ממתין לאישור' })).toBeVisible()
})

test('a connection lost right after joining is said, and mends by itself', async ({ page, browser }) => {
  const code = await openHome(page)
  const child = await newPhone(browser)
  let joins = 0
  await child.route('**/rpc/join_household', async route => {
    joins++
    const response = await route.fetch()
    await child.route('**/rpc/get_state', r => r.abort('internetdisconnected'), { times: 1 })
    await route.fulfill({ response })
  })
  await child.goto(`/?join=${code}`)
  await child.getByLabel('השם שלך').fill('נועה')
  await child.getByRole('button', { name: 'לבקש להצטרף' }).click()
  await expect(child.getByRole('heading', { name: 'בעיית חיבור, מנסים שוב' })).toBeVisible()
  await expect(child.getByRole('button', { name: 'מצטרפים לבית' })).toHaveCount(0)
  await expect(child.getByRole('heading', { name: 'ממתין לאישור' })).toBeVisible({ timeout: 15_000 })
  expect(joins).toBe(1)
})

test('focus moves to the heading of each new view', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'מצטרפים לבית' }).click()
  await expect(page.getByRole('heading', { name: 'מצטרפים לבית' })).toBeFocused()
  await page.getByRole('button', { name: 'חזרה' }).click()
  await expect(page.getByRole('heading', { name: 'אלופי הבית' })).toBeFocused()
})

test('a wrong join code is marked on its field', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'מצטרפים לבית' }).click()
  await page.getByLabel('קוד ההצטרפות').fill('AAAAAAAA')
  await page.getByLabel('השם שלך').fill('נועה')
  await page.getByRole('button', { name: 'לבקש להצטרף' }).click()
  await expect(page.getByLabel('קוד ההצטרפות')).toHaveAccessibleDescription(/הקוד לא נכון/)
})

test('joining offline says so and keeps what was typed', async ({ page, context }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'מצטרפים לבית' }).click()
  await page.getByLabel('קוד ההצטרפות').fill('ABCD2345')
  await page.getByLabel('השם שלך').fill('נועה')
  await context.setOffline(true)
  await page.getByRole('button', { name: 'לבקש להצטרף' }).click()
  await expect(page.getByRole('alert')).toHaveText(OFFLINE)
  await expect(page.getByLabel('קוד ההצטרפות')).toHaveValue('ABCD2345')
  await expect(page.getByLabel('השם שלך')).toHaveValue('נועה')
  await expect(page.getByRole('button', { name: 'לבקש להצטרף' })).toBeEnabled()
  await expect(page.getByRole('heading', { name: 'ממתין לאישור' })).toHaveCount(0)
})

test('a login code moves to a new phone', async ({ page, browser }) => {
  const code = await openHome(page)
  const old = await newPhone(browser)
  await askToJoin(old, code)
  await decide(page, 'נועה', true)
  const { members } = await rpc(page, 'get_state')
  const id = members.find((m: { name: string }) => m.name === 'נועה').id
  const loginCode = await rpc(page, 'create_login_code', { p_member_id: id })

  const fresh = await newPhone(browser)
  await fresh.goto('/')
  await fresh.getByRole('button', { name: 'יש לי קוד כניסה לטלפון חדש' }).click()
  await fresh.getByLabel('קוד כניסה').fill(loginCode)
  await fresh.getByRole('button', { name: 'להיכנס' }).click()
  await expect(board(fresh)).toBeVisible()
  await expect(fresh.getByRole('heading', { name: 'משפחת כהן' })).toBeVisible()
  await old.reload()
  await expect(old.getByRole('button', { name: 'מצטרפים לבית' })).toBeVisible()
})

test('Android offers to install, without blocking', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'להתקין את האפליקציה' })).toHaveCount(0)
  await page.evaluate(() => {
    const e = new Event('beforeinstallprompt', { cancelable: true })
    Object.assign(e, { prompt: async () => { (window as any).prompted = true } })
    dispatchEvent(e)
  })
  await page.getByRole('button', { name: 'להתקין את האפליקציה' }).click()
  expect(await page.evaluate(() => (window as any).prompted)).toBe(true)
  await expect(page.getByRole('button', { name: 'מצטרפים לבית' })).toBeVisible()
})

async function expectInstallFirst(page: Page) {
  await expect(page.getByRole('heading', { name: 'קודם מוסיפים למסך הבית' })).toBeVisible()
  await expect(page.getByText('הוספה למסך הבית', { exact: false }).first()).toBeVisible()
  for (const name of ['מצטרפים לבית', 'פותחים בית חדש', 'יש לי קוד כניסה לטלפון חדש', 'כניסה להורה שפתח את הבית'])
    await expect(page.getByRole('button', { name })).toHaveCount(0)
  await expect(page.locator('form')).toHaveCount(0)
}

test('an iPhone browser is asked to install first', async ({ browser }, { project }) => {
  test.skip(project.name !== 'iphone')
  const context = await browser.newContext()
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const page = await context.newPage()
  await page.goto('/?join=abcd2345')
  await expectInstallFirst(page)
  await expect(page.getByTestId('join-code')).toHaveText('ABCD2345')
  await expect(page.getByText('אחרי שפותחים מהאייקון, מדביקים אותו שם.')).toBeVisible()
  await page.getByRole('button', { name: 'להעתיק את הקוד' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('ABCD2345')

  // Opened from the icon.
  await asInstalled(context)
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'מצטרפים לבית' })).toBeVisible()
  await context.close()
})

test('an iPad that calls itself a Mac is asked to install too', async ({ browser }) => {
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    hasTouch: true
  })
  await context.addInitScript(() => { Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 }) })
  const page = await context.newPage()
  await page.goto('/')
  await expectInstallFirst(page)
  await context.close()
})
