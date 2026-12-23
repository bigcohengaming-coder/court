import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { enter, newUser, PASSWORD } from './home.ts'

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

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })
const board = (page: Page) => page.getByRole('navigation', { name: 'ניווט ראשי' })
const username = (page: Page) => page.getByLabel('שם משתמש')
const code = (page: Page) => page.getByLabel('קוד ההצטרפות')
const ask = (page: Page) => button(page, 'לבקש להצטרף')
const pending = (page: Page) => heading(page, 'ממתין לאישור')

const account = async (request: APIRequestContext, data: object) =>
  (await request.post(`${api()}/functions/v1/account`, { data })).json()
const taken = (request: APIRequestContext, name: string) => account(request, { action: 'create', username: name, password: 'someone-else' })
const emailAccount = (request: APIRequestContext, email = 'mom@example.com', password = PASSWORD) =>
  request.post(`${api()}/auth`, { data: { action: 'signUp', email, password } })
const count = async (request: APIRequestContext, table: string) =>
  (await (await request.post(`${api()}/test/sql`, { data: { sql: `select 1 from ${table}` } })).json()).length

/** Counts the calls to the account function by what they ask for. */
function countCalls(page: Page) {
  const calls: Record<string, number> = {}
  page.on('request', r => {
    if (!r.url().endsWith('/functions/v1/account') || r.method() !== 'POST') return
    const { action } = r.postDataJSON()
    calls[action] = (calls[action] ?? 0) + 1
  })
  return calls
}

async function fillHome(page: Page, email = 'mom@example.com') {
  await page.getByLabel('שם הבית').fill('משפחת כהן')
  if (email) await page.getByLabel('אימייל').fill(email)
  await page.getByLabel('קוד סודי להורים', { exact: true }).fill('1234')
  await page.getByLabel('שוב את הקוד הסודי').fill('1234')
}
const submitHome = (page: Page) => button(page, 'לפתוח את הבית').click()

async function toOpen(page: Page) {
  await page.goto('/')
  await newUser(page, { name: 'אמא', username: 'mom' })
  await button(page, 'פותחים בית חדש').click()
}

async function openHome(page: Page) {
  await toOpen(page)
  await fillHome(page)
  await submitHome(page)
  const joinCode = page.getByTestId('join-code')
  await expect(joinCode).toHaveText(/^[A-Z2-9]{8}$/)
  return (await joinCode.textContent())!
}

/** An RPC as the person signed in on that page. */
async function rpc(page: Page, name: string, args: Record<string, unknown> = {}) {
  const user = await page.evaluate(() => JSON.parse(localStorage.getItem('hc.devUser')!))
  const res = await page.request.post(`${api()}/rpc/${name}`, {
    data: args, headers: { 'x-dev-user': user.id }
  })
  expect(res.ok()).toBe(true)
  return res.json()
}

const memberId = async (owner: Page, name: string) =>
  (await rpc(owner, 'get_state')).members.find((m: { name: string }) => m.name === name).id

async function decide(owner: Page, name: string, approve: boolean) {
  await rpc(owner, 'parent_unlock', { p_pin: '1234' })
  await rpc(owner, 'decide_member', { p_member_id: await memberId(owner, name), p_approve: approve, p_role: 'child', p_gender: 'female' })
}

async function toJoin(page: Page, joinCode = '', who?: Parameters<typeof newUser>[1]) {
  await page.goto(joinCode ? `/?join=${joinCode}` : '/')
  await newUser(page, who)
  await button(page, 'מצטרפים עם קוד').click()
  await expect(code(page)).toHaveValue(joinCode)
}

async function askToJoin(page: Page, joinCode: string, who?: Parameters<typeof newUser>[1]) {
  await toJoin(page, joinCode, who)
  await ask(page).click()
  await expect(pending(page)).toBeVisible()
}

// ------------------------------------------------------------------------- the first steps

test('the first screen offers a new user, or signing in', async ({ page }) => {
  await page.goto('/')
  await expect(heading(page, 'אלופי הבית')).toBeVisible()
  await expect(button(page, 'יצירת משתמש חדש')).toHaveClass(/button-go/)
  await expect(button(page, 'כבר יש לי משתמש')).toBeVisible()
  await expect(page.getByRole('button')).toHaveCount(2)
})

test('a new user, then the choice, and back again with everything kept', async ({ page }) => {
  await page.goto('/')
  await newUser(page, { username: ' Noa.K ' })
  await expect(button(page, 'מצטרפים עם קוד')).toBeVisible()
  await expect(button(page, 'פותחים בית חדש')).toBeVisible()
  await button(page, 'מצטרפים עם קוד').click()
  await expect(code(page)).toBeVisible()
  await expect(page.getByLabel('השם שלך')).toHaveCount(0)
  await expect(username(page)).toHaveCount(0)

  // The phone's back button goes one step back, and so does ours.
  await page.goBack()
  await expect(button(page, 'פותחים בית חדש')).toBeVisible()
  await button(page, 'חזרה').click()
  await expect(page.getByLabel('השם שלך')).toHaveValue('נועה')
  await expect(username(page)).toHaveValue('noa.k')
  await expect(page.getByLabel('סיסמה')).toHaveValue(PASSWORD)
  await button(page, 'חזרה').click()
  await expect(button(page, 'יצירת משתמש חדש')).toBeVisible()
})

test('the fields say to the phone what they are', async ({ page }) => {
  await page.goto('/')
  await button(page, 'יצירת משתמש חדש').click()
  await expect(username(page)).toHaveAttribute('autocomplete', 'username')
  await expect(username(page)).toHaveAttribute('autocapitalize', 'none')
  await expect(page.getByLabel('סיסמה')).toHaveAttribute('autocomplete', 'new-password')
  await button(page, 'חזרה').click()
  await button(page, 'כבר יש לי משתמש').click()
  await expect(page.getByLabel('שם משתמש או אימייל')).toHaveAttribute('autocomplete', 'username')
  await expect(page.getByLabel('סיסמה')).toHaveAttribute('autocomplete', 'current-password')
})

test('a taken username, and a bad one, are said at its field', async ({ page, request }) => {
  await taken(request, 'noa')
  const calls = countCalls(page)
  await page.goto('/')
  await newUser(page, { username: ' NOA ' })
  await expect(username(page)).toHaveAccessibleDescription(/כבר תפוס.*״כבר יש לי משתמש״/)
  await expect(username(page)).toBeFocused()
  await expect(page.getByLabel('השם שלך')).toHaveValue('נועה')
  for (const bad of ['נ', 'noa k', 'noa@home.co', 'a'.repeat(21)]) {
    await username(page).fill(bad)
    await button(page, 'להמשיך').click()
    await expect(username(page)).toHaveAccessibleDescription(/2 עד 20 תווים/)
  }
  // Asked when the form is sent, not at every key; and what cannot be is not asked.
  expect(calls).toEqual({ check: 1, sign_in: 1 })
  await username(page).fill('נועה')
  await button(page, 'להמשיך').click()
  await expect(button(page, 'מצטרפים עם קוד')).toBeVisible()
  expect(calls).toEqual({ check: 2, sign_in: 1 })
  expect(await count(request, 'public.accounts')).toBe(1)
})

test('mistakes are shown on their fields', async ({ page }) => {
  await page.goto('/')
  await newUser(page, { name: ' ', password: 'short' })
  await expect(page.getByLabel('השם שלך')).toBeFocused()
  await expect(page.getByLabel('השם שלך')).toHaveAccessibleDescription(/איך קוראים/)
  const password = page.getByLabel('סיסמה')
  await expect(password).toHaveAttribute('aria-invalid', 'true')
  await expect(password).toHaveAccessibleDescription(/לפחות 8 תווים/)
  await password.fill('א'.repeat(37))
  await page.getByLabel('השם שלך').fill('אמא')
  await button(page, 'להמשיך').click()
  await expect(password).toHaveAccessibleDescription(/ארוכה מדי/)
  await password.fill(PASSWORD)
  await button(page, 'להמשיך').click()

  await button(page, 'פותחים בית חדש').click()
  await fillHome(page, 'mom')
  await page.getByLabel('שוב את הקוד הסודי').fill('9999')
  await submitHome(page)
  await expect(page.getByLabel('אימייל')).toHaveAccessibleDescription(/כתובת אימייל/)
  await expect(page.getByLabel('שוב את הקוד הסודי')).toHaveAccessibleDescription(/לא זהים/)
  await expect(page.getByLabel('קוד סודי להורים', { exact: true })).toHaveAttribute('inputmode', 'numeric')
})

test('focus moves to the heading of each new view', async ({ page }) => {
  await page.goto('/')
  await button(page, 'יצירת משתמש חדש').click()
  await expect(heading(page, 'יצירת משתמש חדש')).toBeFocused()
  await button(page, 'חזרה').click()
  await expect(heading(page, 'אלופי הבית')).toBeFocused()
})

test('a reload in the middle starts again, and nothing was stored', async ({ page, request }) => {
  await toJoin(page)
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state]))
  expect(stored).not.toContain(PASSWORD)
  await page.reload()
  await expect(button(page, 'יצירת משתמש חדש')).toBeVisible()
  expect(await count(request, 'public.accounts')).toBe(0)
})

// ------------------------------------------------------------------------- opening a home

test('opening a home shows the join code, to share', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.share = async data => { (window as any).shared = data }
  })
  const joinCode = await openHome(page)
  await button(page, 'לשתף את הקוד').click()
  const { text } = await page.evaluate(() => (window as any).shared)
  expect(text).toContain(`${new URL(page.url()).origin}/?join=${joinCode}`)
  expect(text).toContain('אלופי הבית')
  expect((await rpc(page, 'get_state')).username).toBe('mom')

  // The code stays up over a reload, until the parent moves on.
  await page.reload()
  await expect(page.getByTestId('join-code')).toHaveText(joinCode)
  await button(page, 'ממשיכים').click()
  await expect(board(page)).toBeVisible()
  await page.reload()
  await expect(board(page)).toBeVisible()
  await expect(page.getByTestId('join-code')).toHaveCount(0)
})

test('without a share sheet the message is copied', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.addInitScript(() => { Object.defineProperty(navigator, 'share', { value: undefined }) })
  const joinCode = await openHome(page)
  await button(page, 'לשתף את הקוד').click()
  await expect(page.getByText('ההודעה הועתקה')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`/?join=${joinCode}`)
})

test('a retry after a failed creation does not sign up again', async ({ page }) => {
  let signUps = 0
  page.on('request', r => { if (r.url().endsWith('/auth')) signUps++ })
  await page.route('**/rpc/create_household', route => route.abort('internetdisconnected'), { times: 1 })
  await toOpen(page)
  await fillHome(page)
  await submitHome(page)
  await expect(page.getByRole('alert')).toHaveText(OFFLINE)
  await expect(page.getByLabel('שם הבית')).toHaveValue('משפחת כהן')
  expect(await page.evaluate(() => localStorage.getItem('hc.showCode'))).toBeNull()
  await submitHome(page)
  await expect(page.getByTestId('join-code')).toBeVisible()
  expect(signUps).toBe(1)
})

test('an email that is already registered says so, and where to go', async ({ page, request }) => {
  await emailAccount(request, 'mom@example.com', 'another-password')
  await toOpen(page)
  await fillHome(page)
  await submitHome(page)
  await expect(page.getByLabel('אימייל')).toHaveAccessibleDescription(/כבר יש חשבון.*״כבר יש לי משתמש״/)
  await expect(page.getByLabel('שם הבית')).toHaveValue('משפחת כהן')
})

test('a username that was taken meanwhile is chosen again where the home is opened', async ({ page, request }) => {
  await toOpen(page)
  await fillHome(page)
  await taken(request, 'mom')
  await submitHome(page)
  await expect(username(page)).toHaveAccessibleDescription(/כבר תפוס/)
  await expect(username(page)).toHaveValue('mom')
  await expect(page.getByLabel('שם הבית')).toHaveValue('משפחת כהן')
  await expect(page.getByLabel('קוד סודי להורים', { exact: true })).toHaveValue('1234')
  await username(page).fill('mom2')
  await submitHome(page)
  await expect(page.getByTestId('join-code')).toBeVisible()
  expect((await rpc(page, 'get_state')).username).toBe('mom2')
})

test('an email account with no home finishes opening it, after signing in', async ({ page, request }) => {
  await emailAccount(request)
  await page.goto('/')
  await button(page, 'כבר יש לי משתמש').click()
  // The username they chose is not theirs before there is a home.
  await expect(page.getByLabel('שם משתמש או אימייל')).toHaveAccessibleDescription(/עוד לא סיימתם לפתוח אותו.*עם האימייל/)
  await enter(page, 'mom@example.com', 'wrong-password')
  await expect(page.getByRole('alert')).toHaveText('שם המשתמש, האימייל או הסיסמה לא נכונים.')
  await enter(page, 'mom@example.com')

  await expect(heading(page, 'פותחים בית חדש')).toBeVisible()
  await expect(page.getByText('mom@example.com')).toBeVisible()
  await expect(page.getByLabel('אימייל')).toHaveCount(0)
  await expect(page.getByLabel('סיסמה')).toHaveCount(0)
  // The same after a reload.
  await page.reload()
  await expect(heading(page, 'פותחים בית חדש')).toBeVisible()
  await fillHome(page, '')
  await page.getByLabel('השם שלך').fill('אמא')
  await username(page).fill('Mom')
  await submitHome(page)
  await expect(page.getByTestId('join-code')).toBeVisible()
  expect((await rpc(page, 'get_state')).username).toBe('mom')
})

test('an email account with no home can sign out', async ({ page, request }) => {
  await emailAccount(request)
  await page.goto('/')
  await button(page, 'כבר יש לי משתמש').click()
  await enter(page, 'mom@example.com')
  await button(page, 'התנתקות').click()
  await expect(button(page, 'יצירת משתמש חדש')).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('hc.devUser'))).toBeNull()
})

// ------------------------------------------------------------------------- joining

test('joining by a link waits for approval, then moves on by itself', async ({ page, browser }) => {
  const joinCode = await openHome(page)
  const child = await newPhone(browser)
  await askToJoin(child, joinCode)
  await expect(child.getByText('ההורה שפתח את הבית צריך לאשר')).toBeVisible()
  expect(new URL(child.url()).search).toBe('')
  await decide(page, 'נועה', true)
  await expect(board(child)).toBeVisible({ timeout: 15_000 })
})

test('a rejected request can be sent again', async ({ page, browser }) => {
  const joinCode = await openHome(page)
  const child = await newPhone(browser)
  await askToJoin(child, joinCode)
  await decide(page, 'נועה', false)
  await expect(heading(child, 'הבקשה לא אושרה')).toBeVisible({ timeout: 15_000 })
  // A home can only be opened by a user with an email.
  await expect(button(child, 'פותחים בית חדש')).toHaveCount(0)
  await expect(button(child, 'התנתקות')).toBeVisible()
  await button(child, 'לבקש שוב').click()
  await code(child).fill(joinCode.toLowerCase())
  await child.getByLabel('השם שלך').fill('נועה')
  await ask(child).click()
  await expect(pending(child)).toBeVisible()
})

test('a connection lost right after joining is said, and mends by itself', async ({ page, browser }) => {
  const joinCode = await openHome(page)
  const child = await newPhone(browser)
  let joins = 0
  await toJoin(child, joinCode)
  await child.route('**/rpc/join_household', async route => {
    joins++
    const response = await route.fetch()
    await child.route('**/rpc/get_state', r => r.abort('internetdisconnected'), { times: 1 })
    await route.fulfill({ response })
  })
  await ask(child).click()
  await expect(heading(child, 'בעיית חיבור, מנסים שוב')).toBeVisible()
  await expect(ask(child)).toHaveCount(0)
  await expect(pending(child)).toBeVisible({ timeout: 15_000 })
  expect(joins).toBe(1)
})

test('a wrong join code is marked on its field, and corrected without making the user again', async ({ page, browser }) => {
  const joinCode = await openHome(page)
  const child = await newPhone(browser)
  const calls = countCalls(child)
  await toJoin(child)
  await code(child).fill('AAAAAAAA')
  await ask(child).click()
  await expect(code(child)).toHaveAccessibleDescription(/הקוד לא נכון/)
  await expect(code(child)).toHaveValue('AAAAAAAA')
  // The user was made, and is signed in: nothing to go back to and make again.
  await expect(button(child, 'חזרה')).toHaveCount(0)
  await expect(child.getByText('מחוברים בתור')).toContainText('noa')
  await code(child).fill(joinCode)
  await ask(child).click()
  await expect(pending(child)).toBeVisible()
  expect(calls).toEqual({ check: 1, create: 1, sign_in: 1 })
})

test('a username that was taken meanwhile is chosen again where the code is', async ({ page, browser, request }) => {
  const joinCode = await openHome(page)
  const child = await newPhone(browser)
  await toJoin(child, joinCode)
  await taken(request, 'noa')
  await ask(child).click()
  await expect(username(child)).toHaveAccessibleDescription(/כבר תפוס/)
  await expect(username(child)).toBeFocused()
  await username(child).fill('noa2')
  await ask(child).click()
  await expect(pending(child)).toBeVisible()
  expect((await rpc(child, 'get_state')).username).toBe('noa2')
})

test('joining offline says so and keeps what was typed', async ({ page, context }) => {
  await toJoin(page)
  await code(page).fill('ABCD2345')
  await context.setOffline(true)
  await ask(page).click()
  await expect(page.getByRole('alert')).toHaveText(OFFLINE)
  await expect(code(page)).toHaveValue('ABCD2345')
  await expect(ask(page)).toBeEnabled()
  await expect(pending(page)).toHaveCount(0)
})

test('a user with no home gets the join form, or signs out', async ({ page, request }) => {
  await taken(request, 'noa')
  await page.goto('/?join=ABCD2345')
  await button(page, 'כבר יש לי משתמש').click()
  await enter(page, 'noa', 'someone-else')
  await expect(heading(page, 'מצטרפים לבית')).toBeVisible()
  // The link's code is not lost on the way.
  await expect(code(page)).toHaveValue('ABCD2345')
  await expect(page.getByLabel('השם שלך')).toBeVisible()
  await expect(button(page, 'פותחים בית חדש')).toHaveCount(0)
  await page.reload()
  await expect(heading(page, 'מצטרפים לבית')).toBeVisible()
  await button(page, 'התנתקות').click()
  await expect(button(page, 'יצירת משתמש חדש')).toBeVisible()
  // Whoever comes next starts with an empty form.
  await button(page, 'יצירת משתמש חדש').click()
  await expect(username(page)).toHaveValue('')
})

// ------------------------------------------------------------------------- signing in

test('one user on two phones: by username in Hebrew and in capitals, and by email', async ({ page, browser }) => {
  const joinCode = await openHome(page)
  const first = await newPhone(browser)
  await askToJoin(first, joinCode, { username: 'נועה.K' })
  await decide(page, 'נועה', true)
  await expect(board(first)).toBeVisible({ timeout: 15_000 })
  const id = await memberId(page, 'נועה')
  await page.request.post(`${api()}/test/sql`, { data: { sql: `insert into public.ledger
    (household_id, wallet, member_id, amount, kind, week_start)
    select household_id, 'personal', id, 45, 'earn', app.week_of(now()) from public.members where id = $1`, params: [id] } })

  const second = await newPhone(browser)
  await second.goto('/')
  await button(second, 'כבר יש לי משתמש').click()
  await enter(second, ' נועה.k ')
  await expect(second.getByText('45 🪙').first()).toBeVisible()
  await first.reload()
  await expect(first.getByText('45 🪙').first()).toBeVisible()

  for (const login of ['MOM', 'mom@example.com']) {
    const phone = await newPhone(browser)
    await phone.goto('/')
    await button(phone, 'כבר יש לי משתמש').click()
    await enter(phone, login)
    await expect(board(phone)).toBeVisible()
    await expect(heading(phone, 'משפחת כהן')).toBeVisible()
    await phone.context().close()
  }
})

test('a sign-in shows that it is under way, and a failed one says the same whoever it was', async ({ page, request }) => {
  await taken(request, 'noa')
  await page.route('**/functions/v1/account', async route => {
    await new Promise(resolve => setTimeout(resolve, 500))
    await route.continue()
  })
  await page.goto('/')
  await button(page, 'כבר יש לי משתמש').click()
  await button(page, 'כניסה').click()
  await expect(page.getByLabel('שם משתמש או אימייל')).toHaveAccessibleDescription(/שם משתמש/)
  await expect(page.getByLabel('סיסמה')).toHaveAttribute('aria-invalid', 'true')
  for (const login of ['noa', 'nobody', 'no body']) {
    await enter(page, login)
    await expect(button(page, 'רק רגע...')).toBeDisabled()
    await expect(page.getByRole('alert')).toHaveText('שם המשתמש, האימייל או הסיסמה לא נכונים.')
    await expect(page.getByLabel('שם משתמש או אימייל')).toHaveValue(login)
  }
})

test('signing in by email goes straight to the home, however slow the answer', async ({ page, browser }) => {
  await openHome(page)
  const phone = await newPhone(browser)
  await phone.goto('/')
  await button(phone, 'כבר יש לי משתמש').click()
  await phone.route('**/rpc/get_state', async route => {
    await new Promise(resolve => setTimeout(resolve, 1500))
    await route.continue()
  })
  for (const login of ['mom@example.com', 'mom']) {
    await phone.evaluate(() => {
      const w = window as any
      w.seen = []
      new MutationObserver(() => { w.seen.push(document.querySelector('main h2')?.textContent) })
        .observe(document.body, { childList: true, subtree: true })
    })
    await enter(phone, login)
    await expect(button(phone, 'רק רגע...')).toBeVisible()
    await expect(board(phone)).toBeVisible()
    expect(await phone.evaluate(() => (window as any).seen)).not.toContain('פותחים בית חדש')
    await phone.evaluate(() => { localStorage.clear(); history.replaceState(null, '', '/') })
    await phone.reload()
    await button(phone, 'כבר יש לי משתמש').click()
  }
})

test('an answer about a username that comes after going back changes nothing', async ({ page }) => {
  let answer!: () => void
  const held = new Promise<void>(resolve => { answer = resolve })
  await page.route('**/functions/v1/account', async route => {
    await held
    await route.continue()
  })
  await page.goto('/')
  await newUser(page)
  await expect(button(page, 'רק רגע...')).toBeVisible()
  await button(page, 'חזרה').click()
  await expect(button(page, 'יצירת משתמש חדש')).toBeVisible()
  const answered = page.waitForResponse('**/functions/v1/account')
  answer()
  await answered
  await page.waitForTimeout(300)
  await expect(button(page, 'יצירת משתמש חדש')).toBeVisible()
})

test('a password can be shown, and hidden again', async ({ page }) => {
  await page.goto('/')
  const check = async () => {
    const password = page.getByLabel('סיסמה')
    await expect(password).toHaveAttribute('type', 'password')
    await password.fill('password-12')
    await button(page, 'להציג את הסיסמה').click()
    await expect(password).toHaveAttribute('type', 'text')
    await expect(password).toBeFocused()
    await page.keyboard.type('3')
    await expect(password).toHaveValue('password-123')
    await button(page, 'להסתיר את הסיסמה').click()
    await expect(password).toHaveAttribute('type', 'password')
    await expect(password).toHaveValue('password-123')
    await expect(password).toBeFocused()
    // It did not send the form.
    await expect(page.locator('[aria-invalid]')).toHaveCount(0)
  }
  await button(page, 'יצירת משתמש חדש').click()
  await check()
  await button(page, 'חזרה').click()
  await button(page, 'כבר יש לי משתמש').click()
  await check()
  await button(page, 'חזרה').click()
  await newUser(page)
  await button(page, 'פותחים בית חדש').click()
  await expect(button(page, 'להציג את הסיסמה')).toHaveCount(0)
})

test('sending the form hides a password that was shown', async ({ page }) => {
  await page.goto('/')
  await button(page, 'כבר יש לי משתמש').click()
  await page.getByLabel('שם משתמש או אימייל').fill('noa')
  const password = page.getByLabel('סיסמה')
  await password.fill('password-123')
  await button(page, 'להציג את הסיסמה').click()
  await expect(password).toHaveAttribute('type', 'text')
  await button(page, 'כניסה').click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(password).toHaveAttribute('type', 'password')
  await expect(password).toHaveValue('password-123')
})

test('nobody is sent to a login code, or to the old way in for the owner', async ({ page, browser }) => {
  const joinCode = await openHome(page)
  const child = await newPhone(browser)
  await askToJoin(child, joinCode)
  await expect(child.getByText('קוד כניסה')).toHaveCount(0)
  await expect(button(child, 'התנתקות')).toBeVisible()
  await decide(page, 'נועה', true)
  await expect(board(child)).toBeVisible({ timeout: 15_000 })
  await rpc(page, 'remove_member', { p_member_id: await memberId(page, 'נועה') })
  await child.evaluate(() => dispatchEvent(new Event('focus')))
  await expect(heading(child, 'כבר לא מחוברים לבית')).toBeVisible()
  await expect(child.getByText('המטבעות וההיסטוריה שמורים')).toContainText('קוד ההצטרפות')
  await expect(child.getByText('קוד כניסה')).toHaveCount(0)
  await expect(button(child, 'פותחים בית חדש')).toHaveCount(0)
  await button(child, 'להצטרף שוב').click()
  await code(child).fill(joinCode)
  await child.getByLabel('השם שלך').fill('נועה')
  await ask(child).click()
  await expect(pending(child)).toBeVisible()
})

// ------------------------------------------------------------------------- installing

test('Android offers to install, without blocking', async ({ page }) => {
  await page.goto('/')
  await expect(button(page, 'להתקין את האפליקציה')).toHaveCount(0)
  await page.evaluate(() => {
    const e = new Event('beforeinstallprompt', { cancelable: true })
    Object.assign(e, { prompt: async () => { (window as any).prompted = true } })
    dispatchEvent(e)
  })
  await button(page, 'להתקין את האפליקציה').click()
  expect(await page.evaluate(() => (window as any).prompted)).toBe(true)
  await expect(button(page, 'יצירת משתמש חדש')).toBeVisible()
})

async function expectInstallFirst(page: Page) {
  await expect(heading(page, 'קודם מוסיפים למסך הבית')).toBeVisible()
  await expect(page.getByText('הוספה למסך הבית', { exact: false }).first()).toBeVisible()
  for (const name of ['יצירת משתמש חדש', 'כבר יש לי משתמש']) await expect(button(page, name)).toHaveCount(0)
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
  await expect(page.getByText('אחרי שפותחים מהאייקון ויוצרים משתמש, מדביקים אותו שם.')).toBeVisible()
  await button(page, 'להעתיק את הקוד').click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('ABCD2345')

  // Opened from the icon.
  await asInstalled(context)
  await page.goto('/')
  await expect(button(page, 'יצירת משתמש חדש')).toBeVisible()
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

test('the opening screens fit a narrow phone', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  const fits = async () => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    const small = await page.evaluate(() => [...document.querySelectorAll('main button, main input')]
      .filter(e => e.getClientRects().length && e.getBoundingClientRect().height < 44).map(e => e.outerHTML))
    expect(small).toEqual([])
  }
  await page.goto('/?join=ABCD2345')
  await fits()
  await button(page, 'כבר יש לי משתמש').click()
  await fits()
  await button(page, 'חזרה').click()
  await newUser(page, { name: 'א'.repeat(30), username: 'w'.repeat(20) })
  await expect(button(page, 'מצטרפים עם קוד')).toBeVisible()
  await fits()
  await button(page, 'פותחים בית חדש').click()
  await submitHome(page)
  await fits()
  await button(page, 'חזרה').click()
  await button(page, 'מצטרפים עם קוד').click()
  await ask(page).click()
  await expect(page.getByText('מחוברים בתור')).toBeVisible()
  await fits()
  await button(page, 'התנתקות').click()
  const long = `${'long-address-'.repeat(4)}@example.com`
  await emailAccount(request, long)
  await button(page, 'כבר יש לי משתמש').click()
  await enter(page, long)
  await expect(page.getByText(long)).toBeVisible()
  await fits()
})

// ------------------------------------------------------------------------- phones from before

test('a phone still signed in by email, whose home was deleted, opens another with no new mail', async ({ page, request }) => {
  const post = async (path: string, data: object, headers = {}) => (await request.post(api() + path, { data, headers })).json()
  const { userId } = await (await emailAccount(request)).json()
  await post('/rpc/create_household', { p_name: 'הבית הישן', p_owner_name: 'אמא', p_pin: '1234', p_username: 'old' }, { 'x-dev-user': userId })
  // From here on an address has to be confirmed, as on the live site.
  await post('/test/confirmation', {})
  await page.goto('/')
  await page.evaluate(user => localStorage.setItem('hc.devUser', user), JSON.stringify({ id: userId, email: 'mom@example.com' }))
  await page.reload()
  await expect(board(page)).toBeVisible()
  await post('/test/sql', { sql: 'delete from public.accounts' })
  await post('/test/sql', { sql: 'truncate public.households cascade' })
  await page.reload()

  await expect(heading(page, 'פותחים בית חדש')).toBeVisible()
  await expect(page.getByText('mom@example.com')).toBeVisible()
  await expect(page.locator('body')).not.toContainText('הבית הישן')
  await fillHome(page, '')
  await page.getByLabel('השם שלך').fill('אמא')
  await username(page).fill('mom')
  await submitHome(page)
  await expect(page.getByTestId('join-code')).toBeVisible()
  expect((await rpc(page, 'get_state')).username).toBe('mom')
  expect(await post('/test/outbox', {})).toEqual([])
})

test('a phone that still has an anonymous user, with no home, makes a user and joins', async ({ page, browser, request }) => {
  const mom = await newPhone(browser)
  const joinCode = await openHome(mom)
  await page.goto('/')
  await page.evaluate(() => localStorage.setItem('hc.devUser', JSON.stringify({ id: crypto.randomUUID() })))
  await page.reload()
  await expect(button(page, 'כבר יש לי משתמש')).toBeVisible()
  await expect(page.getByText('מחוברים בתור')).toHaveCount(0)
  await newUser(page)
  await button(page, 'מצטרפים עם קוד').click()
  await code(page).fill(joinCode)
  await ask(page).click()
  await expect(pending(page)).toBeVisible()
  await expect(page.getByText('noa')).toBeVisible()
  expect(await count(request, "public.members where status = 'pending'")).toBe(1)
  await mom.context().close()
})
