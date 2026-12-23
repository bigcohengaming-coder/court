// The server did it, but its answer never arrived, and the person taps again.
import { expect, test, type Page } from '@playwright/test'
import { dropAccountAnswer, enter, makeHome, newUser, signIn, type Person } from './home.ts'

const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const lost = (page: Page) => page.getByText('אין חיבור לאינטרנט. נסו שוב.').first()

async function open(page: Page, who: Person, tab: string) {
  await signIn(page.context(), who)
  await page.goto(`/?tab=${tab}`)
  await expect(page.getByRole('navigation', { name: 'ניווט ראשי' })).toBeVisible()
}

/** The next call reaches the server, and its answer is dropped. */
const dropAnswer = (page: Page, name: string) => page.route(`**/rpc/${name}`, async route => {
  await route.fetch()
  await route.abort('internetdisconnected')
}, { times: 1 })

const spent = async (home: Awaited<ReturnType<typeof makeHome>>) =>
  (await home.sql(`select count(*)::int as n, coalesce(sum(amount), 0)::int as sum from public.ledger where kind = 'purchase'`))[0]

async function shop(page: Page, request: Parameters<typeof makeHome>[0]) {
  const home = await makeHome(request)
  await home.give(30, home.kids[0])
  await home.addPrize({ name: 'משקה ריבר', kind: 'personal', price: 10 })
  await open(page, home.kids[0], 'prizes')
  const buy = async () => {
    await card(page, 'משקה ריבר').getByRole('button', { name: 'לקנות' }).click()
    await dialog(page).getByRole('button', { name: 'לקנות' }).click()
  }
  return { home, buy }
}

test('buying again in the same dialog is charged once', async ({ page, request }) => {
  const { home, buy } = await shop(page, request)
  await dropAnswer(page, 'buy_prize')
  await buy()
  await expect(lost(page)).toBeVisible()
  await dialog(page).getByRole('button', { name: 'לקנות' }).click()
  await expect(dialog(page)).toBeHidden()
  expect(await spent(home)).toEqual({ n: 1, sum: -10 })

  // Another wish is another purchase.
  await buy()
  await expect(dialog(page)).toBeHidden()
  expect(await spent(home)).toEqual({ n: 2, sum: -20 })
})

test('buying again from a new dialog, with no news in between, is charged once', async ({ page, request }) => {
  const { home, buy } = await shop(page, request)
  await expect(card(page, 'משקה ריבר').getByRole('button', { name: 'לקנות' })).toBeVisible()
  await page.route('**/rpc/get_state', route => route.abort('internetdisconnected'))
  await dropAnswer(page, 'buy_prize')
  await buy()
  await expect(lost(page)).toBeVisible()
  await dialog(page).getByRole('button', { name: 'חזרה' }).click()
  await buy()
  await expect(dialog(page)).toBeHidden()
  expect(await spent(home)).toEqual({ n: 1, sum: -10 })
})

test('an only child who proposes again pays once', async ({ page, request }) => {
  const home = await makeHome(request, ['נועה'])
  await home.give(200)
  await home.addPrize({ name: 'ערב פיצה', kind: 'family', price: 50 })
  await open(page, home.kids[0], 'prizes')
  await dropAnswer(page, 'propose_prize')
  await card(page, 'ערב פיצה').getByRole('button', { name: 'להציע לכולם' }).click()
  await dialog(page).getByRole('button', { name: 'להציע' }).click()
  await expect(lost(page)).toBeVisible()
  await dialog(page).getByRole('button', { name: 'להציע' }).click()
  await expect(dialog(page)).toBeHidden()
  expect(await spent(home)).toEqual({ n: 1, sum: -50 })
})

test('a chore, a prize and an example saved again are there once', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner, 'parents')
  const count = async (table: string) => (await home.sql(`select 1 from public.${table}`)).length

  await dropAnswer(page, 'save_chore')
  const example = region(page, 'מטלות').getByRole('button', { name: 'להוסיף: פינוי מדיח' })
  await page.waitForTimeout(700)
  await page.route('**/rpc/get_state', route => route.abort('internetdisconnected'))
  await example.click()
  await expect(lost(page)).toBeVisible()
  // Tapped again before the screen knows.
  await example.click()
  await page.waitForTimeout(500)
  await page.unroute('**/rpc/get_state')
  await page.evaluate(() => dispatchEvent(new Event('focus')))
  await expect(card(page, 'פינוי מדיח')).toBeVisible()
  expect(await count('chores')).toBe(1)

  await page.getByRole('button', { name: 'מטלה חדשה' }).click()
  await dialog(page).getByLabel('שם המטלה').fill('השקיית עציצים')
  await dialog(page).getByLabel('סוג', { exact: true }).fill('גינה')
  await dropAnswer(page, 'save_chore')
  const save = dialog(page).getByRole('button', { name: 'לשמור' })
  await save.click()
  await expect.poll(() => count('chores')).toBe(2)
  await expect(save).toBeEnabled()
  await save.click()
  await expect(dialog(page)).toBeHidden()
  expect(await count('chores')).toBe(2)

  await page.getByRole('button', { name: 'פרס חדש' }).click()
  await dialog(page).getByLabel('שם הפרס').fill('ערב גלידה')
  await dialog(page).getByLabel('מחיר').fill('90')
  await dropAnswer(page, 'save_prize')
  await save.click()
  await expect.poll(() => count('prizes')).toBe(1)
  await expect(save).toBeEnabled()
  await save.click()
  await expect(dialog(page)).toBeHidden()
  expect(await count('prizes')).toBe(1)
})

const installed = (page: Page) => page.addInitScript(() => {
  Object.defineProperty(navigator, 'standalone', { get: () => true })
})

async function toJoin(page: Page, home: Awaited<ReturnType<typeof makeHome>>) {
  const [{ join_code }] = await home.sql('select join_code from public.households')
  await installed(page)
  await page.goto(`/?join=${join_code}`)
  await newUser(page, { name: 'תמר', username: 'tamar' })
  await page.getByRole('button', { name: 'מצטרפים עם קוד' }).click()
  return page.getByRole('button', { name: 'לבקש להצטרף' })
}

/** One user and one request, however many times it was sent. */
async function expectOnce(page: Page, home: Awaited<ReturnType<typeof makeHome>>) {
  await expect(page.getByRole('heading', { name: 'ממתין לאישור' })).toBeVisible()
  expect(await home.sql(`select 1 from public.members where status = 'pending'`)).toHaveLength(1)
  expect(await home.sql(`select 1 from public.accounts where username = 'tamar'`)).toHaveLength(1)
}

test('asking to join again goes on to the waiting screen', async ({ page, request }) => {
  const home = await makeHome(request)
  const ask = await toJoin(page, home)
  await dropAnswer(page, 'join_household')
  await ask.click()
  await expect(page.getByRole('alert')).toBeVisible()
  if (await ask.isVisible()) await ask.click()
  await expectOnce(page, home)
})

for (const action of ['create', 'sign_in']) {
  test(`a new user whose ${action} answer was lost goes on by asking again`, async ({ page, request }) => {
    const home = await makeHome(request)
    const ask = await toJoin(page, home)
    await dropAccountAnswer(page, action)
    await ask.click()
    await expect(page.getByRole('alert')).toBeVisible()
    await ask.click()
    await expectOnce(page, home)
  })
}

test('the same new user typed over again, after a lost answer, is not taken', async ({ page, request }) => {
  const home = await makeHome(request)
  const ask = await toJoin(page, home)
  await dropAccountAnswer(page, 'create')
  await ask.click()
  await expect(page.getByRole('alert')).toBeVisible()
  for (const _ of [1, 2]) await page.getByRole('button', { name: 'חזרה' }).click()
  await page.getByRole('button', { name: 'להמשיך' }).click()
  await page.getByRole('button', { name: 'מצטרפים עם קוד' }).click()
  await ask.click()
  await expectOnce(page, home)
})

test('after a lost answer and a reload, the same details typed again go on', async ({ page, request }) => {
  const home = await makeHome(request)
  const ask = await toJoin(page, home)
  await dropAccountAnswer(page, 'create')
  await ask.click()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.reload()
  await newUser(page, { name: 'תמר', username: 'Tamar' })
  // The user is there already, so what is left is the code.
  await expect(page.getByText('מחוברים בתור')).toContainText('tamar')
  await expect(page.getByLabel('השם שלך')).toHaveCount(0)
  await ask.click()
  await expectOnce(page, home)
  expect((await home.sql(`select name from public.members where status = 'pending'`))[0].name).toBe('תמר')
})

test('someone with a home who makes their user over again lands in it', async ({ page, request }) => {
  const home = await makeHome(request, [])
  const ask = await toJoin(page, home)
  await ask.click()
  await expectOnce(page, home)
  const [{ id }] = await home.sql(`select id from public.members where status = 'pending'`)
  await home.owner.rpc('decide_member', { p_member_id: id, p_approve: true, p_role: 'child', p_gender: 'female' })
  await page.evaluate(() => { localStorage.clear(); history.replaceState(null, '', '/') })
  await page.goto('/')
  await newUser(page, { name: 'תמר', username: 'tamar' })
  await expect(page.getByRole('heading', { name: /שלום/ })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'ניווט ראשי' })).toBeVisible()
})

test('a home opened with the answer lost is not opened twice', async ({ page, request }) => {
  await makeHome(request)
  await installed(page)
  await page.goto('/')
  await newUser(page, { name: 'אבא', username: 'dad' })
  await page.getByRole('button', { name: 'פותחים בית חדש' }).click()
  await page.getByLabel('שם הבית').fill('משפחת לוי')
  await page.getByLabel('אימייל').fill('dad@example.com')
  await page.getByLabel('קוד סודי להורים', { exact: true }).fill('1234')
  await page.getByLabel('שוב את הקוד הסודי').fill('1234')
  await dropAnswer(page, 'create_household')
  const submit = page.getByRole('button', { name: 'לפתוח את הבית' })
  await submit.click()
  await expect(page.getByRole('alert')).toBeVisible()
  await submit.click()
  await expect(page.getByTestId('join-code')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'משפחת לוי' })).toBeVisible()
})

test('signing in again after a lost answer lets in', async ({ page, request }) => {
  const home = await makeHome(request)
  await toJoin(page, home).then(ask => ask.click())
  await expectOnce(page, home)
  await page.getByRole('button', { name: 'התנתקות' }).click()
  await page.getByRole('button', { name: 'כבר יש לי משתמש' }).click()
  await dropAccountAnswer(page, 'sign_in')
  await enter(page, 'Tamar')
  await expect(page.getByRole('alert')).toBeVisible()
  await enter(page, 'Tamar')
  await expectOnce(page, home)
})

test('a paused server is named, to the family and at the door', async ({ page, request }) => {
  const home = await makeHome(request)
  const PAUSED = 'השרת מושהה או עמוס. אם זה נמשך, ההורה שפתח את הבית יכול להפעיל אותו מחדש ב-Supabase.'
  await home.addTask({ name: 'קיפול כביסה' })
  await open(page, home.kids[0], 'board')
  await expect(card(page, 'קיפול כביסה')).toBeVisible()
  await page.route('**/rpc/**', route => route.fulfill({ status: 540, contentType: 'application/json', body: '{"message":"paused"}' }))
  await card(page, 'קיפול כביסה').getByRole('button').first().click()
  await expect(page.getByText(PAUSED).first()).toBeVisible()
  await expect(card(page, 'קיפול כביסה')).toBeVisible()
})
