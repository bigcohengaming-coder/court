// The parents' area in version 2: all at once, the week, ready-made lists, and its four parts.
import { expect, test, type Locator, type Page } from '@playwright/test'
import { makeHome, signIn, toPart, unfold, type Person } from './home.ts'

const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const waiting = (page: Page) => region(page, 'מחכה לכם')
const parts = (page: Page) => page.getByRole('group', { name: 'חלקי האזור' })
const part = (page: Page, name: string) => parts(page).getByRole('button', { name })
const all = (page: Page) => waiting(page).getByRole('button', { name: /^לאשר את כל/ })
const said = (page: Page) => page.locator('.undo-bar')
const setUp = (page: Page) => region(page, 'מתחילים כאן')
const pinField = (page: Page) => page.getByLabel('קוד סודי להורים')

type Home = Awaited<ReturnType<typeof makeHome>>

async function open(page: Page, who: Person) {
  await signIn(page.context(), who)
  await page.goto('/?tab=parents')
  await expect(parts(page)).toBeVisible()
  // A list that has just appeared does not take taps for a moment.
  await page.waitForTimeout(700)
}
async function finished(home: Home, who: Person, name: string, personalValue = 10, groupValue = 5) {
  const id = await home.addTask({ name, personalValue, groupValue })
  await who.rpc('claim_task', { p_task_id: id })
  await who.rpc('submit_task', { p_task_id: id })
  return id
}
const statuses = async (home: Home) => (await home.sql<{ status: string }>(
  'select status from public.tasks order by name')).map(t => t.status)
const paid = async (home: Home) =>
  (await home.sql(`select count(*)::int as n, coalesce(sum(amount), 0)::int as sum from public.ledger where kind = 'earn' and wallet = 'personal'`))[0]
const refresh = (page: Page) => page.evaluate(() => dispatchEvent(new Event('focus')))
/** From here on the screen knows nothing new. */
const deaf = (page: Page) => page.route('**/rpc/get_state', r => r.abort('internetdisconnected'))
const count = async (home: Home, table: string) => (await home.sql(`select 1 from public.${table}`)).length
/** The next call reaches the server, and its answer is dropped. */
const dropAnswer = (page: Page, name: string) => page.route(`**/rpc/${name}`, async route => {
  await route.fetch()
  await route.abort('internetdisconnected')
}, { times: 1 })

/** A list that has just opened does not take taps for a moment either. */
async function openList(page: Page, button: Locator) {
  await button.click()
  await expect(dialog(page)).toBeVisible()
  await page.waitForTimeout(700)
}

// ------------------------------------------------------------------------- all at once

test('approve all: says how many and how much, approves the finished tasks and nothing else', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay, mia] = home.kids
  await finished(home, noa, 'א כביסה', 10, 5)
  await open(page, home.owner)
  // One is approved by its own button.
  await expect(card(page, 'א כביסה')).toBeVisible()
  await expect(all(page)).toHaveCount(0)

  await finished(home, itay, 'ב כלים', 6, 3)
  await finished(home, noa, 'ג סלון', 7, 4)
  await home.give(50, mia)
  const prize = await home.addPrize({ name: 'יוגורט', kind: 'personal', price: 5 })
  await mia.rpc('buy_prize', { p_prize_id: prize, p_request_id: crypto.randomUUID() })
  const asked = await home.addTask({ name: 'ד זבל', buyoutPrice: 5 })
  await mia.rpc('claim_task', { p_task_id: asked })
  await mia.rpc('request_buyout', { p_task_id: asked })
  await (await home.member()).rpc('join_household', { p_code: home.joinCode, p_name: 'תמר' })
  const box = waiting(page).getByRole('group', { name: 'כל המטלות שהסתיימו' })
  await expect(box).toContainText('3 מטלות')
  await expect(box).toContainText('23 🪙')
  await expect(box).toContainText('12 💎')
  await expect(waiting(page).getByRole('article')).toHaveCount(6)
  await page.waitForTimeout(700)
  await all(page).click()
  await expect(said(page)).toContainText('אושרו 3 מטלות')
  await expect(said(page)).toContainText('23 🪙')
  await expect(waiting(page).getByRole('article')).toHaveCount(3)
  await expect(all(page)).toHaveCount(0)
  expect(await statuses(home)).toEqual(['done', 'done', 'done', 'buyout_requested'])
})

test('approve all acts on what was on the screen, and says what others did meanwhile', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  const a = await finished(home, noa, 'א'), b = await finished(home, noa, 'ב')
  await finished(home, noa, 'ג')
  await open(page, home.owner)
  await expect(all(page)).toContainText('3')
  await deaf(page)
  // Another parent approves one and sends one back, and one more is finished.
  await home.owner.rpc('approve_task', { p_task_id: a })
  await home.owner.rpc('reject_task', { p_task_id: b, p_note: '' })
  await finished(home, noa, 'ד')
  await all(page).click()
  await expect(said(page)).toContainText('אושרה מטלה אחת מתוך 3')
  await expect(said(page)).toContainText('כבר לא חיכו')
  await expect(said(page)).not.toContainText('🪙')
  expect(await statuses(home)).toEqual(['done', 'claimed', 'done', 'submitted'])
  expect(await paid(home)).toEqual({ n: 2, sum: 20 })

  // Again, with nothing of it left.
  await page.waitForTimeout(700)
  await all(page).click()
  await expect(said(page)).toContainText('המטלות האלה כבר לא חיכו לאישור')
  expect(await paid(home)).toEqual({ n: 2, sum: 20 })
})

test('after approve all: where to undo is said, and the focus goes to the title of the section', async ({ page, request }) => {
  const home = await makeHome(request)
  for (const name of ['א', 'ב', 'ג']) await finished(home, home.kids[0], name)
  await open(page, home.owner)
  // The cards it speaks of are below the box, and so are these words.
  await expect(waiting(page)).toContainText('או אחת אחת:')
  await expect(waiting(page).getByRole('group', { name: 'כל המטלות שהסתיימו' })).not.toContainText('או אחת אחת')
  await all(page).focus()
  await page.keyboard.press('Enter')
  await expect(said(page)).toContainText('לביטול: ״אושרו בשבוע האחרון״')
  await expect(all(page)).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'מחכה לכם' })).toBeFocused()
})

test('with a request to join, approve all is still on the first screen of a small phone', async ({ page, request }) => {
  const home = await makeHome(request)
  for (const name of ['א', 'ב']) await finished(home, home.kids[0], name)
  await (await home.member()).rpc('join_household', { p_code: home.joinCode, p_name: 'תמר' })
  await page.setViewportSize({ width: 320, height: 568 })
  await open(page, home.owner)
  await expect(waiting(page).getByRole('article').first()).toContainText('תמר')
  const button = (await all(page).boundingBox())!, tabs = (await page.locator('.tabs').boundingBox())!
  expect(button.y + button.height).toBeLessThanOrEqual(tabs.y)
})

test('approve all with the answer lost: says so, and pays once', async ({ page, request }) => {
  const home = await makeHome(request)
  for (const name of ['א', 'ב']) await finished(home, home.kids[0], name)
  await open(page, home.owner)
  await dropAnswer(page, 'approve_tasks')
  await all(page).click()
  await expect(said(page)).toContainText('המטלות האלה כבר לא מחכות לאישור')
  await expect(waiting(page).getByRole('article')).toHaveCount(0)
  expect(await paid(home)).toEqual({ n: 2, sum: 20 })
})

test('approve all with no connection says so, and leaves them waiting', async ({ page, request, context }) => {
  const home = await makeHome(request)
  for (const name of ['א', 'ב']) await finished(home, home.kids[0], name)
  await open(page, home.owner)
  await context.setOffline(true)
  await all(page).click()
  await expect(said(page)).toContainText('אין חיבור לאינטרנט')
  await expect(waiting(page).getByRole('article')).toHaveCount(2)
})

test('more than fifty are approved in parts', async ({ page, request }) => {
  const home = await makeHome(request)
  await finished(home, home.kids[0], 'מטלה 1')
  await home.sql(`insert into public.chores (household_id, name, icon, category, personal_value, group_value, buyout_price, recurrence)
    select household_id, 'מטלה ' || n, icon, category, 1, 1, 2, 'once' from public.chores, generate_series(2, 53) n`)
  await home.sql(`insert into public.tasks (household_id, chore_id, name, icon, category, personal_value, group_value, buyout_price, status, assignee_id, submitted_at, created_on)
    select c.household_id, c.id, c.name, c.icon, c.category, 1, 1, 2, 'submitted', t.assignee_id, now(), t.created_on
    from public.chores c, public.tasks t where c.name <> t.name`)
  const sizes: number[] = []
  await page.route('**/rpc/approve_tasks', r => { sizes.push(r.request().postDataJSON().p_task_ids.length); return r.continue() })
  await open(page, home.owner)
  await all(page).click()
  await expect(said(page)).toContainText('אושרו 53 מטלות')
  expect(sizes).toEqual([50, 3])
  expect((await paid(home)).n).toBe(53)
})

test('a task that arrives just before the press is not approved with the rest', async ({ page, request }) => {
  const home = await makeHome(request)
  for (const name of ['א', 'ב']) await finished(home, home.kids[0], name)
  await open(page, home.owner)
  await finished(home, home.kids[0], 'ג')
  await expect(waiting(page).getByRole('article')).toHaveCount(3)
  await all(page).evaluate((e: HTMLElement) => e.click())
  await page.waitForTimeout(400)
  expect(await statuses(home)).toEqual(['submitted', 'submitted', 'submitted'])
})

// ------------------------------------------------------------------------- the parts

test('the area opens on approvals, and its parts keep the count in sight', async ({ page, request }) => {
  const home = await makeHome(request)
  await finished(home, home.kids[0], 'א כביסה')
  await finished(home, home.kids[0], 'ב כלים')
  await open(page, home.owner)
  await expect(parts(page).getByRole('button')).toHaveCount(4)
  await expect(part(page, 'אישורים')).toHaveAttribute('aria-pressed', 'true')
  for (const [name, title] of [['מטלות', 'מטלות'], ['פרסים', 'פרסים'], ['בית', 'בני הבית']]) {
    await toPart(page, name)
    await expect(part(page, name)).toHaveAttribute('aria-pressed', 'true')
    await expect(region(page, title)).toBeVisible()
    await expect(waiting(page)).toBeHidden()
    await expect(part(page, 'אישורים')).toContainText('2')
  }
  await toPart(page, 'מטלות')
  await expect(region(page, 'בני הבית')).toBeHidden()
  // Elsewhere and back: approvals again.
  await page.getByRole('link', { name: 'לוח' }).click()
  await page.getByRole('link', { name: /הורים/ }).click()
  await expect(waiting(page)).toBeVisible()
})

test('a part stays over a locking, and what was typed stays over parts and refreshes', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner)
  await toPart(page, 'בית')
  await unfold(card(page, 'פרטים ותזכורות'))
  await page.getByLabel('שם הבית').fill('הבית של לוי')
  await toPart(page, 'פרסים')
  await home.addTask({ name: 'קיפול כביסה' })
  await refresh(page)
  await toPart(page, 'מטלות')
  await expect(card(page, 'קיפול כביסה')).toBeVisible()
  await toPart(page, 'בית')
  await expect(page.getByLabel('שם הבית')).toHaveValue('הבית של לוי')
  await home.sql(`update public.parent_sessions set expires_at = now() - interval '1 second'`)
  await refresh(page)
  await expect(pinField(page)).toBeVisible()
  await expect(parts(page)).toBeHidden()
  await pinField(page).fill('1234')
  await page.getByRole('button', { name: 'לפתוח' }).click()
  await expect(part(page, 'בית')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('שם הבית')).toHaveValue('הבית של לוי')
})

test('a form that is open is not lost when the state changes', async ({ page, request }) => {
  const home = await makeHome(request)
  await home.addTask({ name: 'קיפול כביסה' })
  await open(page, home.owner)
  await toPart(page, 'מטלות')
  await (await unfold(card(page, 'קיפול כביסה'))).getByRole('button', { name: 'עריכה' }).click()
  await dialog(page).getByLabel('שם המטלה').fill('קיפול הכביסה')
  await finished(home, home.kids[0], 'פינוי מדיח')
  await expect(part(page, 'אישורים')).toContainText('1')
  await expect(dialog(page).getByLabel('שם המטלה')).toHaveValue('קיפול הכביסה')
  await dialog(page).getByRole('button', { name: 'לשמור' }).click()
  await expect(card(page, 'קיפול הכביסה')).toBeVisible()
  // It is still open, where the parent left it.
  await expect(card(page, 'קיפול הכביסה').getByRole('button', { name: 'עריכה' })).toBeVisible()
})

// ------------------------------------------------------------------------- the week

test('this week: tasks, streak and wallet of each child', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay] = home.kids
  for (const name of ['א', 'ב']) await home.owner.rpc('approve_task', { p_task_id: await finished(home, noa, name, 20) })
  await home.owner.rpc('approve_task', { p_task_id: await finished(home, itay, 'ג', 5) })
  await finished(home, itay, 'ד')
  await open(page, home.owner)
  const row = (name: string) => region(page, 'השבוע').getByRole('listitem').filter({ hasText: name })
  await expect(row('נועה')).toContainText('2 מטלות')
  await expect(row('נועה')).toContainText('יום אחד ברצף')
  await expect(row('נועה')).toContainText('40 🪙')
  await expect(row('איתי')).toContainText('מטלה אחת')
  await expect(row('מיה')).toContainText('עוד לא אושרו מטלות השבוע')
  await expect(row('מיה')).not.toContainText('ברצף')
  await expect(row('מיה')).toContainText('0 🪙')
})

// ------------------------------------------------------------------------- ready-made lists

test('a new home is set up from the lists, with nothing typed', async ({ page, request }) => {
  const home = await makeHome(request, [])
  await open(page, home.owner)
  await expect(region(page, 'השבוע')).toHaveCount(0)
  await openList(page, setUp(page).getByRole('button', { name: 'לבחור מטלות' }))
  // Some are ticked, and it says so.
  await expect(dialog(page)).toContainText('סימנו כמה להתחלה')
  await expect(dialog(page).getByRole('checkbox')).toHaveCount(28)
  const add = dialog(page).getByRole('button', { name: /^להוסיף/ })
  await expect(add).toHaveText('להוסיף 9 מטלות')
  const laundry = dialog(page).getByRole('group', { name: 'כביסה' })
  await expect(laundry).toContainText('בימים א, ג, ה')
  await laundry.getByRole('checkbox', { name: /תליית כביסה/ }).check()
  await dialog(page).getByRole('checkbox', { name: /שטיפת רצפה/ }).uncheck()
  await dialog(page).getByRole('checkbox', { name: /עריכת שולחן/ }).uncheck()
  await expect(add).toHaveText('להוסיף 8 מטלות')
  await add.click()
  await expect(dialog(page)).toBeHidden()
  await expect(said(page)).toContainText('נוספו 8 מטלות')
  await expect(setUp(page)).toContainText('8 מטלות')
  expect(await count(home, 'chores')).toBe(8)

  await openList(page, setUp(page).getByRole('button', { name: 'לבחור פרסים' }))
  await dialog(page).getByRole('button', { name: /^להוסיף/ }).click()
  await expect(said(page)).toContainText('נוספו 7 פרסים')
  await setUp(page).getByRole('button', { name: 'להזמין את הילדים' }).click()
  await expect(page.getByTestId('join-code')).toBeInViewport()

  // Changeable afterwards.
  await toPart(page, 'מטלות')
  await (await unfold(card(page, 'תליית כביסה'))).getByRole('button', { name: 'עריכה' }).click()
  await expect(dialog(page).getByLabel('שווי אישי')).toHaveValue('8')
})

test('the lists say what is there already, and tick nothing by themselves then', async ({ page, request }) => {
  const home = await makeHome(request)
  await home.addTask({ name: 'קיפול כביסה' })
  await home.addPrize({ name: 'ערב פיצה', kind: 'family', price: 90 })
  await open(page, home.owner)
  await toPart(page, 'מטלות')
  await openList(page, region(page, 'מטלות').getByRole('button', { name: 'רשימה מוכנה' }))
  const there = dialog(page).getByRole('checkbox', { name: /קיפול כביסה/ })
  await expect(there).toBeDisabled()
  await expect(there).toHaveAccessibleName(/כבר יש/)
  await expect(dialog(page).getByRole('checkbox', { checked: true })).toHaveCount(0)
  const add = dialog(page).getByRole('button', { name: /^(להוסיף|לא סימנתם)/ })
  await expect(add).toHaveAttribute('aria-disabled', 'true')
  await dialog(page).getByRole('checkbox', { name: /פינוי מדיח/ }).check()
  await dialog(page).getByRole('checkbox', { name: /הוצאת זבל/ }).check()
  await expect(add).toHaveText('להוסיף 2 מטלות')
  // Another parent adds one of the two meanwhile. What is ticked stays.
  await home.addTask({ name: 'פינוי מדיח' })
  await expect(add).toHaveText('להוסיף מטלה אחת')
  await add.click()
  await expect(card(page, 'הוצאת זבל')).toBeVisible()
  expect(await count(home, 'chores')).toBe(3)

  await toPart(page, 'פרסים')
  await openList(page, region(page, 'פרסים').getByRole('button', { name: 'רשימה מוכנה' }))
  await expect(dialog(page).getByRole('checkbox', { name: /ערב פיצה/ })).toBeDisabled()
  await expect(dialog(page).getByRole('checkbox', { checked: true })).toHaveCount(0)
})

test('a list pressed twice, or again after a lost answer, adds each once', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner)
  await openList(page, setUp(page).getByRole('button', { name: 'לבחור מטלות' }))
  const add = dialog(page).getByRole('button', { name: /^להוסיף|רק רגע/ })
  await add.evaluate((e: HTMLElement) => { e.click(); e.click() })
  await expect(said(page)).toContainText('נוספו 9 מטלות')
  expect(await count(home, 'chores')).toBe(9)

  await openList(page, setUp(page).getByRole('button', { name: 'לבחור פרסים' }))
  await deaf(page)
  await dropAnswer(page, 'add_prizes')
  await add.click()
  await expect(dialog(page).getByRole('alert')).toContainText('אין חיבור')
  await expect(add).toHaveText('להוסיף 7 פרסים')
  await add.click()
  await expect(dialog(page)).toBeHidden()
  await expect(said(page)).toContainText('כבר היו ברשימה')
  expect(await count(home, 'prizes')).toBe(7)
})

test('a second tap on the button that opens a list ticks nothing in it', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner)
  const box = (await setUp(page).getByRole('button', { name: 'לבחור מטלות' }).boundingBox())!
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const
  await page.touchscreen.tap(...at)
  await expect(dialog(page)).toBeVisible()
  // Whatever is under the finger now, and a tick in particular.
  await page.touchscreen.tap(...at)
  const tick = dialog(page).getByRole('checkbox', { name: /פינוי מדיח/ })
  const there = (await tick.boundingBox())!
  await page.touchscreen.tap(there.x + 5, there.y + 5)
  await expect(tick).toBeChecked()
  await expect(dialog(page).getByRole('button', { name: 'להוסיף 9 מטלות' })).toBeVisible()
  // The keyboard is not held up, and after a moment a tap is not either.
  await tick.press('Space')
  await expect(tick).not.toBeChecked()
  await page.waitForTimeout(700)
  await tick.tap()
  await expect(tick).toBeChecked()
})

test('a list whose answer was lost shows what was added', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner)
  await openList(page, setUp(page).getByRole('button', { name: 'לבחור מטלות' }))
  await dropAnswer(page, 'add_chores')
  await dialog(page).getByRole('button', { name: /^להוסיף/ }).click()
  // The state says that they are there, so there is nothing more to do in the list.
  await expect(dialog(page)).toBeHidden()
  await expect(said(page)).toContainText('כבר ברשימה')
  expect(await count(home, 'chores')).toBe(9)
})

test('a list in a locked area asks for the PIN, and keeps what was ticked', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner)
  await openList(page, setUp(page).getByRole('button', { name: 'לבחור מטלות' }))
  await dialog(page).getByRole('checkbox', { name: /ניכוש עשבים/ }).check()
  await home.sql(`update public.parent_sessions set expires_at = now() - interval '1 second'`)
  await dialog(page).getByRole('button', { name: /^להוסיף/ }).click()
  await expect(pinField(page)).toBeVisible()
  await expect(dialog(page)).toBeHidden()
  await pinField(page).fill('1234')
  await page.getByRole('button', { name: 'לפתוח' }).click()
  await expect(dialog(page).getByRole('checkbox', { name: /ניכוש עשבים/ })).toBeChecked()
  await page.waitForTimeout(700)
  await dialog(page).getByRole('button', { name: 'להוסיף 10 מטלות' }).click()
  await expect(said(page)).toContainText('נוספו 10 מטלות')
})

// ------------------------------------------------------------------------- everybody, every size

test('another parent sets the home up too, but only the owner has the code', async ({ page, request }) => {
  const home = await makeHome(request, [])
  const dad = await home.admit(await home.member('dad'), 'אבא', 'parent')
  await dad.rpc('parent_unlock', { p_pin: '1234' })
  await open(page, dad)
  await expect(setUp(page).getByRole('button')).toHaveCount(2)
  await expect(setUp(page)).toContainText('ההורה שפתח את הבית')
  await toPart(page, 'בית')
  await expect(page.getByTestId('join-code')).toHaveCount(0)
})

test('the count on the tab is whole, also with letters twice as large', async ({ page, request }) => {
  const home = await makeHome(request)
  for (let i = 0; i < 12; i++) await finished(home, home.kids[0], `מטלה ${i}`)
  await page.setViewportSize({ width: 320, height: 640 })
  await open(page, home.owner)
  for (const size of ['100%', '200%']) {
    await page.addStyleTag({ content: `html { font-size: ${size} !important }` })
    const badge = page.locator('.tabs .badge')
    await expect(badge).toContainText('12')
    const { x, width } = (await badge.boundingBox())!
    expect(x, size).toBeGreaterThanOrEqual(0)
    expect(x + width, size).toBeLessThanOrEqual(320)
  }
})

test('nothing sticks out in any part, at 320px, also with letters twice as large', async ({ page, request }) => {
  const home = await makeHome(request, ['אביגיל-שושנה בת-ציון', 'איתי'])
  const [a, b] = home.kids
  const long = 'קיפול וסידור כל הכביסה של כל המשפחה'
  await home.give(99999, a)
  await finished(home, a, long, 9999, 9999)
  await finished(home, b, 'פינוי מדיח', 9999, 9999)
  await home.owner.rpc('approve_task', { p_task_id: await finished(home, a, 'הוצאת זבל') })
  await home.addTask({ name: 'פנויה', category: 'קיפולוסידורהכביסההגדולה', personalValue: 9999, groupValue: 9999 })
  await home.addPrize({ name: 'ערב משחקי קופסה עם כל המשפחה המורחבת', kind: 'family', price: 100000 })
  await home.addPrize({ name: 'גלידה', kind: 'personal', price: 30 })
  await (await home.member()).rpc('join_household', { p_code: home.joinCode, p_name: 'ק'.repeat(30) })
  await page.setViewportSize({ width: 320, height: 640 })
  for (const size of ['100%', '200%']) {
    await open(page, home.owner)
    await page.addStyleTag({ content: `html { font-size: ${size} }` })
    const check = async (where: string) => {
      const faults = await page.evaluate(() => ({
        out: [...document.querySelectorAll('main *')].filter(e => {
          const box = e.getBoundingClientRect()
          return !e.closest('.sr-only') && box.width > 0 && (box.left < -0.5 || box.right > innerWidth + 0.5 || e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0)
        }).map(e => `${e.className} ${e.textContent}`),
        small: [...document.querySelectorAll('main button, main summary, main input:not([type=checkbox]), main label.tick')].filter(e => {
          const box = e.getBoundingClientRect()
          return box.width > 0 && (box.width < 43.9 || box.height < 43.9)
        }).map(e => e.textContent),
        wide: document.documentElement.scrollWidth
      }))
      expect(faults, `${where} ${size}`).toEqual({ out: [], small: [], wide: 320 })
    }
    await check('approvals')
    for (const name of ['מטלות', 'פרסים', 'בית']) {
      await toPart(page, name)
      for (const summary of await page.locator('main summary:visible').all()) await summary.click()
      await check(name)
    }
    for (const name of ['מטלות', 'פרסים']) {
      await toPart(page, name)
      await openList(page, page.getByRole('button', { name: 'רשימה מוכנה' }))
      await expect(dialog(page)).toBeVisible()
      await check(`list of ${name}`)
      await dialog(page).getByRole('button', { name: 'חזרה' }).click()
    }
  }
})
