// The page that the link in a confirmation email opens, which nobody is sent any more.
// TODO(google): goes with src/screens/Email.tsx.
import { expect, test, type Page } from '@playwright/test'

test.beforeEach(({ request }) => request.post(`${process.env.HC_API_URL}/test/reset`, { data: {} }))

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
