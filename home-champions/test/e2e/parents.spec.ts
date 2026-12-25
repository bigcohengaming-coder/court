import { readFileSync } from 'node:fs'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { enter, leave, makeHome, PASSWORD, signIn, toPart, unfold, type Person } from './home.ts'

const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const tab = (page: Page) => page.getByRole('link', { name: /הורים/ })
const pinField = (page: Page) => page.getByLabel('קוד סודי להורים')
const waiting = (page: Page) => region(page, 'מחכה לכם')

type Home = Awaited<ReturnType<typeof makeHome>>

async function open(page: Page, who: Person) {
  await signIn(page.context(), who)
  await page.goto('/?tab=parents')
  await expect(tab(page)).toBeVisible()
}

/** To one of the parts, and until its lists take taps. */
async function inPart(page: Page, name: string) {
  await toPart(page, name)
  await page.waitForTimeout(700)
}

/** Ends the unlocking, as ten minutes away would, without telling the phone. */
const expire = (home: Home, interval = '-1 second') =>
  home.sql(`update public.parent_sessions set expires_at = now() + $1::interval`, [interval])

async function unlock(page: Page, pin = '1234') {
  await pinField(page).fill(pin)
  await page.getByRole('button', { name: 'לפתוח' }).click()
}

/** A join request from someone new. */
async function ask(home: Home, name: string) {
  const [{ join_code }] = await home.sql('select join_code from public.households')
  await (await home.member()).rpc('join_household', { p_code: join_code, p_name: name })
}

test('PIN opens the area and it locks again', async ({ page, request }) => {
  const home = await makeHome(request)
  await home.owner.rpc('parent_lock')
  await open(page, home.owner)
  await expect(pinField(page)).toHaveAttribute('inputmode', 'numeric')
  await expect(pinField(page)).toHaveAttribute('autocomplete', 'off')
  await expect(waiting(page)).toHaveCount(0)

  await unlock(page, '0000')
  await expect(page.getByRole('alert')).toHaveText('הקוד הסודי לא נכון.')
  await unlock(page)
  await expect(waiting(page)).toBeVisible()
  await expect(pinField(page)).toHaveCount(0)

  await page.getByRole('button', { name: 'לנעול' }).click()
  await expect(pinField(page)).toBeVisible()
  await expect(waiting(page)).toHaveCount(0)

  // The unlocking running out locks by itself.
  await unlock(page)
  await expect(waiting(page)).toBeVisible()
  await expire(home, '3 seconds')
  await page.evaluate(() => dispatchEvent(new Event('focus')))
  await expect(pinField(page)).toBeVisible({ timeout: 6000 })
  await expect(waiting(page)).toBeHidden()

  for (let i = 0; i < 5; i++) {
    await unlock(page, '0000')
    await expect(pinField(page)).toHaveValue('')
  }
  await unlock(page)
  await expect(page.getByRole('alert')).toHaveText('יותר מדי ניסיונות. נסו שוב בעוד 5 דקות.')
})

test('a call that finds the area locked keeps what was typed', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner)
  await inPart(page, 'מטלות')
  await page.getByRole('button', { name: 'מטלה חדשה' }).click()
  await dialog(page).getByLabel('שם המטלה').fill('השקיית עציצים')
  await dialog(page).getByLabel('סוג').fill('גינה')
  await expire(home)
  await dialog(page).getByRole('button', { name: 'לשמור' }).click()
  await expect(pinField(page)).toBeVisible()
  await expect(dialog(page)).toBeHidden()
  await unlock(page)
  await expect(dialog(page).getByLabel('שם המטלה')).toHaveValue('השקיית עציצים')
  await dialog(page).getByRole('button', { name: 'לשמור' }).click()
  await expect(dialog(page)).toBeHidden()
  await expect(card(page, 'השקיית עציצים')).toBeVisible()
})

test('a child has no parents tab', async ({ page, request }) => {
  const home = await makeHome(request)
  await signIn(page.context(), home.kids[0])
  await page.goto('/?tab=parents')
  await expect(page.getByRole('navigation', { name: 'ניווט ראשי' })).toBeVisible()
  await expect(tab(page)).toHaveCount(0)
  await expect(pinField(page)).toHaveCount(0)
})

test('approvals gathers tasks, buyouts and prizes to give in one list', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay, mia] = home.kids
  const laundry = await home.addTask({ name: 'קיפול כביסה' })
  await noa.rpc('claim_task', { p_task_id: laundry })
  await noa.rpc('submit_task', { p_task_id: laundry })
  const room = await home.addTask({ name: 'סידור החדר' })
  await itay.rpc('claim_task', { p_task_id: room })
  await itay.rpc('submit_task', { p_task_id: room })
  await home.give(40, mia)
  for (const name of ['שטיפת כלים', 'הוצאת זבל']) {
    const id = await home.addTask({ name, buyoutPrice: 15 })
    await home.assign(id, mia)
    await mia.rpc('request_buyout', { p_task_id: id })
  }
  for (const name of ['משקה ריבר', 'יוגורט']) {
    const id = await home.addPrize({ name, kind: 'personal', price: 5 })
    await mia.rpc('buy_prize', { p_prize_id: id, p_request_id: crypto.randomUUID() })
  }
  await ask(home, 'תמר')
  await home.owner.rpc('parent_lock')

  await open(page, home.owner)
  // The badge shows with the area still locked.
  await expect(tab(page).locator('.badge')).toContainText('7')
  await unlock(page)
  await expect(waiting(page).getByRole('article')).toHaveCount(7)

  await card(page, 'בקשת הצטרפות: תמר').getByRole('button', { name: 'ילדה' }).click()
  await expect(waiting(page).getByRole('article')).toHaveCount(6)
  const [tamar] = await home.sql(`select role, gender, status from public.members where name = 'תמר'`)
  expect(tamar).toEqual({ role: 'child', gender: 'female', status: 'active' })

  await card(page, 'קיפול כביסה').getByRole('button', { name: 'לאשר' }).click()
  await expect(card(page, 'קיפול כביסה')).toHaveCount(0)
  const bar = page.locator('.undo-bar')
  await expect(bar).toContainText('אושר: קיפול כביסה')
  await bar.getByRole('button', { name: 'ביטול' }).click()
  await expect(bar).toHaveCount(0)
  const status = async (id: string) => (await home.sql('select status from public.tasks where id = $1', [id]))[0].status
  await expect.poll(() => status(laundry)).toBe('claimed')

  await card(page, 'סידור החדר').getByRole('button', { name: 'לדחות' }).click()
  await dialog(page).getByLabel('מה חסר? (לא חובה)').fill('נשארו גרביים')
  await dialog(page).getByRole('button', { name: 'להחזיר' }).click()
  await expect(dialog(page)).toBeHidden()
  await expect.poll(async () => (await home.sql('select note from public.tasks where id = $1', [room]))[0].note).toBe('נשארו גרביים')

  await card(page, 'שטיפת כלים').getByRole('button', { name: 'אני אעשה את זה' }).click()
  await card(page, 'שטיפת כלים').getByRole('button', { name: 'סיימתי' }).click()
  await expect(card(page, 'שטיפת כלים').getByText('לבקשת')).toHaveCount(0)
  await card(page, 'הוצאת זבל').getByRole('button', { name: 'לא הפעם' }).click()
  await expect(waiting(page).getByRole('article')).toHaveCount(2)

  await card(page, 'משקה ריבר').getByRole('button', { name: 'נתתי' }).click()
  await card(page, 'יוגורט').getByRole('button', { name: 'לבטל' }).click()
  await dialog(page).getByRole('button', { name: 'לבטל ולהחזיר' }).click()
  await expect(waiting(page)).toContainText('אין כרגע שום דבר שמחכה')
  await expect(tab(page).locator('.badge')).toHaveCount(0)
  const purchases = await home.sql(`select name, status from public.purchases order by name`)
  expect(purchases).toEqual([{ name: 'יוגורט', status: 'cancelled' }, { name: 'משקה ריבר', status: 'given' }])
})

test('an approval can be undone from the list of the approved', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  const task = await home.addTask({ name: 'קיפול כביסה' })
  await noa.rpc('claim_task', { p_task_id: task })
  await noa.rpc('submit_task', { p_task_id: task })
  await home.owner.rpc('approve_task', { p_task_id: task })
  await open(page, home.owner)
  // A list that has just appeared does not take taps for a moment.
  await page.waitForTimeout(700)
  await page.getByText('אושרו בשבוע האחרון (1)').click()
  await page.getByRole('button', { name: 'לבטל אישור: קיפול כביסה' }).click()
  await dialog(page).getByRole('button', { name: 'לבטל את האישור' }).click()
  await expect(page.getByText(/אושרו בשבוע/)).toHaveCount(0)
  expect((await home.sql('select sum(amount)::int as n from public.ledger'))[0].n).toBe(0)
})

test('a request from before, for a task the child took, can still be accepted or refused', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  const ids: string[] = []
  for (const name of ['קיפול כביסה', 'פינוי מדיח']) {
    const id = await home.addTask({ name, buyoutPrice: 20 })
    await noa.rpc('claim_task', { p_task_id: id })
    await home.sql(`update public.tasks set status = 'buyout_requested' where id = $1`, [id])
    ids.push(id)
  }
  await home.give(20, noa)
  await open(page, home.owner)
  const request_ = (name: string) => page.getByRole('article').filter({ hasText: name })
  await request_('קיפול כביסה').getByRole('button', { name: 'אני אעשה את זה' }).click()
  await expect(request_('קיפול כביסה').getByRole('button', { name: 'אני אעשה את זה' })).toHaveCount(0)
  await page.waitForTimeout(700)
  await request_('פינוי מדיח').getByRole('button', { name: 'לא הפעם' }).click()
  await expect(request_('פינוי מדיח')).toHaveCount(0)
  const rows = await home.sql('select id, status from public.tasks')
  expect(Object.fromEntries(rows.map(r => [r.id, r.status]))).toEqual({ [ids[0]]: 'with_parent', [ids[1]]: 'claimed' })
})

test('add and edit a chore', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner)
  await inPart(page, 'מטלות')
  const chores = region(page, 'מטלות')
  await chores.getByRole('button', { name: 'מטלה חדשה' }).click()
  await dialog(page).getByRole('button', { name: 'לשמור' }).click()
  await expect(dialog(page).getByLabel('שם המטלה')).toHaveAccessibleDescription('איך קוראים למטלה?')

  await dialog(page).getByLabel('שם המטלה').fill('האכלת הכלב')
  await dialog(page).getByRole('button', { name: '🐶' }).click()
  await dialog(page).getByLabel('סוג').fill('חיות')
  const price = dialog(page).getByLabel('מחיר שההורה יעשה')
  await expect(price).toHaveValue('20')
  await expect(price).toHaveAccessibleDescription('רק למטלות שהורה מקצה לילד')
  await dialog(page).getByLabel('שווי אישי').fill('7')
  await expect(price).toHaveValue('14')
  await price.fill('30')
  await dialog(page).getByLabel('שווי אישי').fill('8')
  await expect(price).toHaveValue('30')
  await dialog(page).getByRole('button', { name: 'בימים קבועים' }).click()
  await dialog(page).getByRole('button', { name: 'לשמור' }).click()
  await expect(dialog(page)).toContainText('בוחרים לפחות יום אחד.')
  await dialog(page).getByRole('button', { name: 'יום שלישי' }).click()
  await dialog(page).getByRole('button', { name: 'יום ראשון' }).click()
  await dialog(page).getByRole('button', { name: 'לשמור' }).click()
  await expect(dialog(page)).toBeHidden()
  await expect(card(page, 'האכלת הכלב')).toContainText('בימים א, ג')

  await unfold(card(page, 'האכלת הכלב'))
  await card(page, 'האכלת הכלב').getByRole('button', { name: 'עריכה' }).click()
  await expect(dialog(page)).toContainText('גם על המטלה שבלוח אם היא עוד פנויה')
  await expect(dialog(page)).toContainText('מטלה שכבר נלקחה נשארת כמו שהייתה')
  await expect(price).toHaveValue('30')
  await expect(dialog(page).getByRole('button', { name: '🐶' })).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog(page).getByRole('button', { name: 'חיות' })).toBeVisible()
  await dialog(page).getByRole('button', { name: 'כל יום' }).click()
  await dialog(page).getByLabel('או אימוג\'י אחר').fill('🦴')
  await dialog(page).getByRole('button', { name: 'לשמור' }).click()
  await expect(card(page, 'האכלת הכלב')).toContainText('כל יום')
  const rows = await home.sql(`select icon, category, personal_value, buyout_price, recurrence from public.chores`)
  expect(rows).toEqual([{ icon: '🦴', category: 'חיות', personal_value: 8, buyout_price: 30, recurrence: 'daily' }])

  // It is due today now, so it can be given to a child.
  await card(page, 'האכלת הכלב').getByRole('button', { name: 'להקצות' }).click()
  await dialog(page).getByRole('button', { name: 'מיה' }).click()
  await dialog(page).getByRole('button', { name: 'להקצות' }).click()
  await expect(dialog(page)).toBeHidden()
  await expect(card(page, 'האכלת הכלב')).toContainText('אצל מיה')
  const [t] = await home.sql(`select status, assignee_id, assigned_by_parent from public.tasks`)
  expect(t).toEqual({ status: 'claimed', assignee_id: home.kids[2].memberId, assigned_by_parent: true })

  await card(page, 'האכלת הכלב').getByRole('button', { name: 'להסיר' }).click()
  await dialog(page).getByRole('button', { name: 'להסיר' }).click()
  // Mia still has the task.
  await expect(card(page, 'האכלת הכלב')).toContainText('הוסרה מהרשימה · אצל מיה')
  await expect(card(page, 'האכלת הכלב').getByRole('button', { name: 'עריכה' })).toHaveCount(0)
})

test('a claimed task can move to another child or back to the board', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay] = home.kids
  const id = await home.addTask({ name: 'קיפול כביסה' })
  await noa.rpc('claim_task', { p_task_id: id })
  await open(page, home.owner)
  await inPart(page, 'מטלות')
  const chore = card(page, 'קיפול כביסה')
  const task = async () => (await home.sql('select status, assignee_id from public.tasks'))[0]
  await expect(chore).toContainText('אצל נועה')
  await unfold(chore)

  await chore.getByRole('button', { name: 'להקצות' }).click()
  await expect(dialog(page)).toContainText('המטלה עכשיו אצל נועה')
  await expect(dialog(page).getByRole('button', { name: 'נועה' })).toHaveCount(0)
  const confirm = dialog(page).getByRole('button', { name: 'להקצות' })
  await expect(confirm).toBeDisabled()
  await dialog(page).getByRole('button', { name: 'איתי' }).click()
  // Choosing is not yet assigning.
  await page.waitForTimeout(300)
  expect(await task()).toEqual({ status: 'claimed', assignee_id: noa.memberId })
  await confirm.click()
  await expect(dialog(page)).toBeHidden()
  await expect(chore).toContainText('אצל איתי')
  expect(await task()).toEqual({ status: 'claimed', assignee_id: itay.memberId })

  await chore.getByRole('button', { name: 'להחזיר ללוח' }).click()
  await expect(dialog(page)).toContainText('המטבעות לא משתנים')
  await dialog(page).getByRole('button', { name: 'להחזיר ללוח' }).click()
  await expect(dialog(page)).toBeHidden()
  await expect(chore).toContainText('פנויה בלוח')
  await expect(chore.getByRole('button', { name: 'להחזיר ללוח' })).toHaveCount(0)
  expect(await task()).toEqual({ status: 'open', assignee_id: null })
})

test('a claimed task whose chore was removed can still be taken back', async ({ page, request }) => {
  const home = await makeHome(request)
  const id = await home.addTask({ name: 'קיפול כביסה' })
  await home.kids[0].rpc('claim_task', { p_task_id: id })
  await home.owner.rpc('archive_chore', { p_id: (await home.sql('select id from public.chores'))[0].id })
  await open(page, home.owner)
  await inPart(page, 'מטלות')
  await unfold(card(page, 'קיפול כביסה'))
  await card(page, 'קיפול כביסה').getByRole('button', { name: 'להחזיר ללוח' }).click()
  await expect(dialog(page)).toContainText('היא תתבטל')
  await dialog(page).getByRole('button', { name: 'להחזיר ללוח' }).click()
  await expect(card(page, 'קיפול כביסה')).toHaveCount(0)
  expect(await home.sql('select status from public.tasks')).toEqual([{ status: 'cancelled' }])
})

test('a parent closes a family vote that is stuck', async ({ page, request }) => {
  const home = await makeHome(request)
  await home.give(200)
  const prize = await home.addPrize({ name: 'ערב פיצה', kind: 'family', price: 100 })
  await home.kids[0].rpc('propose_prize', { p_prize_id: prize, p_request_id: crypto.randomUUID() })
  await open(page, home.owner)
  // It waits for the children, not for the parent.
  await expect(tab(page).locator('.badge')).toHaveCount(0)
  await page.waitForTimeout(700)
  await waiting(page).getByText('בהצבעה אצל הילדים').click()
  await waiting(page).getByRole('button', { name: 'לבטל הצעה: ערב פיצה' }).click()
  await expect(dialog(page)).toContainText('לא ירדו מטבעות')
  await dialog(page).getByRole('button', { name: 'לבטל את ההצעה' }).click()
  await expect(waiting(page).getByText('בהצבעה אצל הילדים')).toHaveCount(0)
  expect(await home.sql('select status from public.purchases')).toEqual([{ status: 'cancelled' }])
  expect(await home.sql(`select 1 from public.ledger where kind <> 'earn'`)).toEqual([])
})

test('add and edit a prize', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner)
  await inPart(page, 'פרסים')
  await region(page, 'פרסים').getByRole('button', { name: 'פרס חדש' }).click()
  await dialog(page).getByLabel('שם הפרס').fill('ערב גלידה')
  await dialog(page).getByRole('button', { name: '🍦' }).click()
  await dialog(page).getByRole('button', { name: 'משפחתי' }).click()
  await dialog(page).getByLabel('מחיר').fill('90')
  await dialog(page).getByRole('button', { name: 'לשמור' }).click()
  await expect(card(page, 'ערב גלידה')).toContainText('90 💎')

  await unfold(card(page, 'ערב גלידה'))
  await card(page, 'ערב גלידה').getByRole('button', { name: 'עריכה' }).click()
  await expect(dialog(page).getByRole('button', { name: 'משפחתי' })).toHaveCount(0)
  await dialog(page).getByLabel('מחיר').fill('120')
  await dialog(page).getByRole('button', { name: 'לשמור' }).click()
  await expect(card(page, 'ערב גלידה')).toContainText('120 💎')

  await card(page, 'ערב גלידה').getByRole('button', { name: 'להסיר' }).click()
  await dialog(page).getByRole('button', { name: 'להסיר' }).click()
  await expect(card(page, 'ערב גלידה')).toHaveCount(0)
})

test('another parent sees who is in the home, and manages only passwords', async ({ page, request }) => {
  const home = await makeHome(request)
  const dad = await home.admit(await home.member('dad'), 'אבא', 'parent')
  await dad.rpc('parent_unlock', { p_pin: '1234' })
  await home.owner.rpc('remove_member', { p_member_id: home.kids[2].memberId })
  await ask(home, 'תמר')
  await open(page, dad)
  await inPart(page, 'בית')
  const members = region(page, 'בני הבית')
  await expect(members.getByRole('article')).toHaveCount(4)
  await expect(card(page, 'אמא')).toContainText('mom')
  await expect(card(page, 'אבא')).toContainText('dad')
  await expect(card(page, 'נועה')).toContainText('ילדה')
  for (const name of ['אמא', 'אבא', 'נועה', 'איתי']) await unfold(card(page, name))
  // One button on each, and nothing under the list.
  await expect(members.getByRole('button')).toHaveText(Array(4).fill('סיסמה חדשה'))
  await expect(members.getByTestId('join-code')).toHaveCount(0)
  await expect(members.getByText('הוסרו מהבית')).toHaveCount(0)
  await expect(card(page, 'בקשת הצטרפות: תמר')).toHaveCount(0)
})

const NEW = 'other-password-1'

/** On a phone where nobody is signed in. */
async function tryToEnter(page: Page, username: string, password: string) {
  await page.goto('/')
  await page.getByRole('button', { name: 'כבר יש לי משתמש' }).click()
  await enter(page, username, password)
}

/** Another phone, on which that user is signed in. */
async function otherPhone(browser: Browser, username: string) {
  const phone = await (await browser.newContext()).newPage()
  await phone.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { get: () => true }) })
  await tryToEnter(phone, username, PASSWORD)
  await expect(phone.getByRole('heading', { name: /שלום/ })).toBeVisible()
  return phone
}
const backTo = (phone: Page) => phone.evaluate(() => dispatchEvent(new Event('focus')))

test('any parent sets a new password, and only it works from then on', async ({ page, request, browser }) => {
  const home = await makeHome(request, [])
  await home.admit(await home.member('noa', PASSWORD), 'נועה')
  const phone = await otherPhone(browser, 'noa')
  const dad = await home.admit(await home.member('dad', PASSWORD), 'אבא', 'parent')
  await dad.rpc('parent_unlock', { p_pin: '1234' })
  await open(page, dad)
  await inPart(page, 'בית')
  await unfold(card(page, 'נועה'))
  await card(page, 'נועה').getByRole('button', { name: 'סיסמה חדשה' }).click()
  await expect(dialog(page)).toContainText('שם המשתמש: noa')
  await expect(dialog(page)).toContainText('למסור')
  await expect(dialog(page)).toContainText('בכל טלפון')
  const password = dialog(page).getByLabel('סיסמה')
  await expect(password).toHaveAttribute('autocomplete', 'new-password')
  const save = dialog(page).getByRole('button', { name: 'להחליף סיסמה' })
  await password.fill('short')
  await save.click()
  await expect(password).toHaveAccessibleDescription(/לפחות 8 תווים\.$/)
  await password.fill(NEW)
  await dialog(page).getByRole('button', { name: 'להציג את הסיסמה' }).click()
  await save.click()
  await expect(dialog(page).getByRole('status').filter({ hasText: 'הסיסמה הוחלפה' })).toBeVisible()
  // It is not kept on the screen, nor for the next time.
  await expect(dialog(page).getByLabel('סיסמה')).toHaveCount(0)
  await dialog(page).getByRole('button', { name: 'סגירה' }).click()
  await expect(dialog(page)).toBeHidden()
  await card(page, 'נועה').getByRole('button', { name: 'סיסמה חדשה' }).click()
  await expect(password).toHaveValue('')

  // The phone that was signed in is signed out, and takes only the new one.
  await backTo(phone)
  await phone.getByRole('button', { name: 'כבר יש לי משתמש' }).click()
  await enter(phone, 'noa', PASSWORD)
  await expect(phone.getByRole('alert')).toHaveText('שם המשתמש או הסיסמה לא נכונים.')
  await enter(phone, 'noa', NEW)
  await expect(phone.getByRole('heading', { name: /שלום/ })).toContainText('נועה')
  await phone.context().close()
})

test('a parent sets a new password for themselves, and stays signed in on this phone only', async ({ page, request, browser }) => {
  const home = await makeHome(request, [])
  const dad = await home.admit(await home.member('dad', PASSWORD), 'אבא', 'parent')
  const phone = await otherPhone(browser, 'dad')
  await dad.rpc('parent_unlock', { p_pin: '1234' })
  await open(page, dad)
  await inPart(page, 'בית')
  await unfold(card(page, 'אבא'))
  await card(page, 'אבא').getByRole('button', { name: 'סיסמה חדשה' }).click()
  await expect(dialog(page)).not.toContainText('למסור')
  await expect(dialog(page)).toContainText('בכל טלפון')
  await dialog(page).getByLabel('סיסמה').fill(NEW)
  await dialog(page).getByRole('button', { name: 'להחליף סיסמה' }).click()
  await expect(dialog(page)).toContainText('הסיסמה הוחלפה')
  await dialog(page).getByRole('button', { name: 'סגירה' }).click()
  await expect(card(page, 'אבא')).toBeVisible()
  // The area opens as before, with what the server says.
  await card(page, 'אבא').getByRole('button', { name: 'סיסמה חדשה' }).click()
  await dialog(page).getByLabel('סיסמה').fill(PASSWORD)
  await dialog(page).getByRole('button', { name: 'להחליף סיסמה' }).click()
  await expect(dialog(page)).toContainText('הסיסמה הוחלפה')
  await backTo(phone)
  await expect(phone.getByRole('button', { name: 'כבר יש לי משתמש' })).toBeVisible()
  await phone.context().close()
})

test('a parent whose own new password was set, but not signed in with, signs in with it', async ({ page, request }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { get: () => true }) })
  const home = await makeHome(request, [])
  const dad = await home.admit(await home.member('dad', PASSWORD), 'אבא', 'parent')
  await dad.rpc('parent_unlock', { p_pin: '1234' })
  await open(page, dad)
  await inPart(page, 'בית')
  await page.route('**/functions/v1/account', route =>
    route.request().postDataJSON().action === 'sign_in' ? route.abort('internetdisconnected') : route.fallback())
  await unfold(card(page, 'אבא'))
  await card(page, 'אבא').getByRole('button', { name: 'סיסמה חדשה' }).click()
  await dialog(page).getByLabel('סיסמה').fill(NEW)
  await dialog(page).getByRole('button', { name: 'להחליף סיסמה' }).click()
  // Here the session ends at once, and the screen with it; the new password is then what is asked for.
  await page.getByRole('button', { name: 'כבר יש לי משתמש' }).click()
  await expect(page.getByText('אין חיבור לאינטרנט')).toHaveCount(0)
  await page.unroute('**/functions/v1/account')
  await enter(page, 'dad', NEW)
  await expect(tab(page)).toBeVisible()
})

test('a password that the server finds weak is said once, at the field', async ({ page, request }) => {
  const home = await makeHome(request, ['נועה'])
  await open(page, home.owner)
  await inPart(page, 'בית')
  await page.route('**/functions/v1/account', route => route.fulfill({ json: { error: 'weak_password' } }))
  await unfold(card(page, 'נועה'))
  await card(page, 'נועה').getByRole('button', { name: 'סיסמה חדשה' }).click()
  await dialog(page).getByLabel('סיסמה').fill(NEW)
  await dialog(page).getByRole('button', { name: 'להחליף סיסמה' }).click()
  await expect(dialog(page).getByLabel('סיסמה')).toHaveAccessibleDescription(/הסיסמה חלשה מדי/)
  // Now, not once a toast has gone.
  expect(await page.getByText('הסיסמה חלשה מדי').count()).toBe(1)
})

test('a new password in a locked area asks for the PIN, and then goes on', async ({ page, request }) => {
  const home = await makeHome(request, [])
  await home.admit(await home.member('noa', PASSWORD), 'נועה')
  await open(page, home.owner)
  await inPart(page, 'בית')
  await unfold(card(page, 'נועה'))
  await card(page, 'נועה').getByRole('button', { name: 'סיסמה חדשה' }).click()
  await dialog(page).getByLabel('סיסמה').fill(NEW)
  await expire(home)
  await dialog(page).getByRole('button', { name: 'להחליף סיסמה' }).click()
  await expect(page.getByText('אזור ההורים ננעל. צריך להזין שוב את הקוד.').first()).toBeVisible()
  await expect(pinField(page)).toBeVisible()
  await expect(dialog(page)).toBeHidden()
  await unlock(page)
  await expect(dialog(page).getByLabel('סיסמה')).toHaveValue(NEW)
  await expect(dialog(page).getByRole('alert')).toHaveCount(0)
  await dialog(page).getByRole('button', { name: 'להחליף סיסמה' }).click()
  await expect(dialog(page)).toContainText('הסיסמה הוחלפה')
})

for (const role of ['child', 'parent'] as const) {
  test(`a ${role} signs out from the board, after a question`, async ({ page, request }) => {
    const home = await makeHome(request, [])
    await home.admit(await home.member('noa', PASSWORD), 'נועה', role)
    await page.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { get: () => true }) })
    await tryToEnter(page, 'noa', PASSWORD)
    const mine = region(page, 'המשתמש שלי')
    await expect(mine).toContainText('noa')
    await mine.getByRole('button', { name: 'התנתקות' }).click()
    await expect(dialog(page)).toContainText('שם המשתמש')
    await expect(dialog(page)).toContainText('הסיסמה')
    // A parent needs nobody else for a new one.
    await expect(dialog(page)).toContainText(role === 'child' ? 'מבקשים מאחד ההורים' : 'בני הבית')
    if (role === 'parent') await expect(dialog(page)).not.toContainText('מאחד ההורים')
    await dialog(page).getByRole('button', { name: 'חזרה' }).click()
    await expect(dialog(page)).toBeHidden()
    await expect(mine).toBeVisible()
    await leave(page)
    await expect(page.getByRole('button', { name: 'יצירת משתמש חדש' })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('button', { name: 'יצירת משתמש חדש' })).toBeVisible()
  })
}

test('members: gender, role, removal and the join code', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner)
  await inPart(page, 'בית')
  const members = region(page, 'בני הבית')
  const noa = card(page, 'נועה')
  const member = async (name: string) =>
    (await home.sql('select role, gender, status from public.members where name = $1', [name]))[0]
  for (const name of ['אמא', 'נועה', 'מיה']) await unfold(card(page, name))
  await expect(noa.getByRole('button', { name: 'ילדה' })).toHaveAttribute('aria-pressed', 'true')
  await expect(card(page, 'אמא').getByRole('button')).toHaveText(['סיסמה חדשה'])

  await noa.getByRole('button', { name: 'ילד', exact: true }).click()
  await expect(noa.getByRole('button', { name: 'ילד', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(await member('נועה')).toMatchObject({ role: 'child', gender: 'male' })

  await noa.getByRole('button', { name: 'הורה' }).click()
  await expect(dialog(page)).toContainText('גישה לאזור ההורים')
  await dialog(page).getByRole('button', { name: 'לשנות' }).click()
  await expect(noa.getByRole('button', { name: 'הורה' })).toHaveAttribute('aria-pressed', 'true')
  expect(await member('נועה')).toMatchObject({ role: 'parent', gender: null })

  await card(page, 'מיה').getByRole('button', { name: 'להסיר' }).click()
  await dialog(page).getByRole('button', { name: 'להסיר' }).click()
  await expect(card(page, 'מיה')).toHaveCount(0)
  expect(await member('מיה')).toMatchObject({ status: 'removed' })

  const code = members.getByTestId('join-code')
  const before = (await code.textContent())!
  await members.getByRole('button', { name: 'להחליף קוד' }).click()
  await dialog(page).getByRole('button', { name: 'להחליף' }).click()
  await expect(code).not.toHaveText(before)
})

test('settings: home name, reminder times and a new PIN', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner)
  await inPart(page, 'בית')
  await unfold(card(page, 'פרטים ותזכורות'))
  await unfold(card(page, 'הקוד הסודי'))
  const settings = region(page, 'הגדרות')
  await settings.getByLabel('שם הבית').fill('הבית של כהן')
  await settings.getByLabel('תזכורת על מטלות פנויות').fill('15:30')
  await settings.getByLabel('תזכורת על מטלה שלא הסתיימה').fill('19:45')
  await settings.getByRole('button', { name: 'לשמור' }).click()
  await expect(settings).toContainText('נשמר.')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('הבית של כהן')
  const [h] = await home.sql(`select remind_open_at, remind_mine_at from public.households`)
  expect(h).toEqual({ remind_open_at: '15:30:00', remind_mine_at: '19:45:00' })

  const pin = settings.getByLabel('קוד סודי חדש'), again = settings.getByLabel('שוב את הקוד החדש')
  await pin.fill('5678')
  await again.fill('5679')
  await settings.getByRole('button', { name: 'להחליף קוד סודי' }).click()
  await expect(again).toHaveAccessibleDescription('שני הקודים לא זהים.')
  await again.fill('5678')
  await settings.getByRole('button', { name: 'להחליף קוד סודי' }).click()
  await expect(settings).toContainText('הקוד הוחלף.')
  await expect(pin).toHaveValue('')
  await page.getByRole('button', { name: 'לנעול' }).click()
  await unlock(page, '5678')
  await expect(waiting(page)).toBeVisible()
})

async function backupHome(request: Parameters<typeof makeHome>[0]) {
  const home = await makeHome(request)
  const task = await home.addTask({ name: 'קיפול כביסה' })
  await home.kids[0].rpc('claim_task', { p_task_id: task })
  await home.addPrize({ name: 'משקה ריבר', kind: 'personal', price: 5 })
  await home.give(12, home.kids[0])
  return home
}

function checkBackup(text: string) {
  const backup = JSON.parse(text)
  for (const key of ['chores', 'prizes', 'tasks', 'ledger']) expect(backup[key], key).toHaveLength(1)
  expect(text).not.toContain('pin_hash')
}

const NAME = /^champions-backup-\d{4}-\d{2}-\d{2}\.json$/

test('the backup downloads as a JSON file', async ({ page, request }) => {
  const home = await backupHome(request)
  await open(page, home.owner)
  await inPart(page, 'בית')
  await unfold(card(page, 'גיבוי'))
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'להוריד גיבוי' }).click()
  ])
  expect(download.suggestedFilename()).toMatch(NAME)
  checkBackup(readFileSync(await download.path(), 'utf8'))
})

test('on an installed iPhone the backup is shared as a file, on a second tap if need be', async ({ page, request }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' })
    Object.defineProperty(navigator, 'standalone', { get: () => true })
    navigator.canShare = () => true
    let tries = 0
    navigator.share = async data => {
      // The first is refused, as Safari does when the tap is too long past.
      if (++tries === 1) throw new DOMException('late', 'NotAllowedError')
      const [file] = data!.files!
      ;(window as any).shared = { name: file.name, text: await file.text() }
    }
  })
  const home = await backupHome(request)
  await open(page, home.owner)
  await inPart(page, 'בית')
  await unfold(card(page, 'גיבוי'))
  await page.getByRole('button', { name: 'להוריד גיבוי' }).click()
  await page.getByRole('button', { name: 'לשמור את הקובץ' }).click()
  await expect.poll(() => page.evaluate(() => (window as any).shared?.name ?? '')).toMatch(NAME)
  checkBackup(await page.evaluate(() => (window as any).shared.text))
})

test('at 320px the parents area and its dialogs fit, with targets of 44px', async ({ page, request }) => {
  const home = await makeHome(request, ['אביגיל-שושנה בת-ציון', 'איתי', 'מיה'])
  const [a] = home.kids
  const long = { category: 'קיפולוסידורהכביסההגדולה', personalValue: 9999, groupValue: 9999, buyoutPrice: 9999 }
  const name = 'קיפול וסידור כל הכביסה של כל המשפחה'
  const task = await home.addTask({ ...long, name })
  await a.rpc('claim_task', { p_task_id: task })
  await a.rpc('submit_task', { p_task_id: task })
  await home.addTask({ ...long, name: 'פנויה' })
  await home.addPrize({ name: 'ערב משחקי קופסה עם כל המשפחה המורחבת', kind: 'family', price: 100000 })
  await ask(home, 'ק'.repeat(30))
  const claimed = await home.addTask({ ...long, name: 'אצל ילדה' })
  await a.rpc('claim_task', { p_task_id: claimed })
  await home.sql('update public.accounts set username = $1 where user_id = $2', ['w'.repeat(20), a.userId])
  // Someone who was removed, and asks to join under the same name.
  const longest = 'שושנה-אביגיל בת-ציון הגדולה'
  await home.sql('update public.members set name = $1 where id = $2', [longest, home.kids[2].memberId])
  await home.owner.rpc('remove_member', { p_member_id: home.kids[2].memberId })
  await ask(home, longest)
  await home.give(200000)
  const [prize] = await home.sql('select id from public.prizes')
  await a.rpc('propose_prize', { p_prize_id: prize.id, p_request_id: crypto.randomUUID() })
  await page.setViewportSize({ width: 320, height: 640 })
  await open(page, home.owner)

  const faults = () => page.evaluate(() => ({
    wide: Math.max(0, document.documentElement.scrollWidth - innerWidth),
    // A tick is pressed anywhere on its line.
    small: [...document.querySelectorAll('button, a, summary, input:not(.tick input), label.tick')]
      .map(e => ({ text: e.textContent || e.outerHTML, box: e.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && (box.width < 43.9 || box.height < 43.9))
      .map(({ text, box }) => `${text} ${box.width}x${box.height}`),
    cut: [...document.querySelectorAll('dialog[open]')].filter(d => d.scrollWidth > d.clientWidth).length
  }))
  const fine = { wide: 0, small: [], cut: 0 }
  await page.waitForTimeout(700)
  await page.getByText('בהצבעה אצל הילדים').click()
  await expect(card(page, `בקשת הצטרפות: ${longest}`).getByRole('note')).toBeVisible()
  expect(await faults()).toEqual(fine)

  await inPart(page, 'בית')
  await page.getByText('הוסרו מהבית').click()
  await unfold(card(page, 'אביגיל-שושנה בת-ציון'))
  expect(await faults()).toEqual(fine)
  await inPart(page, 'מטלות')
  for (const name of ['פנויה', 'אצל ילדה']) await unfold(card(page, name))
  expect(await faults()).toEqual(fine)
  await page.getByRole('button', { name: 'מטלה חדשה' }).click()
  await dialog(page).getByRole('button', { name: 'בימים קבועים' }).click()
  expect(await faults()).toEqual(fine)
  await dialog(page).getByRole('button', { name: 'חזרה' }).click()
  await card(page, 'פנויה').getByRole('button', { name: 'להקצות' }).click()
  expect(await faults()).toEqual(fine)
  await dialog(page).getByRole('button', { name: 'חזרה' }).click()
  for (const button of ['להקצות', 'להחזיר ללוח']) {
    await card(page, 'אצל ילדה').getByRole('button', { name: button }).click()
    expect(await faults()).toEqual(fine)
    await dialog(page).getByRole('button', { name: 'חזרה' }).click()
  }
  await inPart(page, 'פרסים')
  await region(page, 'פרסים').getByRole('button', { name: 'פרס חדש' }).click()
  expect(await faults()).toEqual(fine)
  await dialog(page).getByRole('button', { name: 'חזרה' }).click()
  await inPart(page, 'בית')
  await card(page, 'אביגיל-שושנה בת-ציון').getByRole('button', { name: 'סיסמה חדשה' }).click()
  expect(await faults()).toEqual(fine)
})

/** The phone's clock is off by this much. */
const skew = (page: Page, ms: number) => page.addInitScript(ms => {
  const Real = Date
  window.Date = class extends Real {
    constructor(...args: unknown[]) { super(...(args.length ? args : [Real.now() + ms]) as [number]) }
    static now() { return Real.now() + ms }
  } as DateConstructor
}, ms)

for (const [which, ms] of [['ahead', 3_600_000], ['behind', -3_600_000]] as const) {
  test(`a phone clock an hour ${which} does not change how long the area stays open`, async ({ page, request }) => {
    await skew(page, ms)
    const home = await makeHome(request)
    await open(page, home.owner)
    await expect(waiting(page)).toBeVisible()
    await expect(pinField(page)).toHaveCount(0)
    await expire(home, '3 seconds')
    await page.evaluate(() => dispatchEvent(new Event('focus')))
    await expect(pinField(page)).toBeVisible({ timeout: 6000 })
  })
}

test('settings are checked field by field', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner)
  await inPart(page, 'בית')
  await unfold(card(page, 'פרטים ותזכורות'))
  const settings = region(page, 'הגדרות')
  const name = settings.getByLabel('שם הבית')
  const free = settings.getByLabel('תזכורת על מטלות פנויות')
  const mine = settings.getByLabel('תזכורת על מטלה שלא הסתיימה')
  await name.fill('   ')
  await free.fill('')
  await mine.fill('')
  await settings.getByRole('button', { name: 'לשמור' }).click()
  await expect(name).toHaveAccessibleDescription('איך נקרא לבית?')
  await expect(free).toHaveAccessibleDescription('צריך לבחור שעה.')
  await expect(mine).toHaveAccessibleDescription('צריך לבחור שעה.')
  await expect(settings).not.toContainText('נשמר.')
  await expect(page.locator('#app > [role=status]')).toBeEmpty()

  await name.fill('הבית')
  await free.fill('15:00')
  await mine.fill('19:00')
  await settings.getByRole('button', { name: 'לשמור' }).click()
  await expect(settings).toContainText('נשמר.')
  await expect(name).not.toHaveAttribute('aria-invalid', 'true')
})

test('a cleared buyout price is said, not silently replaced', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner)
  await inPart(page, 'מטלות')
  await page.getByRole('button', { name: 'מטלה חדשה' }).click()
  await dialog(page).getByLabel('שם המטלה').fill('כביסה')
  await dialog(page).getByLabel('סוג', { exact: true }).fill('כביסה')
  const price = dialog(page).getByLabel('מחיר שההורה יעשה')
  await price.fill('')
  await price.press('Enter')
  await expect(price).toHaveAccessibleDescription(/מספר שלם, מ-1 עד 10,000\.$/)
  expect(await home.sql('select 1 from public.chores')).toHaveLength(0)
})

for (const [button, expected] of [
  ['ילד', { role: 'child', gender: 'male', status: 'active' }],
  ['הורה', { role: 'parent', gender: null, status: 'active' }],
  ['לדחות', { role: null, gender: null, status: 'rejected' }]
] as const) {
  test(`a join request answered with ״${button}״`, async ({ page, request }) => {
    const home = await makeHome(request)
    await ask(home, 'דניאל')
    await open(page, home.owner)
    await card(page, 'בקשת הצטרפות: דניאל').getByRole('button', { name: button, exact: true }).click()
    await expect(card(page, 'בקשת הצטרפות: דניאל')).toHaveCount(0)
    expect(await home.sql(`select role, gender, status from public.members where name = 'דניאל'`)).toEqual([expected])
  })
}
