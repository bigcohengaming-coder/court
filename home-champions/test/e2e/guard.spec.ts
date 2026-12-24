// A list that moves must not turn one tap into two answers.
import { expect, test, type Locator, type Page } from '@playwright/test'
import { makeHome, signIn, toPart, unfold, type Person } from './home.ts'

type Home = Awaited<ReturnType<typeof makeHome>>

const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true })

async function open(page: Page, who: Person, tab: string) {
  await signIn(page.context(), who)
  await page.goto(`/?tab=${tab}`)
  await expect(page.getByRole('navigation', { name: 'ניווט ראשי' })).toBeVisible()
}

/** Until a list that has just appeared takes taps. */
const settle = (page: Page) => page.waitForTimeout(700)

/** The middle of a button, as a finger would find it. */
async function spot(button: Locator) {
  // The middle of the screen, clear of the tab bar.
  await button.evaluate(e => e.scrollIntoView({ block: 'center' }))
  const box = (await button.boundingBox())!
  return [box.x + box.width / 2, box.y + box.height / 2] as const
}

/** What is under that point now: the second tap has to have something to hit. */
const under = (page: Page, [x, y]: readonly [number, number]) => page.evaluate(([x, y]) => {
  const button = document.elementFromPoint(x, y)?.closest('button')
  return button ? button.getAttribute('aria-label') ?? button.textContent : null
}, [x, y])

const tap = (page: Page, [x, y]: readonly [number, number]) => page.touchscreen.tap(x, y)

const statuses = async (home: Home) => (await home.sql<{ status: string }>(
  'select status from public.tasks order by name')).map(t => t.status)

async function submitted(home: Home, name: string, kid: Person) {
  const task = await home.addTask({ name })
  await kid.rpc('claim_task', { p_task_id: task })
  await kid.rpc('submit_task', { p_task_id: task })
  return task
}

test('a second tap after an approval does not approve the next one', async ({ page, request }) => {
  const home = await makeHome(request)
  await submitted(home, 'א כביסה', home.kids[0])
  await submitted(home, 'ב כלים', home.kids[0])
  // With two left there is still a way to approve them all, and the list stays where it is.
  await submitted(home, 'ג סלון', home.kids[0])
  await open(page, home.owner, 'parents')
  await settle(page)
  const first = card(page, 'א כביסה')
  const at = await spot(first.getByRole('button', { name: 'לאשר' }))
  await tap(page, at)
  await expect(region(page, 'מחכה לכם').getByRole('article')).toHaveCount(2, { timeout: 2000 })
  expect(await under(page, at)).toBe('לאשר')
  await tap(page, at)
  await page.waitForTimeout(400)
  expect(await statuses(home)).toEqual(['done', 'submitted', 'submitted'])

  // Once the list has been still for a moment, the same tap works.
  await page.waitForTimeout(500)
  await tap(page, at)
  await expect.poll(() => statuses(home)).toEqual(['done', 'done', 'submitted'])
})

test('an item that arrives just before a tap is not answered by it', async ({ page, request }) => {
  const home = await makeHome(request)
  await submitted(home, 'ב כלים', home.kids[0])
  // With two left there is still a way to approve them all, and the list stays where it is.
  await submitted(home, 'ג סלון', home.kids[0])
  await open(page, home.owner, 'parents')
  await settle(page)
  const items = region(page, 'מחכה לכם').getByRole('article')
  await expect(items).toHaveCount(2)
  const at = await spot(card(page, 'ב כלים').getByRole('button', { name: 'לאשר' }))
  await page.waitForTimeout(700)
  // It sorts first, so it takes the other one's place.
  await submitted(home, 'א כביסה', home.kids[0])
  await expect(items).toHaveCount(3, { timeout: 3000 })
  expect(await under(page, at)).toBe('לאשר')
  await tap(page, at)
  await page.waitForTimeout(400)
  expect(await statuses(home)).toEqual(['submitted', 'submitted', 'submitted'])
})

test('the keyboard is not locked out once the list is still', async ({ page, request }) => {
  const home = await makeHome(request)
  await submitted(home, 'א כביסה', home.kids[0])
  await submitted(home, 'ב כלים', home.kids[0])
  await open(page, home.owner, 'parents')
  await settle(page)
  const approve = (name: string) => card(page, name).getByRole('button', { name: 'לאשר' })
  await approve('א כביסה').press('Enter')
  await expect(card(page, 'א כביסה')).toHaveCount(0)
  await page.waitForTimeout(700)
  await approve('ב כלים').press('Enter')
  await expect.poll(() => statuses(home)).toEqual(['done', 'done'])
})

test('two taps on the board hand in one task', async ({ page, request }) => {
  const home = await makeHome(request)
  for (const name of ['א כביסה', 'ב כלים'])
    await home.kids[0].rpc('claim_task', { p_task_id: await home.addTask({ name }) })
  await open(page, home.kids[0], 'board')
  const done = region(page, 'המטלות שלי').getByRole('button', { name: 'בוצע!' })
  await tap(page, await spot(done.first()))
  await expect(done).toHaveCount(1, { timeout: 2000 })
  // The other task's card has moved up, to about the same place.
  const at = await spot(done.first())
  expect(await under(page, at)).toContain('בוצע!')
  await tap(page, at)
  await page.waitForTimeout(400)
  expect(await statuses(home)).toEqual(['submitted', 'claimed'])
})

test('a second tap after the deciding vote does not vote on the next proposal', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay, mia] = home.kids
  await home.give(300)
  for (const name of ['ערב פיצה', 'ערב סושי']) {
    const prize = await home.addPrize({ name, kind: 'family', price: 100 })
    await noa.rpc('propose_prize', { p_prize_id: prize, p_request_id: crypto.randomUUID() })
    const [{ id }] = await home.sql('select id from public.purchases where prize_id = $1', [prize])
    await mia.rpc('vote_prize', { p_purchase_id: id, p_yes: true })
  }
  await open(page, itay, 'prizes')
  const vote = region(page, 'הצבעה משפחתית')
  const at = await spot(vote.getByRole('button', { name: 'אני בעד' }).first())
  await tap(page, at)
  await expect(vote.getByRole('article')).toHaveCount(1, { timeout: 2000 })
  expect(await under(page, at)).toBe('אני בעד')
  await tap(page, at)
  await page.waitForTimeout(400)
  expect(await home.sql(`select 1 from public.purchases where status = 'proposed'`)).toHaveLength(1)
})

test('the tap that opened the area does not answer what appears under it', async ({ page, request }) => {
  const home = await makeHome(request)
  await submitted(home, 'א כביסה', home.kids[0])
  await home.owner.rpc('parent_lock')
  await open(page, home.owner, 'parents')
  await page.getByLabel('קוד סודי להורים').fill('1234')
  await page.getByRole('button', { name: 'לפתוח' }).click()
  const approve = card(page, 'א כביסה').getByRole('button', { name: 'לאשר' })
  await approve.evaluate((e: HTMLElement) => e.click())
  await page.waitForTimeout(400)
  expect(await statuses(home)).toEqual(['submitted'])
  await settle(page)
  await approve.click()
  await expect.poll(() => statuses(home)).toEqual(['done'])
})

test('a role is not switched by a tap meant for what was there before', async ({ page, request }) => {
  const home = await makeHome(request)
  await open(page, home.owner, 'parents')
  await toPart(page, 'בית')
  await unfold(card(page, 'נועה'))
  await settle(page)
  const boy = card(page, 'נועה').getByRole('button', { name: 'ילד', exact: true })
  await expect(boy).toBeVisible()
  // Someone who is let in appears above her, and pushes her down.
  const dan = await home.member()
  await dan.rpc('join_household', { p_code: home.joinCode, p_name: 'דן' })
  await home.sql(`update public.members set created_at = now() - interval '1 day' where name = 'דן'`)
  const [{ id }] = await home.sql(`select id from public.members where name = 'דן'`)
  await home.owner.rpc('decide_member', { p_member_id: id, p_approve: true, p_role: 'child', p_gender: 'male' })
  await expect(card(page, 'דן')).toBeVisible()
  await boy.evaluate((e: HTMLElement) => e.click())
  await page.waitForTimeout(400)
  const gender = async () => (await home.sql(`select gender from public.members where name = 'נועה'`))[0].gender
  expect(await gender()).toBe('female')
  await settle(page)
  await boy.click()
  await expect.poll(gender).toBe('male')
})
