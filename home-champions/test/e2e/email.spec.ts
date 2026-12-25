// The code by email: asking for it, typing it, and everything on the way to the mail and back.
import { expect, test, type Page } from '@playwright/test'
import { askCode, enter, fillUser, later, mailed, makeHome, newUser, typeCode, withCode } from './home.ts'

const api = () => process.env.HC_API_URL!
const NOA = 'noa@example.com'
test.beforeEach(async ({ request, context }) => {
  await request.post(`${api()}/test/reset`, { data: {} })
  await context.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { get: () => true }) })
})

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })
const address = (page: Page) => page.getByLabel('כתובת מייל')
const send = (page: Page) => button(page, 'לשלוח לי קוד')
const code = (page: Page) => page.getByLabel('הקוד מהמייל')
const go = (page: Page) => button(page, 'להמשיך')
const again = (page: Page) => button(page, 'לשלוח קוד חדש')
const form = (page: Page) => button(page, 'ליצור משתמש')
const search = (page: Page) => new URL(page.url()).search
const other = (digits: string) => digits.replace(/\d$/, d => String((Number(d) + 1) % 10))

async function toNew(page: Page, at = '/') {
  await page.goto(at)
  await button(page, 'יצירת משתמש חדש').click()
}
async function toMail(page: Page, at = '/') {
  await page.goto(at)
  await button(page, 'כבר יש לי משתמש').click()
  await button(page, 'קוד למייל').click()
}
/** Counts the calls to one of the two routes. */
async function calls(page: Page, route: 'otp' | 'verify') {
  const seen: { email: string }[] = []
  await page.route(`**/auth/v1/${route}`, r => { seen.push(r.request().postDataJSON()); return r.fallback() })
  return seen
}
const refuse = (page: Page, route: string, status: number, code: string, times = 1) =>
  page.route(`**/auth/v1/${route}`, r => r.fulfill({ status, json: { code, message: 'x' } }), { times })

// ------------------------------------------------------------------------- the way through

test('from an address to a home', async ({ page }) => {
  await toNew(page)
  await expect(heading(page, 'יצירת משתמש חדש')).toBeFocused()
  await askCode(page, ' Noa@Example.com ')
  await expect(page.locator('main h2')).toBeFocused()
  await expect(page.locator('main')).toContainText(NOA)
  await expect(page.getByText('בספאם')).toBeVisible()
  await typeCode(page, await mailed(page))
  await expect(page.locator('main h2')).toBeFocused()
  await expect(page.getByText('לכתובת הזאת עוד אין משתמש')).toBeVisible()
  await fillUser(page)
  await expect(heading(page, 'שלום נועה!')).toBeVisible()
  await button(page, 'פותחים בית חדש').click()
  await page.getByLabel('שם הבית').fill('משפחת כהן')
  await page.getByLabel('קוד סודי להורים', { exact: true }).fill('1234')
  await page.getByLabel('שוב את הקוד הסודי').fill('1234')
  await button(page, 'לפתוח את הבית').click()
  await expect(page.getByTestId('join-code')).toBeVisible()
})

test('a user from the days of Google signs in with a code, to the same home and coins', async ({ page, request }) => {
  const home = await makeHome(request, [])
  const { userId } = await (await request.post(`${api()}/test/user`,
    { data: { username: 'dan', name: 'דן', email: 'dan@example.com', provider: 'google' } })).json()
  const dan = await home.admit({ userId, memberId: '', rpc: async (name, args = {}) =>
    (await request.post(`${api()}/rpc/${name}`, { data: args, headers: { 'x-dev-user': userId } })).json() }, 'דן')
  await home.give(45, dan)
  await toMail(page)
  await expect(page.locator('main h2')).toBeFocused()
  await withCode(page, 'dan@example.com')
  await expect(page.getByRole('navigation', { name: 'ניווט ראשי' })).toBeVisible()
  await expect(page.getByText('45 🪙').first()).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('hc.devUser')!).id)).toBe(userId)
})

test('signing in with an address that has no user goes on to make one, and says so only then', async ({ page }) => {
  await toMail(page)
  await askCode(page, 'new@example.com')
  await expect(page.getByText('אין משתמש')).toHaveCount(0)
  await typeCode(page, await mailed(page, 'new@example.com'))
  await expect(page.getByText('לכתובת הזאת עוד אין משתמש')).toBeVisible()
  await expect(form(page)).toBeVisible()
  await expect(page.getByText('new@example.com')).toBeVisible()
})

test('until the code is typed, an address with a user looks like any other', async ({ page, request }) => {
  await request.post(`${api()}/test/user`, { data: { username: 'dan', email: 'dan@example.com' } })
  const seen: string[] = []
  await toMail(page)
  for (const email of ['dan@example.com', 'new@example.com']) {
    await askCode(page, email)
    await typeCode(page, other(await mailed(page, email)))
    await expect(code(page)).toHaveAttribute('aria-invalid', 'true')
    seen.push((await page.locator('main').innerText()).replace(email, '').replace(/\d+/g, ''))
    await button(page, 'כתובת אחרת').click()
    await expect(address(page)).toBeVisible()
  }
  expect(seen[0]).toBe(seen[1])
})

test('whoever took the address before its owner is left with a password that does not work', async ({ page, request }) => {
  await request.post(`${api()}/test/user`, { data: { email: NOA, password: 'of-a-stranger', confirmed: false } })
  await toNew(page)
  await withCode(page)
  await fillUser(page)
  await expect(heading(page, 'שלום נועה!')).toBeVisible()
  await button(page, 'התנתקות').click()
  await button(page, 'כבר יש לי משתמש').click()
  await enter(page, 'noa', 'of-a-stranger')
  await expect(page.getByRole('alert')).toHaveText('שם המשתמש או הסיסמה לא נכונים.')
  await enter(page, 'noa')
  await expect(heading(page, 'שלום נועה!')).toBeVisible()
})

// ------------------------------------------------------------------------- the address

test('the fields say to the phone what they are', async ({ page }) => {
  await toNew(page)
  for (const [name, value] of [['type', 'email'], ['autocomplete', 'email'], ['autocapitalize', 'none'], ['dir', 'ltr']])
    await expect(address(page)).toHaveAttribute(name, value)
  await askCode(page)
  for (const [name, value] of [['inputmode', 'numeric'], ['autocomplete', 'one-time-code'], ['dir', 'ltr']])
    await expect(code(page)).toHaveAttribute(name, value)
  // It would cut a code that is pasted with spaces.
  await expect(code(page)).not.toHaveAttribute('maxlength')
})

test('what is not an address is said at its field, by the phone or by the server', async ({ page }) => {
  const sent = await calls(page, 'otp')
  await toNew(page)
  for (const bad of ['', 'noa', 'noa@example']) {
    await address(page).fill(bad)
    await send(page).click()
    await expect(address(page)).toBeFocused()
    await expect(address(page)).toHaveAccessibleDescription(/כתובת המייל לא תקינה/)
  }
  expect(sent).toHaveLength(0)
  await refuse(page, 'otp', 400, 'email_address_invalid')
  await address(page).fill(NOA)
  await send(page).click()
  await expect(address(page)).toHaveAccessibleDescription(/כתובת המייל לא תקינה/)
  await expect(address(page)).toHaveValue(NOA)
})

test('what went wrong with sending is said, and the next try works', async ({ page, context }) => {
  await toNew(page)
  await address(page).fill(NOA)
  for (const [status, name, said] of [
    [500, 'unexpected_failure', 'השרת לא הצליח לשלוח את המייל'], [429, 'over_email_send_rate_limit', 'נסו שוב בעוד כמה דקות'],
    [540, '', 'השרת מושהה']
  ] as const) {
    await refuse(page, 'otp', status, name)
    await send(page).click()
    await expect(page.getByRole('alert')).toContainText(said)
  }
  await context.setOffline(true)
  await send(page).click()
  await expect(page.getByRole('alert')).toHaveText('אין חיבור לאינטרנט. נסו שוב.')
  await context.setOffline(false)
  await send(page).click()
  await expect(code(page)).toBeVisible()
})

test('a code that was sent though its answer was lost can be typed', async ({ page }) => {
  await toNew(page)
  await expect(button(page, 'כבר הגיע אליי קוד')).toHaveCount(0)
  await page.route('**/auth/v1/otp', async route => {
    await route.fetch()
    await route.abort('internetdisconnected')
  }, { times: 1 })
  await address(page).fill(NOA)
  await send(page).click()
  await expect(page.getByRole('alert')).toBeVisible()
  // Too soon for another.
  await send(page).click()
  await expect(page.getByRole('alert')).toContainText('יותר מדי ניסיונות')
  await button(page, 'כבר הגיע אליי קוד').click()
  await expect(page.locator('main')).toContainText(NOA)
  await typeCode(page, await mailed(page))
  await expect(form(page)).toBeVisible()
})

// ------------------------------------------------------------------------- the code

test('a wrong code is said at its field, and then the right one works, with spaces too', async ({ page }) => {
  const tried = await calls(page, 'verify')
  await toNew(page)
  await askCode(page)
  const right = await mailed(page)
  for (const bad of ['', '12345', 'ABCDEF']) {
    await typeCode(page, bad)
    await expect(code(page)).toHaveAccessibleDescription(/ספרות/)
  }
  expect(tried).toHaveLength(0)
  await typeCode(page, other(right))
  await expect(code(page)).toBeFocused()
  await expect(code(page)).toHaveAccessibleDescription(/לא נכון.*פג תוקפו.*השתמשו/)
  await typeCode(page, ` ${right.slice(0, 3)} ${right.slice(3)} `)
  await expect(form(page)).toBeVisible()
})

test('a double tap sends each thing once', async ({ page }) => {
  const [sent, tried] = [await calls(page, 'otp'), await calls(page, 'verify')]
  await toNew(page)
  await address(page).fill(NOA)
  await send(page).dblclick()
  await expect(code(page)).toBeVisible()
  await code(page).fill(await mailed(page))
  await go(page).dblclick()
  await expect(form(page)).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect([sent.length, tried.length]).toEqual([1, 1])
})

test('nothing pressed while the code is on its way gets in between', async ({ page }) => {
  const sent = await calls(page, 'otp')
  await toNew(page)
  await askCode(page)
  await page.route('**/auth/v1/verify', async route => {
    await new Promise(resolve => setTimeout(resolve, 1000))
    await route.continue()
  })
  await typeCode(page, await mailed(page))
  await button(page, 'כתובת אחרת').click({ force: true })
  await again(page).click({ force: true })
  await expect(button(page, 'רק רגע...')).toBeVisible()
  await expect(form(page)).toBeVisible()
  expect(sent).toHaveLength(1)
})

test('a new code comes after a minute, and only it works', async ({ page }) => {
  const sent = await calls(page, 'otp')
  await page.clock.install()
  await toNew(page)
  await askCode(page)
  const first = await mailed(page)
  await expect(again(page)).toHaveAttribute('aria-disabled', 'true')
  await expect(again(page)).toHaveAccessibleDescription(/בעוד \d+ שניות/)
  await again(page).click({ force: true })
  await page.clock.runFor(30_000)
  await expect(again(page)).toHaveAccessibleDescription(/בעוד (30|29|28|27) שניות/)
  await page.clock.runFor(31_000)
  await expect(again(page)).toHaveAttribute('aria-disabled', 'false')
  expect(sent).toHaveLength(1)

  await later(page, 60)
  await code(page).fill('111')
  await again(page).dblclick()
  await expect(page.getByRole('status').filter({ hasText: 'נשלח קוד חדש' })).toContainText('רק הקוד האחרון עובד')
  await expect(again(page)).toBeFocused()
  await expect(again(page)).toHaveAttribute('aria-disabled', 'true')
  await expect(code(page)).toHaveValue('')
  expect(sent).toHaveLength(2)
  await typeCode(page, first)
  await expect(code(page)).toHaveAccessibleDescription(/הודעה האחרונה/)
  await typeCode(page, await mailed(page))
  await expect(form(page)).toBeVisible()
})

for (const next of ['the old code', 'a password'] as const) {
  test(`a new code whose answer comes after signing in with ${next} leaves no address on the phone`, async ({ page, request }) => {
    const home = await makeHome(request, [])
    const { userId } = await (await request.post(`${api()}/test/user`,
      { data: { username: 'dan', name: 'דן', email: 'dan@example.com', password: 'password-123' } })).json()
    await home.admit({ userId, memberId: '', rpc: async (name, args = {}) =>
      (await request.post(`${api()}/rpc/${name}`, { data: args, headers: { 'x-dev-user': userId } })).json() }, 'דן')
    await page.clock.install()
    await toMail(page)
    await askCode(page, 'dan@example.com')
    await page.clock.runFor(61_000)
    let answer = () => {}, open = () => {}
    const held = new Promise<void>(resolve => { answer = resolve }), closed = new Promise<void>(resolve => { open = resolve })
    await page.route('**/auth/v1/otp', async route => {
      await held
      await route.fulfill({ json: {} })
    }, { times: 1 })
    await page.route('**/rpc/get_state', async route => {
      await closed
      await route.continue()
    })
    // Signed in, with the home still on its way: the screen is there to hear the late answer.
    const asksForHome = page.waitForRequest('**/rpc/get_state')
    await again(page).click()
    if (next === 'the old code') await typeCode(page, await mailed(page, 'dan@example.com'))
    else {
      await button(page, 'חזרה').click()
      await button(page, 'חזרה').click()
      await enter(page, 'dan')
    }
    await asksForHome
    const answered = page.waitForResponse('**/auth/v1/otp')
    answer()
    await (await answered).finished()
    await page.clock.runFor(1000)
    open()
    await expect(page.getByRole('navigation', { name: 'ניווט ראשי' })).toBeVisible()
    expect(await page.evaluate(() => localStorage.getItem('hc.code'))).toBeNull()
  })
}

test('a resend that never answers keeps nobody from the code they have, nor sends twice', async ({ page }) => {
  await page.clock.install()
  await toNew(page)
  await askCode(page)
  const right = await mailed(page)
  await page.clock.runFor(61_000)
  let resends = 0
  await page.route('**/auth/v1/otp', () => { resends++ })
  await again(page).click()
  await typeCode(page, other(right))
  await expect(code(page)).toHaveAttribute('aria-invalid', 'true')
  await again(page).click({ force: true })
  expect(resends).toBe(1)
  await typeCode(page, right)
  await expect(form(page)).toBeVisible()
})

test('a new code that could not be sent is said, and may be asked for at once', async ({ page, context }) => {
  await page.clock.install()
  await toNew(page)
  await askCode(page)
  await page.clock.runFor(61_000)
  await context.setOffline(true)
  await again(page).click()
  await expect(page.getByRole('alert')).toHaveText('אין חיבור לאינטרנט. נסו שוב.')
  await context.setOffline(false)
  await expect(again(page)).toHaveAttribute('aria-disabled', 'false')
  await refuse(page, 'otp', 500, 'unexpected_failure')
  await again(page).click()
  await expect(page.getByRole('alert')).toContainText('השרת לא הצליח לשלוח את המייל')
  await later(page, 60)
  await again(page).click()
  await expect(page.getByRole('status').filter({ hasText: 'נשלח קוד חדש' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await typeCode(page, await mailed(page))
  await expect(form(page)).toBeVisible()
})

test('with no connection the code stays in its field, and then works', async ({ page, context }) => {
  await toNew(page)
  await askCode(page)
  const right = await mailed(page)
  await context.setOffline(true)
  await typeCode(page, right)
  await expect(page.getByRole('alert')).toHaveText('אין חיבור לאינטרנט. נסו שוב.')
  await expect(code(page)).toHaveValue(right)
  await context.setOffline(false)
  await go(page).click()
  await expect(form(page)).toBeVisible()
})

test('a code whose answer was lost was used: that is said, and a new one goes on', async ({ page }) => {
  await page.clock.install()
  await toNew(page)
  await askCode(page)
  await page.route('**/auth/v1/verify', async route => {
    await route.fetch()
    await route.abort('internetdisconnected')
  }, { times: 1 })
  await typeCode(page, await mailed(page))
  await expect(page.getByRole('alert')).toBeVisible()
  await go(page).click()
  await expect(code(page)).toHaveAccessibleDescription(/שכבר השתמשו בו.*קוד חדש/)
  await page.clock.runFor(61_000)
  await later(page, 60)
  await again(page).click()
  await expect(page.getByText('נשלח קוד חדש')).toBeVisible()
  await typeCode(page, await mailed(page))
  await expect(form(page)).toBeVisible()
})

test('a connection lost right after the code was taken is said, and mends by itself', async ({ page }) => {
  await toNew(page)
  await askCode(page)
  await page.route('**/rpc/get_state', r => r.abort('internetdisconnected'), { times: 3 })
  await typeCode(page, await mailed(page))
  await expect(heading(page, 'בעיית חיבור, מנסים שוב')).toBeVisible()
  await expect(form(page)).toBeVisible({ timeout: 25_000 })
})

test('signing in with a code goes straight on, however slow the answer', async ({ page, request }) => {
  await request.post(`${api()}/test/user`, { data: { username: 'dan', name: 'דן', email: 'dan@example.com' } })
  await toMail(page)
  await askCode(page, 'dan@example.com')
  await page.route('**/rpc/get_state', async route => {
    await new Promise(resolve => setTimeout(resolve, 1000))
    await route.continue()
  })
  await page.evaluate(() => {
    const w = window as any
    w.seen = []
    new MutationObserver(() => { w.seen.push(document.querySelector('main h2')?.textContent) })
      .observe(document.body, { childList: true, subtree: true })
  })
  await typeCode(page, await mailed(page, 'dan@example.com'))
  await expect(button(page, 'רק רגע...')).toBeVisible()
  await expect(heading(page, 'שלום דן!')).toBeVisible()
  expect(await page.evaluate(() => (window as any).seen)).not.toContain('יצירת משתמש חדש')
})

// ------------------------------------------------------------------------- to the mail and back

test('the code screen comes back after a reload, and after the phone has closed the app', async ({ page, context }) => {
  await toNew(page, '/?join=ABCD2345')
  await askCode(page)
  await page.reload()
  await expect(code(page)).toBeVisible()
  await expect(page.locator('main')).toContainText(NOA)
  expect(search(page)).toBe('?join=ABCD2345')
  await expect(again(page)).toHaveAttribute('aria-disabled', 'true')
  await page.close()

  // As opened from the icon, with the plain address.
  const next = await context.newPage()
  await next.goto('/')
  await expect(code(next)).toBeVisible()
  await typeCode(next, await mailed(next))
  await fillUser(next)
  await button(next, 'מצטרפים עם קוד').click()
  await expect(next.getByLabel('קוד ההצטרפות')).toHaveValue('ABCD2345')
  await button(next, 'התנתקות').click()
  await next.goto('/')
  await expect(button(next, 'יצירת משתמש חדש')).toBeVisible()
})

test('a new join link counts more than the one from before', async ({ page }) => {
  await toNew(page, '/?join=ABCD2345')
  await askCode(page)
  await page.goto('/?join=WXYZ6789')
  await expect(code(page)).toBeVisible()
  expect(search(page)).toBe('?join=WXYZ6789')
})

test('an hour later the app opens on its first screen', async ({ page }) => {
  await page.clock.install()
  await toNew(page)
  await askCode(page)
  await page.clock.runFor(59 * 60_000)
  await expect(code(page)).toBeVisible()
  await page.reload()
  await expect(code(page)).toBeVisible()
  await page.clock.runFor(61_000)
  await page.reload()
  await expect(button(page, 'יצירת משתמש חדש')).toBeVisible()
})

for (const [way, to, title] of [['new', toNew, 'יצירת משתמש חדש'], ['mail', toMail, 'כניסה עם קוד למייל']] as const) {
  test(`another address, from ״${title}״, is asked for on the screen it came from (${way})`, async ({ page, context }) => {
    await to(page)
    await askCode(page, 'wrong@example.com')
    await button(page, 'כתובת אחרת').click()
    await expect(heading(page, title)).toBeVisible()
    await page.reload()
    await expect(heading(page, title)).toBeVisible()
    await askCode(page)
    // The same when the app was closed meanwhile.
    await page.close()
    const next = await context.newPage()
    await next.goto('/')
    await button(next, 'כתובת אחרת').click()
    await expect(heading(next, title)).toBeVisible()
    await withCode(next, 'dan@example.com')
    await expect(next.getByText('dan@example.com')).toBeVisible()
    await expect(form(next)).toBeVisible()
  })
}

test('going back a step and on again asks for no second code', async ({ page }) => {
  const sent = await calls(page, 'otp')
  await toNew(page)
  await askCode(page)
  await page.goBack()
  await expect(address(page)).toHaveValue(NOA)
  await send(page).click()
  await expect(code(page)).toBeVisible()
  expect(sent).toHaveLength(1)
  await typeCode(page, await mailed(page))
  await expect(form(page)).toBeVisible()
  // The phone's back button, from here, leads to nothing that is over.
  await page.goBack()
  await expect(form(page)).toBeVisible()
})

test('signing in with a password instead ends the wait for a code', async ({ page, request }) => {
  await request.post(`${api()}/test/user`, { data: { username: 'dan', name: 'דן', password: 'password-123' } })
  await toNew(page)
  await askCode(page)
  await button(page, 'חזרה').click()
  await button(page, 'חזרה').click()
  await button(page, 'כבר יש לי משתמש').click()
  await enter(page, 'dan')
  await expect(heading(page, 'שלום דן!')).toBeVisible()
  await button(page, 'התנתקות').click()
  await page.reload()
  await expect(button(page, 'יצירת משתמש חדש')).toBeVisible()
})

test('the form that was not finished is what the app opens on next time', async ({ page, context }) => {
  await toNew(page)
  await withCode(page)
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

// ------------------------------------------------------------------------- how it looks

test('the screens fit a narrow phone, with large letters too', async ({ page }) => {
  const long = `${'long-address-'.repeat(4)}@example.com`
  const shots = process.env.HC_SHOTS
  const fits = async (name: string) => {
    for (const width of [320, 390]) for (const size of ['100%', '200%']) {
      await page.setViewportSize({ width, height: 720 })
      await page.evaluate(size => { document.documentElement.style.fontSize = size }, size)
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${name} ${width} ${size}`).toBeLessThanOrEqual(width)
      const small = await page.evaluate(() => [...document.querySelectorAll('main button, main input')]
        .filter(e => e.getBoundingClientRect().height < 44 || e.getBoundingClientRect().width < 44).map(e => e.outerHTML))
      expect(small, `${name} ${width} ${size}`).toEqual([])
      if (shots) await page.screenshot({ path: `${shots}/${name}-${width}${size === '200%' ? '-large' : ''}-${test.info().project.name}.png`, fullPage: true })
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = '' })
  }
  await toNew(page)
  await fits('address')
  await send(page).click()
  await expect(address(page)).toHaveAttribute('aria-invalid', 'true')
  await refuse(page, 'otp', 429, 'over_email_send_rate_limit')
  await address(page).fill(long)
  await send(page).click()
  await expect(button(page, 'כבר הגיע אליי קוד')).toBeVisible()
  await fits('address-refused')
  await askCode(page, long)
  await fits('code-long-address')
  await typeCode(page, '000000')
  await expect(code(page)).toHaveAttribute('aria-invalid', 'true')
  await button(page, 'כתובת אחרת').click()
  await askCode(page)
  await fits('code')
  await typeCode(page, other(await mailed(page)))
  await expect(code(page)).toHaveAttribute('aria-invalid', 'true')
  await fits('code-wrong')
  await typeCode(page, await mailed(page))
  await expect(form(page)).toBeVisible()
  await fits('user')
  await button(page, 'התנתקות').click()
  await button(page, 'כבר יש לי משתמש').click()
  await fits('signin')
  await button(page, 'קוד למייל').click()
  await fits('signin-address')
})

// ------------------------------------------------------------------------- the rest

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
