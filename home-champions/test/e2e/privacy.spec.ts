import { expect, test, type Page } from '@playwright/test'
import { makeHome, signIn, toPart, withGoogle } from './home.ts'

const link = (page: Page) => page.getByRole('link', { name: 'פרטיות', exact: true })
const title = (page: Page) => page.getByRole('heading', { level: 1, name: 'פרטיות באלופי הבית' })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const back = (page: Page) => page.getByRole('link', { name: 'חזרה לאפליקציה' })

// As if opened from the home screen, which an iPhone needs.
test.beforeEach(({ context }) => context.addInitScript(() => {
  Object.defineProperty(navigator, 'standalone', { get: () => true })
}))

test('it opens by its address, with no scripts and no service worker', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block' })
  const page = await context.newPage()
  expect((await page.goto(`${baseURL}/privacy.html`))!.status()).toBe(200)
  await expect(title(page)).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(234, 245, 240)')
  await expect(page.getByRole('link', { name: 'housechamiponsgame@gmail.com' }).first())
    .toHaveAttribute('href', 'mailto:housechamiponsgame@gmail.com')
  await expect(back(page)).toHaveAttribute('href', '/')
  await context.close()
})

for (const [name, path] of [
  ['the first screen', []], ['signing up', ['יצירת משתמש חדש']],
  ['signing in', ['כבר יש לי משתמש']], ['a code to sign in with', ['כבר יש לי משתמש', 'קוד למייל']]
] as const) {
  test(`${name} links to it, and the way back leads there, join code and all`, async ({ page }) => {
    await page.goto('/?join=ABCD2345')
    for (const press of path) await button(page, press).click()
    const heading = path.length ? await page.locator('main h2').textContent() : null
    await link(page).click()
    await expect(title(page)).toBeVisible()
    await back(page).click()
    await expect(link(page)).toBeVisible()
    if (heading) await expect(page.locator('main h2')).toHaveText(heading)
    expect(new URL(page.url()).search).toBe('?join=ABCD2345')
  })
}

test('so does the first screen of an iPhone, which asks to install', async ({ browser }) => {
  const context = await browser.newContext({ userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' })
  const page = await context.newPage()
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'קודם מוסיפים למסך הבית' })).toBeVisible()
  await link(page).click()
  await expect(title(page)).toBeVisible()
  await context.close()
})

test('so does the form that makes the user', async ({ page }) => {
  await page.goto('/')
  await button(page, 'יצירת משתמש חדש').click()
  await withGoogle(page)
  await link(page).click()
  await expect(title(page)).toBeVisible()
  await back(page).click()
  await expect(button(page, 'ליצור משתמש')).toBeVisible()
})

test('and the parents\' area, under ״בית״ alone', async ({ page, request }) => {
  const home = await makeHome(request)
  await signIn(page.context(), home.owner)
  await page.goto('/?tab=parents')
  await expect(link(page)).toHaveCount(0)
  await toPart(page, 'בית')
  await link(page).click()
  await expect(title(page)).toBeVisible()
  await back(page).click()
  await expect(page.getByRole('heading', { name: 'אזור ההורים' })).toBeVisible()
})

test('opened from elsewhere, the way back leads to the app', async ({ page }) => {
  await page.goto('about:blank')
  await page.goto('/privacy.html')
  await back(page).click()
  await expect(button(page, 'יצירת משתמש חדש')).toBeVisible()
})

test('it fits a narrow phone, with large letters too', async ({ page }) => {
  const shots = process.env.HC_SHOTS
  for (const address of ['/', '/privacy.html']) {
    await page.goto(address)
    await expect(address === '/' ? link(page) : title(page)).toBeVisible()
    for (const width of [320, 390]) for (const size of ['100%', '200%']) {
      await page.setViewportSize({ width, height: 720 })
      await page.evaluate(size => { document.documentElement.style.fontSize = size }, size)
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${address} ${width} ${size}`).toBeLessThanOrEqual(width)
      const small = await page.evaluate(() => [...document.querySelectorAll('main a, main button')]
        .filter(e => e.getBoundingClientRect().height < 44 || e.getBoundingClientRect().width < 44).map(e => e.outerHTML))
      expect(small, `${address} ${width} ${size}`).toEqual([])
      if (shots) await page.screenshot({ fullPage: true,
        path: `${shots}/${address === '/' ? 'start' : 'privacy'}-${width}${size === '200%' ? '-large' : ''}-${test.info().project.name}.png` })
    }
  }
})
