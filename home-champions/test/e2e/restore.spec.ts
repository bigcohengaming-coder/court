// Leaving the home by mistake, and coming back with all the coins.
import { expect, test, type Browser, type Page } from '@playwright/test'
import { makeHome, signIn, type Person } from './home.ts'

type Home = Awaited<ReturnType<typeof makeHome>>

const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const codeButton = (page: Page) => page.getByRole('button', { name: 'יש לי קוד כניסה' })

async function parents(page: Page, who: Person) {
  await signIn(page.context(), who)
  await page.goto('/?tab=parents')
  await expect(region(page, 'בני הבית')).toBeVisible()
}

/** Opened from the home-screen icon, which is where an iPhone may come back in. */
async function phoneOf(browser: Browser, who: Person) {
  const context = await browser.newContext()
  await signIn(context, who)
  await context.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { get: () => true }) })
  return context.newPage()
}

async function askAgain(home: Home, who: Person, p_name: string) {
  const [{ join_code }] = await home.sql('select join_code from public.households')
  await who.rpc('join_household', { p_code: join_code, p_name })
}

async function enter(phone: Page, code: string) {
  await phone.getByLabel('קוד כניסה').fill(code)
  await phone.getByRole('button', { name: 'להיכנס' }).click()
  await expect(phone.getByRole('heading', { name: /שלום/ })).toBeVisible()
}

test('a removed child comes back with a code, with the same coins', async ({ page, request, browser }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  await home.give(45, noa)
  await parents(page, home.owner)
  await expect(page.getByText('הוסרו מהבית')).toHaveCount(0)
  await card(page, 'נועה').getByRole('button', { name: 'להסיר' }).click()
  await expect(dialog(page)).toContainText('45 🪙')
  await expect(dialog(page)).toContainText('המטבעות לא נמחקים')
  await expect(dialog(page)).toContainText('״הוסרו מהבית״')
  await dialog(page).getByRole('button', { name: 'להסיר' }).click()
  await expect(card(page, 'נועה')).toHaveCount(0)

  const phone = await phoneOf(browser, noa)
  await phone.goto('/')
  await expect(phone.getByText('המטבעות וההיסטוריה שמורים')).toBeVisible()
  await codeButton(phone).click()

  const removed = region(page, 'בני הבית')
  await removed.getByText('הוסרו מהבית').click()
  await removed.getByRole('button', { name: 'קוד כניסה: נועה' }).click()
  const code = (await dialog(page).getByTestId('join-code').textContent())!
  await dialog(page).getByRole('button', { name: 'סגירה' }).click()
  // Still out, until the code is used.
  await expect(card(page, 'נועה')).toHaveCount(0)

  await enter(phone, code)
  await expect(phone.getByText('45 🪙').first()).toBeVisible()
  await expect(card(page, 'נועה')).toBeVisible()
  await expect(page.getByText('הוסרו מהבית')).toHaveCount(0)
  await phone.context().close()
})

test('a request from someone who was removed is answered with a code, not a new member', async ({ page, request, browser }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  await home.give(45, noa)
  await home.owner.rpc('remove_member', { p_member_id: noa.memberId })
  await askAgain(home, noa, ' נועה  ')
  const phone = await phoneOf(browser, noa)
  await phone.goto('/')
  await expect(phone.getByRole('heading', { name: 'ממתין לאישור' })).toBeVisible()
  await codeButton(phone).click()
  await expect(phone.getByRole('heading', { name: 'כניסה עם קוד' })).toBeFocused()
  // And back, if it was a mistake.
  await phone.getByRole('button', { name: 'חזרה' }).click()
  await expect(phone.getByRole('heading', { name: 'ממתין לאישור' })).toBeVisible()
  await codeButton(phone).click()

  await parents(page, home.owner)
  const ask = page.getByRole('article', { name: /^בקשת הצטרפות/ })
  await expect(ask.getByRole('note')).toContainText('בלי המטבעות וההיסטוריה')
  await page.waitForTimeout(700)
  await ask.getByRole('button', { name: 'קוד כניסה לנועה' }).click()
  await enter(phone, (await dialog(page).getByTestId('join-code').textContent())!)
  await expect(phone.getByText('45 🪙').first()).toBeVisible()
  await expect(ask).toHaveCount(0)
  expect(await home.sql(`select 1 from public.members where name like '%נועה%' and status = 'active'`)).toHaveLength(1)
  await phone.context().close()
})

test('the warning is for names already in the home, and sends the opening parent elsewhere', async ({ page, request }) => {
  const home = await makeHome(request)
  const stranger = (): Person => {
    const userId = crypto.randomUUID()
    return { userId, memberId: '', anon: true, async rpc(name, args = {}) {
      const res = await request.post(`${process.env.HC_API_URL}/rpc/${name}`, {
        data: args, headers: { 'x-dev-user': userId, 'x-dev-anon': 'true' } })
      expect(res.ok()).toBe(true)
      return res.json()
    } }
  }
  for (const name of ['איתי', 'אמא', 'תמר']) await askAgain(home, stranger(), name)
  await parents(page, home.owner)
  const ask = (name: string) => card(page, `בקשת הצטרפות: ${name}`)
  await expect(ask('איתי').getByRole('button', { name: 'קוד כניסה לאיתי' })).toBeVisible()
  // The same name may still be another person.
  await expect(ask('איתי').getByRole('button', { name: 'ילד', exact: true })).toBeVisible()
  await expect(ask('אמא').getByRole('note')).toContainText('כניסה להורה שפתח את הבית')
  await expect(ask('אמא').getByRole('button', { name: /קוד כניסה/ })).toHaveCount(0)
  await expect(ask('תמר')).toBeVisible()
  await expect(ask('תמר').getByRole('note')).toHaveCount(0)
})
