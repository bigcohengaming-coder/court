import { expect, test, type Page } from '@playwright/test'
import { makeHome, phoneOf, signIn, type Person } from './home.ts'

const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true })
const balances = (page: Page) => region(page, 'היתרות')
const dialog = (page: Page) => page.getByRole('dialog')

async function open(page: Page, who: Person, tab = 'board') {
  await signIn(page.context(), who)
  await page.goto(`/?tab=${tab}`)
  await expect(page.getByRole('navigation', { name: 'ניווט ראשי' })).toBeVisible()
}

/** Counts the coin pops from the next page load on. Returns a reader of the count. */
async function countPops(page: Page) {
  await page.addInitScript(() => {
    ;(window as any).pops = 0
    addEventListener('animationstart', e => { if ((e as AnimationEvent).animationName === 'pop') (window as any).pops++ }, true)
  })
  return () => page.evaluate(() => (window as any).pops as number)
}

test('take, finish and get paid', async ({ page, request }) => {
  const pops = await countPops(page)
  const home = await makeHome(request)
  const task = await home.addTask({ name: 'קיפול כביסה' })
  await home.give(3, home.kids[0])
  await open(page, home.kids[0])
  await expect(page.getByRole('heading', { name: 'שלום, נועה' })).toBeVisible()
  await expect(balances(page)).toContainText('3 🪙')
  expect(await pops()).toBe(0)

  await region(page, 'הלוח').getByRole('button', { name: 'אני על זה!' }).click()
  const mine = region(page, 'המטלות שלי')
  await mine.getByRole('button', { name: 'בוצע!' }).click()
  await expect(mine).toContainText('מחכה לאישור הורה')

  await home.owner.rpc('approve_task', { p_task_id: task })
  await expect(balances(page)).toContainText('13 🪙', { timeout: 5000 })
  await expect(balances(page)).toContainText('5 💎')
  await expect.poll(pops).toBeGreaterThan(0)

  const done = page.getByText('מה שהושלם בשבוע האחרון (1)')
  await expect(card(page, 'קיפול כביסה')).toBeHidden()
  await done.click()
  await expect(page.locator('details')).toContainText('קיפול כביסה')
})

/** What the board shows as taken. */
const taken = (page: Page) => region(page, 'הלוח').getByRole('list', { name: 'מטלות שכבר נלקחו' }).getByRole('listitem')
const free = (page: Page, name: string) => region(page, 'הלוח').getByRole('article', { name, exact: true })
const house = (page: Page) => region(page, 'מה קורה בבית')

test('a task stays on the board with the name of who took it, until it is done', async ({ page, request, browser }) => {
  const home = await makeHome(request)
  const task = await home.addTask({ name: 'פינוי מדיח' })
  await open(page, home.kids[0])
  const other = await phoneOf(browser, home.kids[1])
  await other.goto('/')
  const parent = await phoneOf(browser, home.owner)
  await parent.goto('/')
  for (const phone of [other, parent]) await expect(free(phone, 'פינוי מדיח')).toBeVisible()

  await card(page, 'פינוי מדיח').getByRole('button', { name: 'אני על זה!' }).click()
  for (const phone of [other, parent]) {
    await expect(taken(phone)).toHaveText(/פינוי מדיח.*נועה/)
    await expect(taken(phone).locator('.avatar')).toBeVisible()
    await expect(region(phone, 'הלוח').getByRole('button')).toHaveCount(0)
    await expect(region(phone, 'הלוח').getByRole('article')).toHaveCount(0)
    await expect(region(phone, 'הלוח')).toContainText('אין מטלות פנויות כרגע')
    await expect(region(phone, 'הלוח').getByRole('heading', { level: 3 })).toHaveCount(0)
    // Not told twice.
    for (const title of ['מה קורה בבית', 'מה קורה עכשיו']) await expect(region(phone, title)).toHaveCount(0)
  }
  // Whoever has it sees it in both places, and acts on it in one.
  await expect(taken(page)).toHaveText(/פינוי מדיח.*אצלך/)
  await expect(taken(page)).not.toContainText('נועה')
  await expect(region(page, 'הלוח').getByRole('button')).toHaveCount(0)
  await region(page, 'המטלות שלי').getByRole('button', { name: 'בוצע!' }).click()

  await expect(taken(page)).toHaveCount(0)
  await expect(taken(other)).toHaveCount(0)
  await expect(region(other, 'הלוח')).toContainText('הלוח נקי!')
  await expect(house(other)).toContainText('פינוי מדיח')
  await expect(house(other)).toContainText('מחכה לאישור')

  // Sent back by a parent, it is on the board again.
  await home.owner.rpc('reject_task', { p_task_id: task, p_note: null })
  await expect(taken(other)).toHaveText(/פינוי מדיח.*נועה/)
  await expect(house(other)).toHaveCount(0)
  await card(page, 'פינוי מדיח').getByRole('button', { name: 'להחזיר ללוח' }).click()
  await expect(free(other, 'פינוי מדיח').getByRole('button', { name: 'אני על זה!' })).toBeVisible()
  await expect(taken(other)).toHaveCount(0)

  // And so is one that a parent takes back from a child.
  await home.kids[1].rpc('claim_task', { p_task_id: task })
  await expect(taken(page)).toHaveText(/פינוי מדיח.*איתי/)
  await home.owner.rpc('return_task', { p_task_id: task })
  await expect(free(page, 'פינוי מדיח').getByRole('button', { name: 'אני על זה!' })).toBeVisible()
  await expect(taken(page)).toHaveCount(0)
})

test('the free ones come first, then the taken ones, however they were taken', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay, mia] = home.kids
  const ids: Record<string, string> = {}
  for (const name of ['א כלים', 'ב כביסה', 'ג סלון', 'ד זבל', 'ה חלונות', 'ו מיטות'])
    ids[name] = await home.addTask({ name, buyoutPrice: 5 })
  await noa.rpc('claim_task', { p_task_id: ids['א כלים'] })
  await home.assign(ids['ב כביסה'], itay)
  await home.give(20, mia)
  for (const name of ['ג סלון', 'ד זבל']) {
    await home.assign(ids[name], mia)
    await mia.rpc('request_buyout', { p_task_id: ids[name] })
  }
  await home.owner.rpc('decide_buyout', { p_task_id: ids['ד זבל'], p_accept: true })
  await open(page, noa)
  await expect(taken(page)).toHaveText([/א כלים.*אצלך/, /ב כביסה.*איתי/, /ג סלון.*מיה/])
  await expect(region(page, 'הלוח').getByRole('article')).toHaveCount(2)
  const y = async (l: ReturnType<typeof taken>) => (await l.boundingBox())!.y
  expect(await y(free(page, 'ו מיטות'))).toBeLessThan(await y(taken(page).first()))
  await expect(region(page, 'הלוח')).not.toContainText('אין מטלות פנויות')
  // A parent does it, so the child is done with it.
  await expect(house(page).getByRole('listitem')).toHaveText([/ד זבל.*הורה עושה/])
})

test('a task that was taken a moment ago cannot be taken again, and shows whose it is', async ({ page, request }) => {
  const home = await makeHome(request)
  const task = await home.addTask({ name: 'פינוי מדיח' })
  await open(page, home.kids[1])
  await expect(free(page, 'פינוי מדיח')).toBeVisible()
  // This phone does not hear of it in time.
  let held = true
  await page.route('**/rpc/get_state', async route => {
    while (held) await new Promise(r => setTimeout(r, 50))
    await route.continue()
  })
  await home.kids[0].rpc('claim_task', { p_task_id: task })
  await free(page, 'פינוי מדיח').getByRole('button', { name: 'אני על זה!' }).click()
  await expect(page.locator('#app > [role=status]')).toHaveText('המטלה הזאת כבר תפוסה.')
  held = false
  await expect(taken(page)).toHaveText(/פינוי מדיח.*נועה/)
  await expect(region(page, 'הלוח').getByRole('button')).toHaveCount(0)
})

test('tasks of a child who left are free again, and one whose chore was removed stays while it is held', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay, mia] = home.kids
  const left = await home.addTask({ name: 'פינוי מדיח' }), orphan = await home.addTask({ name: 'קיפול כביסה' })
  await itay.rpc('claim_task', { p_task_id: left })
  await mia.rpc('claim_task', { p_task_id: orphan })
  await open(page, noa)
  await expect(taken(page)).toHaveCount(2)
  await home.owner.rpc('remove_member', { p_member_id: itay.memberId })
  await expect(free(page, 'פינוי מדיח').getByRole('button', { name: 'אני על זה!' })).toBeVisible()
  await expect(taken(page)).toHaveText([/קיפול כביסה.*מיה/])

  const [{ chore_id }] = await home.sql('select chore_id from public.tasks where id = $1', [orphan])
  await home.owner.rpc('archive_chore', { p_id: chore_id })
  await home.owner.rpc('remove_member', { p_member_id: (await home.admit(await home.member(), 'תום')).memberId })
  await expect(taken(page)).toHaveText([/קיפול כביסה.*מיה/])
  // Given up, it does not come back.
  await mia.rpc('release_task', { p_task_id: orphan })
  await expect(taken(page)).toHaveCount(0)
  await expect(free(page, 'קיפול כביסה')).toHaveCount(0)
})

test('an assigned task stays, and a rejection note is shown', async ({ page, request }) => {
  const home = await makeHome(request)
  const task = await home.addTask({ name: 'סידור החדר' })
  await home.owner.rpc('assign_task', { p_task_id: task, p_member_id: home.kids[0].memberId })
  await home.kids[0].rpc('submit_task', { p_task_id: task })
  await home.owner.rpc('reject_task', { p_task_id: task, p_note: 'נשארו גרביים מתחת למיטה' })
  await open(page, home.kids[0])
  await expect(card(page, 'סידור החדר')).toContainText('נשארו גרביים מתחת למיטה')
  await expect(card(page, 'סידור החדר').getByRole('button', { name: 'בוצע!' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'להחזיר ללוח' })).toHaveCount(0)
})

test('only a task that a parent gave can be handed to a parent', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  const own = await home.addTask({ name: 'קיפול כביסה', buyoutPrice: 20 })
  await noa.rpc('claim_task', { p_task_id: own })
  await open(page, noa)
  const mine = region(page, 'המטלות שלי').getByRole('article', { name: 'קיפול כביסה' })
  await expect(mine.getByRole('button', { name: 'להחזיר ללוח' })).toBeVisible()
  await expect(mine.getByRole('button', { name: /שההורה יעשה/ })).toHaveCount(0)
  await expect(mine).not.toContainText('חסר')

  await home.assign(own, noa)
  await expect(mine.getByRole('button', { name: /שההורה יעשה/ })).toBeDisabled()
  await expect(mine).toContainText('חסרים עוד 20 🪙')
  await expect(mine.getByRole('button', { name: 'להחזיר ללוח' })).toHaveCount(0)
})

test('a request from before, for a task the child took, still waits and can be taken back', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  const task = await home.addTask({ name: 'קיפול כביסה' })
  await noa.rpc('claim_task', { p_task_id: task })
  await home.sql(`update public.tasks set status = 'buyout_requested' where id = $1`, [task])
  await open(page, noa)
  await expect(taken(page)).toHaveText(/קיפול כביסה.*אצלך/)
  await card(page, 'קיפול כביסה').getByRole('button', { name: 'לבטל את הבקשה' }).click()
  await expect(card(page, 'קיפול כביסה').getByRole('button', { name: 'בוצע!' })).toBeVisible()
  await expect(card(page, 'קיפול כביסה').getByRole('button', { name: /שההורה יעשה/ })).toHaveCount(0)
})

test('a phone that still offers it for a task the child took gets a plain message, and goes on', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  const task = await home.addTask({ name: 'קיפול כביסה', buyoutPrice: 20 })
  await noa.rpc('claim_task', { p_task_id: task })
  await home.give(30, noa)
  // As the version before showed every task.
  await page.route('**/rpc/get_state', async route => {
    const answer = await route.fetch(), state = await answer.json()
    for (const t of state.tasks ?? []) t.assignedByParent = true
    await route.fulfill({ response: answer, json: state })
  })
  await open(page, noa)
  await card(page, 'קיפול כביסה').getByRole('button', { name: /שההורה יעשה/ }).click()
  await dialog(page).getByRole('button', { name: 'לבקש מההורים' }).click()
  await expect(page.getByText('אין לך הרשאה לפעולה הזאת.').first()).toBeVisible()
  await dialog(page).getByRole('button', { name: 'חזרה' }).click()
  await card(page, 'קיפול כביסה').getByRole('button', { name: 'בוצע!' }).click()
  await expect(card(page, 'קיפול כביסה')).toContainText('מחכה לאישור הורה')
})

test('buyout button shows the price and asks for confirmation', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  for (const [name, buyoutPrice] of [['שטיפת כלים', 20], ['ניקוי חלונות', 100]] as const) {
    await home.assign(await home.addTask({ name, buyoutPrice }), noa)
  }
  await home.give(45, noa)
  await open(page, noa)

  const dear = card(page, 'ניקוי חלונות')
  await expect(dear.getByRole('button', { name: /שההורה יעשה/ })).toBeDisabled()
  await expect(dear).toContainText('חסרים עוד 55 🪙')

  const buy = card(page, 'שטיפת כלים').getByRole('button', { name: /שההורה יעשה: 20/ })
  await expect(buy).toHaveAccessibleName('שההורה יעשה: 20 מטבעות אישיים')
  await expect(dear).toContainText('מטבעות אישיים', { useInnerText: false })
  await expect(dear.locator('.short .sr-only')).toHaveText('מטבעות אישיים')
  await buy.click()
  await expect(dialog(page)).toContainText('20 🪙')
  await expect(dialog(page)).toContainText('יישארו לך 25 🪙')
  await expect(dialog(page)).toContainText('לא מקבלים מטבעות')
  await expect(dialog(page).locator('.sr-only')).toHaveText(['מטבעות אישיים', 'מטבעות אישיים'])
  await dialog(page).getByRole('button', { name: 'חזרה' }).click()
  await expect(dialog(page)).toBeHidden()
  await expect(card(page, 'שטיפת כלים').getByRole('button', { name: 'בוצע!' })).toBeVisible()

  await buy.click()
  await dialog(page).getByRole('button', { name: 'לבקש מההורים' }).click()
  await expect(dialog(page)).toBeHidden()
  await expect(card(page, 'שטיפת כלים')).toContainText('ביקשת שהורה יעשה')
  await card(page, 'שטיפת כלים').getByRole('button', { name: 'לבטל את הבקשה' }).click()
  await expect(card(page, 'שטיפת כלים').getByRole('button', { name: 'בוצע!' })).toBeVisible()
})

test('offline, a claim says so and changes nothing', async ({ page, request, context }) => {
  const home = await makeHome(request)
  await home.addTask({ name: 'הוצאת זבל' })
  await open(page, home.kids[0])
  const open_ = region(page, 'הלוח')
  await expect(open_.getByRole('article', { name: 'הוצאת זבל' })).toBeVisible()
  await context.setOffline(true)
  await open_.getByRole('button', { name: 'אני על זה!' }).click()
  await expect(page.locator('#app > [role=status]')).toHaveText('אין חיבור לאינטרנט. נסו שוב.')
  await expect(open_.getByRole('article', { name: 'הוצאת זבל' })).toBeVisible()
  await expect(region(page, 'המטלות שלי').getByRole('article')).toHaveCount(0)
})

test('prizes: what is missing, and buying after a confirmation', async ({ page, request }) => {
  const home = await makeHome(request)
  await home.addPrize({ name: 'גלידה גולדה', kind: 'personal', price: 30 })
  await home.addPrize({ name: 'משקה ריבר', kind: 'personal', price: 12 })
  await home.addPrize({ name: 'ערב סושי', kind: 'family', price: 200 })
  await home.give(20, home.kids[0])
  await home.give(150)
  await open(page, home.kids[0], 'prizes')

  await expect(card(page, 'גלידה גולדה').getByRole('button', { name: 'לקנות' })).toHaveCount(0)
  await expect(card(page, 'גלידה גולדה')).toContainText('חסרים עוד 10 🪙')
  await expect(card(page, 'ערב סושי').getByRole('button')).toHaveCount(0)
  await expect(card(page, 'ערב סושי')).toContainText('חסרים עוד 50 💎')

  await card(page, 'משקה ריבר').getByRole('button', { name: 'לקנות' }).click()
  await expect(dialog(page)).toContainText('יישארו לך 8 🪙')
  await dialog(page).getByRole('button', { name: 'לקנות' }).click()
  await expect(balances(page)).toContainText('8 🪙')
  await expect(region(page, 'ממתינים למסירה')).toContainText('משקה ריבר')

  const [bought] = await home.sql('select id from public.purchases')
  await home.owner.rpc('mark_given', { p_purchase_id: bought.id })
  await expect(region(page, 'ניתנו לאחרונה')).toContainText('משקה ריבר')
})

test('a family proposal shows who has approved, and a no asks first', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay, mia] = home.kids
  const pizza = await home.addPrize({ name: 'ערב פיצה', kind: 'family', price: 100 })
  await home.give(150)
  await noa.rpc('propose_prize', { p_prize_id: pizza, p_request_id: crypto.randomUUID() })
  await open(page, itay, 'prizes')

  const vote = region(page, 'הצבעה משפחתית')
  await expect(vote).toContainText('הצעה של נועה')
  await expect(vote.getByTestId('yes')).toContainText('נועה')
  await expect(vote.getByTestId('waiting')).toContainText('איתי')
  await expect(vote.getByTestId('waiting')).toContainText('מיה')

  await expect(vote.getByRole('button', { name: 'אני בעד' })).toBeVisible()
  await vote.getByRole('button', { name: 'אני בעד' }).click()
  await expect(vote.getByTestId('yes')).toContainText('איתי')
  await expect(vote.getByRole('button')).toHaveCount(0)

  await signIn(page.context(), mia)
  await page.reload()
  await vote.getByRole('button', { name: 'לא הפעם' }).click()
  await expect(dialog(page)).toContainText('לכולם')
  await dialog(page).getByRole('button', { name: 'חזרה' }).click()
  await expect(vote).toBeVisible()
  await vote.getByRole('button', { name: 'לא הפעם' }).click()
  await dialog(page).getByRole('button', { name: 'לבטל את ההצעה' }).click()
  await expect(vote).toHaveCount(0)
})

test('champions: titles, and the ranking for the week and for all time', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay, mia] = home.kids
  await home.give(20, noa)
  await home.give(20, itay)
  await home.give(5, mia)
  await home.sql(`update public.ledger set week_start = week_start - 7`)
  await home.give(7, mia)
  await home.sql(`with h as (select household_id as id from public.members limit 1)
    insert into public.week_results (household_id, week_start) select id, app.week_of(now()) - 7 from h`)
  for (const [kid, category] of [[noa, null], [noa, 'כביסה'], [itay, 'כביסה'], [mia, 'מטבח']] as const)
    await home.sql(`insert into public.titles (household_id, week_start, category, member_id)
      select household_id, app.week_of(now()) - 7, $2, id from public.members where id = $1`, [kid.memberId, category])
  await open(page, mia, 'champions')

  const titles = region(page, 'התארים האחרונים')
  await expect(titles.getByRole('article', { name: 'אלופת המטלות', exact: true })).toContainText('נועה')
  await expect(titles.getByRole('article', { name: 'אלופי כביסה', exact: true })).toContainText('איתי')
  await expect(titles.getByRole('article', { name: 'אלופת מטבח', exact: true })).toContainText('מיה')

  const rows = region(page, 'הדירוג').getByRole('listitem')
  await expect(page.getByRole('button', { name: 'השבוע' })).toHaveAttribute('aria-pressed', 'true')
  await expect(rows.first()).toContainText('מיה')
  await page.getByRole('button', { name: 'בכל הזמנים' }).click()
  await expect(rows.nth(0)).toContainText('מקום 1')
  await expect(rows.nth(1)).toContainText('מקום 1')
  await expect(rows.nth(2)).toContainText('מקום 3')
  await expect(rows.nth(2)).toContainText('12 🪙')
  await expect(page.getByText('קניות לא מורידות במקום')).toBeVisible()
})

/** A home with everything on every screen, with long names and big numbers. */
async function fullHome(request: Parameters<typeof makeHome>[0]) {
  const home = await makeHome(request, ['אביגיל-שושנה בת-ציון', 'איתי', 'מיה'])
  const [a, b] = home.kids
  const long = { personalValue: 9999, groupValue: 9999, buyoutPrice: 9999, category: 'קיפולוסידורהכביסההגדולה' }
  const tasks = []
  for (let i = 1; i <= 6; i++) tasks.push(await home.addTask({ ...long, name: `קיפול וסידור כל הכביסה של כל המשפחה ${i}` }))
  await home.give(9999, a)
  await home.give(9999)
  for (const id of tasks.slice(0, 2)) await home.assign(id, a)
  await a.rpc('request_buyout', { p_task_id: tasks[1] })
  await b.rpc('claim_task', { p_task_id: tasks[2] })
  await a.rpc('claim_task', { p_task_id: tasks[3] })
  await a.rpc('submit_task', { p_task_id: tasks[3] })
  await home.owner.rpc('approve_task', { p_task_id: tasks[3] })
  const own = await home.addPrize({ name: 'יוגורט קפוא עם כל התוספות שיש בעולם', kind: 'personal', price: 100000 })
  await home.addPrize({ name: 'משקה ריבר', kind: 'personal', price: 1 })
  const family = await home.addPrize({ name: 'ערב משחקי קופסה עם כל המשפחה המורחבת', kind: 'family', price: 9999 })
  await b.rpc('propose_prize', { p_prize_id: family, p_request_id: crypto.randomUUID() })
  return { ...home, own }
}

/** What sticks out of the screen, and which things to tap are too small. */
const faults = (page: Page) => page.evaluate(() => {
  const wide = document.documentElement.scrollWidth - innerWidth
  const small = [...document.querySelectorAll('button, a, summary')]
    .map(e => ({ text: e.textContent, box: e.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0 && (box.width < 44 || box.height < 44))
    .map(({ text, box }) => `${text} ${box.width}x${box.height}`)
  return { wide: Math.max(0, wide), small }
})

test('nothing overflows at 320px, and tap targets are at least 44px', async ({ page, request }) => {
  const home = await fullHome(request)
  await page.setViewportSize({ width: 320, height: 640 })
  for (const who of [home.kids[0], home.owner]) {
    await signIn(page.context(), who)
    for (const tab of ['board', 'prizes', 'champions']) {
      await page.goto(`/?tab=${tab}`)
      await expect(page.locator('main section').first()).toBeVisible()
      for (const summary of await page.locator('summary').all()) await summary.click()
      expect(await faults(page), tab).toEqual({ wide: 0, small: [] })
    }
  }
})

test('a parent sees the screens with nothing to claim, buy or vote on', async ({ page, request }) => {
  const home = await fullHome(request)
  await open(page, home.owner)
  await expect(balances(page)).toContainText('איתי')
  await expect(balances(page)).toContainText('💎')
  await expect(region(page, 'המטלות שלי')).toHaveCount(0)
  await expect(taken(page).filter({ hasText: 'איתי' })).toHaveCount(1)
  await expect(region(page, 'הלוח').getByRole('article').first()).toBeVisible()
  await expect(page.getByRole('main').getByRole('button')).toHaveText(['לבחור תמונה', 'התנתקות'])
  await page.getByRole('link', { name: 'היכל הפרסים' }).click()
  await expect(region(page, 'הצבעה משפחתית')).toBeVisible()
  await expect(card(page, 'משקה ריבר')).toBeVisible()
  await expect(page.getByRole('main').getByRole('button')).toHaveCount(0)
})

test('tied winners of most tasks are named in the plural', async ({ page, request }) => {
  const home = await makeHome(request)
  await home.sql(`insert into public.week_results (household_id, week_start)
    select household_id, app.week_of(now()) - 7 from public.members limit 1`)
  for (const kid of home.kids.slice(0, 2))
    await home.sql(`insert into public.titles (household_id, week_start, category, member_id)
      select household_id, app.week_of(now()) - 7, null, id from public.members where id = $1`, [kid.memberId])
  await open(page, home.kids[0], 'champions')
  await expect(page.getByRole('article', { name: 'אלופי המטלות', exact: true })).toContainText('איתי')
})

test('when all the winners are girls, the title is too', async ({ page, request }) => {
  const home = await makeHome(request)
  await home.sql(`insert into public.week_results (household_id, week_start)
    select household_id, app.week_of(now()) - 7 from public.members limit 1`)
  for (const [kid, category] of [[0, null], [2, null], [1, 'כביסה']] as const)
    await home.sql(`insert into public.titles (household_id, week_start, category, member_id)
      select household_id, app.week_of(now()) - 7, $2, id from public.members where id = $1`, [home.kids[kid].memberId, category])
  await open(page, home.kids[0], 'champions')
  await expect(page.getByRole('article', { name: 'אלופות המטלות', exact: true })).toContainText('מיה')
  await expect(page.getByRole('article', { name: 'אלוף כביסה', exact: true })).toContainText('איתי')
})

test('a changed price does not pop, a balance that rose does', async ({ page, request }) => {
  const pops = await countPops(page)
  const home = await makeHome(request)
  const prize = await home.addPrize({ name: 'משקה ריבר', kind: 'personal', price: 30 })
  await open(page, home.kids[0], 'prizes')
  await expect(card(page, 'משקה ריבר')).toContainText('30 🪙')
  await home.owner.rpc('save_prize', { p: { id: prize, name: 'משקה ריבר', icon: '🥤', kind: 'personal', price: 40 } })
  await expect(card(page, 'משקה ריבר')).toContainText('40 🪙')
  // Time for an animation that should not be there to start.
  await page.waitForTimeout(300)
  expect(await pops()).toBe(0)

  await home.give(5, home.kids[0])
  await home.owner.rpc('save_prize', { p: { id: prize, name: 'משקה ריבר', icon: '🥤', kind: 'personal', price: 41 } })
  await expect(balances(page)).toContainText('5 🪙')
  await expect.poll(pops).toBe(1)
})

test('one missing coin or gem is said in words', async ({ page, request }) => {
  const home = await makeHome(request)
  await home.addPrize({ name: 'יוגורט', kind: 'personal', price: 10 })
  await home.addPrize({ name: 'ערב סרט', kind: 'family', price: 50 })
  await home.give(9, home.kids[0])
  await home.give(49)
  await open(page, home.kids[0], 'prizes')
  await expect(card(page, 'יוגורט')).toContainText('חסר עוד מטבע אחד 🪙')
  await expect(card(page, 'ערב סרט')).toContainText('חסר עוד יהלום אחד 💎')
})

test('a balance below zero is shown as it is', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  const task = await home.addTask({ name: 'שטיפת כלים', buyoutPrice: 20 })
  await home.assign(task, noa)
  await home.addPrize({ name: 'משקה ריבר', kind: 'personal', price: 20 })
  await home.give(-5, noa)
  await open(page, noa)
  await expect(balances(page)).toContainText('-5 🪙')
  await expect(card(page, 'שטיפת כלים').getByRole('button', { name: /שההורה יעשה/ })).toBeDisabled()
  await expect(card(page, 'שטיפת כלים')).toContainText('חסרים עוד 25 🪙')
  await page.getByRole('link', { name: 'היכל הפרסים' }).click()
  await expect(card(page, 'משקה ריבר').getByRole('button', { name: 'לקנות' })).toHaveCount(0)
  await expect(card(page, 'משקה ריבר')).toContainText('חסרים עוד 25 🪙')
  await expect(card(page, 'משקה ריבר').getByRole('progressbar')).toHaveAttribute('value', '0')
})

test('a task that a parent is doing', async ({ page, request, browser }) => {
  const home = await makeHome(request)
  const [noa, itay] = home.kids
  const task = await home.addTask({ name: 'שטיפת כלים', buyoutPrice: 20 })
  await home.assign(task, noa)
  await home.give(20, noa)
  await noa.rpc('request_buyout', { p_task_id: task })
  await home.owner.rpc('decide_buyout', { p_task_id: task, p_accept: true })
  await open(page, noa)
  await expect(card(page, 'שטיפת כלים')).toContainText('הורה עושה את זה')
  await expect(card(page, 'שטיפת כלים').getByRole('button')).toHaveCount(0)

  const other = await phoneOf(browser, itay)
  await other.goto('/')
  await expect(region(other, 'מה קורה בבית')).toContainText('הורה עושה')

  await home.owner.rpc('finish_parent_task', { p_task_id: task })
  await page.getByText('מה שהושלם בשבוע האחרון (1)').click()
  await expect(page.locator('details')).toContainText('הורה עשה, לבקשת נועה')
})

test('a dialog closes when its task or prize can no longer be acted on', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay] = home.kids
  const task = await home.addTask({ name: 'שטיפת כלים', buyoutPrice: 20 })
  await home.assign(task, noa)
  const prize = await home.addPrize({ name: 'משקה ריבר', kind: 'personal', price: 20 })
  await home.give(30, noa)

  await open(page, noa)
  await card(page, 'שטיפת כלים').getByRole('button', { name: /שההורה יעשה/ }).click()
  await expect(dialog(page)).toBeVisible()
  await home.owner.rpc('assign_task', { p_task_id: task, p_member_id: itay.memberId })
  await expect(dialog(page)).toBeHidden()

  await page.getByRole('link', { name: 'היכל הפרסים' }).click()
  await card(page, 'משקה ריבר').getByRole('button', { name: 'לקנות' }).click()
  await expect(dialog(page)).toBeVisible()
  await home.owner.rpc('archive_prize', { p_id: prize })
  await expect(dialog(page)).toBeHidden()
})

test('at 320px, an open dialog and long title names stay on the screen', async ({ page, request }) => {
  const home = await fullHome(request)
  const [a] = home.kids
  // As long as a category can be, with nowhere to break.
  const category = 'ק'.repeat(30)
  await home.sql(`insert into public.week_results (household_id, week_start)
    select household_id, app.week_of(now()) - 7 from public.members limit 1`)
  for (const [kid, c] of [[a, category], [home.kids[1], 'כביסה ארוכה מאוד של כל הבית'], [home.kids[2], category]] as const)
    await home.sql(`insert into public.titles (household_id, week_start, category, member_id)
      select household_id, app.week_of(now()) - 7, $2, id from public.members where id = $1`, [kid.memberId, c])
  await home.give(100000, a)
  await page.setViewportSize({ width: 320, height: 640 })
  await open(page, a, 'champions')
  await expect(page.getByRole('article', { name: `אלופות ${category}` })).toBeVisible()
  expect(await faults(page)).toEqual({ wide: 0, small: [] })

  const fits = async () => {
    await expect(dialog(page)).toBeVisible()
    expect(await faults(page)).toEqual({ wide: 0, small: [] })
    expect(await dialog(page).evaluate(d => {
      const { left, right, top, bottom } = d.getBoundingClientRect()
      return d.scrollWidth <= d.clientWidth && left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight
    })).toBe(true)
    await dialog(page).getByRole('button', { name: 'חזרה' }).click()
  }
  await page.goto('/?tab=board')
  await card(page, 'קיפול וסידור כל הכביסה של כל המשפחה 1').getByRole('button', { name: /שההורה יעשה/ }).click()
  await fits()
  await page.goto('/?tab=prizes')
  await card(page, 'יוגורט קפוא עם כל התוספות שיש בעולם').getByRole('button', { name: 'לקנות' }).click()
  await fits()
  await region(page, 'הצבעה משפחתית').getByRole('button', { name: 'לא הפעם' }).click()
  await fits()
})

test('a proposal with no yes left shows no empty yes line', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay] = home.kids
  const pizza = await home.addPrize({ name: 'ערב פיצה', kind: 'family', price: 100 })
  await home.give(150)
  await noa.rpc('propose_prize', { p_prize_id: pizza, p_request_id: crypto.randomUUID() })
  // Leaving takes the proposer's vote along.
  await home.owner.rpc('remove_member', { p_member_id: noa.memberId })
  await open(page, itay, 'prizes')
  const vote = region(page, 'הצבעה משפחתית')
  await expect(vote.getByTestId('waiting')).toContainText('איתי')
  await expect(vote.getByTestId('yes')).toHaveCount(0)
})

test('a winner who has since become a parent keeps her title', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  await home.sql(`insert into public.week_results (household_id, week_start)
    select household_id, app.week_of(now()) - 7 from public.members limit 1`)
  await home.sql(`insert into public.titles (household_id, week_start, category, member_id, gender)
    select household_id, app.week_of(now()) - 7, null, id, gender from public.members where id = $1`, [noa.memberId])
  await home.owner.rpc('set_member_role', { p_member_id: noa.memberId, p_role: 'parent' })
  await open(page, home.kids[1], 'champions')
  await expect(page.getByRole('article', { name: 'אלופת המטלות', exact: true })).toContainText('נועה')
})

test('the board with free and taken tasks fits a narrow phone, with large letters too', async ({ page, request }) => {
  const shots = process.env.HC_SHOTS
  const home = await makeHome(request, ['נועה', 'אביגיל-שושנה בת-ציון', 'מיה'])
  const [noa, long, mia] = home.kids
  await noa.rpc('set_avatar', { p_avatar: '🦊' })
  const dishes = await home.addTask({ name: 'שטיפת כלים', icon: '🍽️', category: 'מטבח' })
  await home.assign(await home.addTask({ name: 'קיפול וסידור כל הכביסה של כל המשפחה' }), long)
  await mia.rpc('claim_task', { p_task_id: await home.addTask({ name: 'הוצאת זבל', icon: '🗑️', category: 'ניקיון' }) })
  const windows = await home.addTask({ name: 'ניקוי חלונות', icon: '🪟', category: 'ניקיון' })
  await noa.rpc('claim_task', { p_task_id: dishes })
  const look = async (name: string) => {
    await expect(region(page, 'הלוח')).toBeVisible()
    for (const width of [320, 390]) for (const size of ['100%', '200%']) {
      await page.setViewportSize({ width, height: 720 })
      await page.evaluate(size => { document.documentElement.style.fontSize = size }, size)
      expect(await faults(page), `${name} ${width} ${size}`).toEqual({ wide: 0, small: [] })
      if (shots) await page.screenshot({ fullPage: true,
        path: `${shots}/board-${name}-${width}${size === '200%' ? '-large' : ''}-${test.info().project.name}.png` })
    }
  }
  await open(page, noa)
  await expect(taken(page)).toHaveCount(3)
  await look('child')
  await signIn(page.context(), home.owner)
  await page.reload()
  await expect(taken(page)).toHaveCount(3)
  await look('parent')
  await signIn(page.context(), noa)
  await page.reload()
  await mia.rpc('claim_task', { p_task_id: windows })
  await expect(taken(page)).toHaveCount(4)
  await look('none-free')
})
