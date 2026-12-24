import { expect, test, type Page } from '@playwright/test'
import { makeHome, phoneOf, signIn, type Person } from './home.ts'

const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true })
const hero = (page: Page) => region(page, 'הכרטיס שלי')
const balances = (page: Page) => region(page, 'היתרות')
const dialog = (page: Page) => page.getByRole('dialog')
/** Always there, with nothing in it most of the time. */
const cheer = (page: Page) => page.getByTestId('cheer')
const face = (of: ReturnType<Page['locator']>) => of.locator('[data-face]').first()

type Home = Awaited<ReturnType<typeof makeHome>>

async function open(page: Page, who: Person, tab = 'board') {
  await signIn(page.context(), who)
  await page.goto(`/?tab=${tab}`)
  await expect(page.getByRole('navigation', { name: 'ניווט ראשי' })).toBeVisible()
}

/** Until the state from the server has been looked at, which is when what is there gets recorded. */
const recorded = (page: Page, who: Person) =>
  expect.poll(() => page.evaluate(id => localStorage.getItem(`hc.seen.${id}`), who.memberId)).not.toBeNull()

/** As when the phone is locked, or another app is opened. */
const show = (page: Page, how: 'hidden' | 'visible') => page.evaluate(how => {
  Object.defineProperty(document, 'visibilityState', { value: how, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}, how)

/** A task that the child has finished, waiting for a parent. */
async function finished(home: Home, who: Person, name: string, personalValue = 10, category = 'כביסה') {
  const id = await home.addTask({ name, personalValue, category })
  await who.rpc('claim_task', { p_task_id: id })
  await who.rpc('submit_task', { p_task_id: id })
  return id
}
const approve = (home: Home, id: string) => home.owner.rpc('approve_task', { p_task_id: id })

// ------------------------------------------------------------------------- avatars

test('an avatar is picked with one press on the board, and shows wherever the name does', async ({ page, request, browser }) => {
  const home = await makeHome(request)
  const [noa, itay] = home.kids
  const parent = await phoneOf(browser, home.owner)
  await finished(home, noa, 'קיפול כביסה')
  await open(page, noa)
  await expect(face(hero(page))).toHaveAttribute('data-face', 'נ')
  await hero(page).getByRole('button', { name: 'לבחור תמונה' }).click()
  await expect(dialog(page).getByRole('button', { name: 'נ, האות הראשונה' })).toHaveAttribute('aria-pressed', 'true')
  await dialog(page).getByRole('button', { name: 'שועל' }).click()
  await expect(dialog(page)).toBeHidden()
  await expect(face(hero(page))).toHaveAttribute('data-face', '🦊')
  await expect(hero(page).getByRole('button', { name: 'להחליף תמונה' })).toBeFocused()

  await parent.goto('/?tab=parents')
  await expect(face(card(parent, 'קיפול כביסה'))).toHaveAttribute('data-face', '🦊')
  await parent.getByRole('link', { name: 'לוח' }).click()
  await hero(parent).getByRole('button', { name: 'לבחור תמונה' }).click()
  await dialog(parent).getByRole('button', { name: 'ינשוף' }).click()
  await expect(face(hero(parent))).toHaveAttribute('data-face', '🦉')

  await home.give(10, noa)
  await signIn(page.context(), itay)
  await page.goto('/?tab=champions')
  const first = region(page, 'הדירוג').getByRole('listitem').first()
  await expect(first).toContainText('נועה')
  await expect(face(first)).toHaveAttribute('data-face', '🦊')

  // And back to the letter.
  await signIn(page.context(), noa)
  await page.goto('/')
  await hero(page).getByRole('button', { name: 'להחליף תמונה' }).click()
  await expect(dialog(page).getByRole('button', { name: 'שועל' })).toHaveAttribute('aria-pressed', 'true')
  await dialog(page).getByRole('button', { name: 'נ, האות הראשונה' }).click()
  await expect(face(hero(page))).toHaveAttribute('data-face', 'נ')
})

test('an avatar that was not saved keeps the picker open and says why', async ({ page, request, context }) => {
  const home = await makeHome(request)
  await open(page, home.kids[0])
  await hero(page).getByRole('button', { name: 'לבחור תמונה' }).click()
  await context.setOffline(true)
  await dialog(page).getByRole('button', { name: 'שועל' }).click()
  await expect(dialog(page).getByRole('status')).toHaveText('אין חיבור לאינטרנט. נסו שוב.')
  await expect(face(hero(page))).toHaveAttribute('data-face', 'נ')
})

// ------------------------------------------------------------------------- level and streak

test('the hero card tells the level, the way to the next one and the streak', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  await home.give(60, noa)
  // Buying never lowers a level.
  const prize = await home.addPrize({ name: 'גלידה', kind: 'personal', price: 40 })
  await noa.rpc('buy_prize', { p_prize_id: prize, p_request_id: crypto.randomUUID() })
  await open(page, noa)
  await expect(hero(page)).toContainText('רמה 2')
  await expect(hero(page)).toContainText(/עוד 90 🪙.* לרמה 3/)
  const way = hero(page).getByRole('progressbar', { name: 'הדרך לרמה 3' })
  await expect(way).toHaveAttribute('value', '10')
  await expect(way).toHaveAttribute('max', '100')
  await expect(balances(page)).toContainText('20 🪙')

  await expect(hero(page)).toContainText('המטלה הבאה פותחת רצף')
  const task = await finished(home, noa, 'קיפול כביסה')
  await expect(hero(page)).toContainText('מטלה אחת מחכה לאישור')
  await finished(home, noa, 'שטיפת כלים')
  await expect(hero(page)).toContainText('2 מטלות מחכות לאישור')
  await approve(home, task)
  await expect(hero(page)).toContainText('יום אחד ברצף')
})

test('a parent sees every child, and no level or streak of their own', async ({ page, request }) => {
  const home = await makeHome(request)
  await home.give(10, home.kids[1])
  await open(page, home.owner)
  await expect(page.getByRole('heading', { name: 'שלום, אמא' })).toBeVisible()
  await expect(hero(page)).not.toContainText('רמה')
  await expect(hero(page)).not.toContainText('רצף')
  await expect(balances(page).getByRole('listitem')).toHaveCount(3)
  await expect(balances(page).getByRole('listitem').filter({ hasText: 'איתי' })).toContainText('10 🪙')
})

test('a home with no children opens every tab', async ({ page, request }) => {
  const errors: Error[] = []
  page.on('pageerror', e => errors.push(e))
  const home = await makeHome(request, [])
  await open(page, home.owner)
  await expect(balances(page)).toContainText('0 💎')
  await expect(balances(page)).toContainText('עוד אין ילדים בבית')
  await page.getByRole('link', { name: 'היכל הפרסים' }).click()
  await expect(page.getByRole('main')).toContainText('עוד אין פרסים')
  await page.getByRole('link', { name: 'אלופים' }).click()
  await expect(region(page, 'הדירוג')).toBeVisible()
  await expect(region(page, 'ההישגים')).toHaveCount(0)
  expect(errors).toEqual([])
})

// ------------------------------------------------------------------------- goal and pot

test('a goal: chosen, on the way, reached, bought, and another', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  await home.addPrize({ name: 'גלידה גולדה', icon: '🍦', kind: 'personal', price: 30 })
  await home.addPrize({ name: 'משקה ריבר', icon: '🥤', kind: 'personal', price: 12 })
  await home.addPrize({ name: 'ערב סושי', kind: 'family', price: 200 })
  await home.give(20, noa)
  await open(page, noa)

  await balances(page).getByRole('link', { name: /לבחור יעד/ }).click()
  await expect(page.getByRole('link', { name: 'היכל הפרסים' })).toHaveAttribute('aria-current', 'page')
  await expect(card(page, 'ערב סושי').getByRole('button', { name: /יעד/ })).toHaveCount(0)
  await card(page, 'גלידה גולדה').getByRole('button', { name: 'לסמן כיעד' }).click()
  await expect(card(page, 'גלידה גולדה').getByRole('button', { name: 'היעד שלי' })).toHaveAttribute('aria-pressed', 'true')
  await expect(card(page, 'משקה ריבר').getByRole('button', { name: 'לסמן כיעד' })).toHaveAttribute('aria-pressed', 'false')

  await page.getByRole('link', { name: 'לוח' }).click()
  await expect(balances(page)).toContainText('גלידה גולדה')
  await expect(balances(page)).toContainText('חסרים עוד 10 🪙')
  await expect(balances(page).getByRole('progressbar', { name: 'הדרך ליעד' })).toHaveAttribute('value', '20')

  await home.give(15, noa)
  await home.owner.rpc('save_chore', { p: { name: 'שטיפה', icon: '🧽', category: 'ניקיון', personalValue: 1, groupValue: 1, recurrence: 'once' } })
  await expect(balances(page)).toContainText('הגעת ליעד!')
  await balances(page).getByRole('link', { name: /לקנות/ }).click()
  // It leads to the prize itself.
  await expect(card(page, 'גלידה גולדה')).toBeFocused()
  await card(page, 'גלידה גולדה').getByRole('button', { name: 'לקנות' }).click()
  await dialog(page).getByRole('button', { name: 'לקנות' }).click()
  await expect(dialog(page)).toBeHidden()

  await page.getByRole('link', { name: 'לוח' }).click()
  await expect(balances(page)).toContainText('היעד הושג: גלידה גולדה')
  await balances(page).getByRole('button', { name: 'לבחור יעד חדש' }).click()
  await expect(card(page, 'גלידה גולדה')).toBeVisible()
  await page.getByRole('link', { name: 'לוח' }).click()
  // Or the same again, for whoever wants another.
  await balances(page).getByRole('button', { name: 'לחסוך שוב' }).click()
  await expect(balances(page)).toContainText('חסרים עוד 25 🪙')
  await page.reload()
  await expect(balances(page)).toContainText('חסרים עוד 25 🪙')

  // Removed by a parent: it asks for a new one.
  const [{ id }] = await home.sql(`select id from public.prizes where name = 'גלידה גולדה'`)
  await home.owner.rpc('archive_prize', { p_id: id })
  await expect(balances(page).getByRole('link', { name: /לבחור יעד/ })).toBeVisible()
})

test('a prize that was bought before can be the goal, and a goal can be cleared', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  const prize = await home.addPrize({ name: 'גלידה', kind: 'personal', price: 30 })
  await home.give(40, noa)
  await noa.rpc('buy_prize', { p_prize_id: prize, p_request_id: crypto.randomUUID() })
  await open(page, noa, 'prizes')
  await card(page, 'גלידה').getByRole('button', { name: 'לסמן כיעד' }).click()
  await expect(card(page, 'גלידה').getByRole('button', { name: 'היעד שלי' })).toBeVisible()
  await page.getByRole('link', { name: 'לוח' }).click()
  await expect(balances(page)).toContainText('חסרים עוד 20 🪙')

  await page.getByRole('link', { name: 'היכל הפרסים' }).click()
  await card(page, 'גלידה').getByRole('button', { name: 'היעד שלי' }).click()
  await expect(card(page, 'גלידה').getByRole('button', { name: 'לסמן כיעד' })).toBeVisible()
  expect(await home.sql('select goal_prize_id from public.members where id = $1', [noa.memberId])).toEqual([{ goal_prize_id: null }])
})

test('a prize bought before is not a goal reached, also when the answer to choosing it was lost', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  const prize = await home.addPrize({ name: 'גלידה', kind: 'personal', price: 30 })
  await home.give(40, noa)
  await noa.rpc('buy_prize', { p_prize_id: prize, p_request_id: crypto.randomUUID() })
  await open(page, noa, 'prizes')
  await page.route('**/rpc/set_goal', async route => {
    await route.fetch()
    await route.abort('internetdisconnected')
  }, { times: 1 })
  await card(page, 'גלידה').getByRole('button', { name: 'לסמן כיעד' }).click()
  await expect(card(page, 'גלידה').getByRole('button', { name: 'היעד שלי' })).toBeVisible()
  await page.getByRole('link', { name: 'לוח' }).click()
  await expect(balances(page)).toContainText('חסרים עוד 20 🪙')
})

test('a goal that was bought is still so a month later, and saving again moves no button under a finger', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  const prize = await home.addPrize({ name: 'גלידה', kind: 'personal', price: 30 })
  await noa.rpc('claim_task', { p_task_id: await home.addTask({ name: 'קיפול כביסה' }) })
  await home.give(40, noa)
  await noa.rpc('set_goal', { p_prize_id: prize })
  await open(page, noa)
  await noa.rpc('buy_prize', { p_prize_id: prize, p_request_id: crypto.randomUUID() })
  await home.owner.rpc('mark_given', { p_purchase_id: (await home.sql('select id from public.purchases'))[0].id })
  await expect(balances(page)).toContainText('היעד הושג: גלידה')
  await page.waitForTimeout(500)
  await home.sql(`update public.purchases set given_at = given_at - interval '31 days'`)
  await page.reload()
  await home.give(1, noa)
  await expect(balances(page)).toContainText('11 🪙')
  await expect(balances(page)).toContainText('היעד הושג: גלידה')

  await page.waitForTimeout(700)
  // A tap at the very moment that the card changes its height.
  await page.evaluate(() => {
    const button = (words: string) => [...document.querySelectorAll('button')].find(b => b.textContent!.includes(words))!
    new MutationObserver((_, me) => {
      me.disconnect()
      button('בוצע!').click()
      document.body.dataset.tapped = 'yes'
    }).observe(document.querySelector('.tiles')!, { childList: true, subtree: true })
    button('לחסוך שוב').click()
  })
  await expect(page.locator('body')).toHaveAttribute('data-tapped', 'yes')
  await expect(balances(page)).toContainText('חסרים עוד 19 🪙')
  await page.waitForTimeout(400)
  expect(await home.sql('select status from public.tasks')).toEqual([{ status: 'claimed' }])
})

test('the focus shows on the light tiles as well as on the dark card', async ({ page, request }) => {
  const home = await makeHome(request)
  await home.addPrize({ name: 'גלידה', kind: 'personal', price: 30 })
  await open(page, home.kids[0])
  const ring = (of: ReturnType<Page['locator']>) => of.evaluate(e => { (e as HTMLElement).focus({ focusVisible: true } as FocusOptions); return getComputedStyle(e).outlineColor })
  expect(await ring(balances(page).getByRole('link'))).toBe('rgb(31, 95, 214)')
  expect(await ring(hero(page).getByRole('button', { name: 'לבחור תמונה' }))).toBe('rgb(255, 192, 46)')
})

test('the pot shows the way to the nearest family prize, and one that can be proposed', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay] = home.kids
  await home.addPrize({ name: 'ערב סושי', kind: 'family', price: 200 })
  await home.addPrize({ name: 'יום כיף', kind: 'family', price: 900 })
  await home.give(150)
  await open(page, noa)
  await expect(balances(page)).toContainText('ערב סושי')
  await expect(balances(page)).toContainText('חסרים עוד 50 💎')
  const pizza = await home.addPrize({ name: 'ערב פיצה', kind: 'family', price: 100 })
  await expect(balances(page)).toContainText('ערב פיצה')
  await expect(balances(page)).not.toContainText('ערב סושי')
  await balances(page).getByRole('link', { name: /להציע/ }).click()
  await expect(card(page, 'ערב פיצה')).toBeFocused()
  await expect(card(page, 'ערב פיצה')).toBeInViewport({ ratio: 1 })
  await page.getByRole('link', { name: 'לוח' }).click()
  await itay.rpc('propose_prize', { p_prize_id: pizza, p_request_id: crypto.randomUUID() })
  await expect(balances(page)).not.toContainText('ערב פיצה')
  await expect(balances(page)).toContainText('חסרים עוד 50 💎')
})

test('when the hero card grows and moves the chores, a tap meant for another is not taken', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  await home.addTask({ name: 'קיפול כביסה' })
  await open(page, noa)
  await expect(card(page, 'קיפול כביסה')).toBeVisible()
  // Taps at the very moment that the prize appears.
  await page.evaluate(() => new MutationObserver((_, me) => {
    if (!document.querySelector('.hero')!.textContent!.includes('ערב סושי')) return
    me.disconnect()
    ;[...document.querySelectorAll('button')].find(b => b.textContent === 'אני על זה!')!.click()
    document.body.dataset.tapped = 'yes'
  }).observe(document.querySelector('.hero')!, { childList: true, subtree: true, characterData: true }))
  await home.addPrize({ name: 'ערב סושי', kind: 'family', price: 200 })
  await expect(page.locator('body')).toHaveAttribute('data-tapped', 'yes')
  await page.waitForTimeout(700)
  await expect(region(page, 'המטלות שלי').getByRole('article')).toHaveCount(0)
  await card(page, 'קיפול כביסה').getByRole('button', { name: 'אני על זה!' }).click()
  await expect(region(page, 'המטלות שלי').getByRole('article')).toHaveCount(1)
})

test('the goal comes first among the prizes, and has the one loud button', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  await home.addPrize({ name: 'משקה ריבר', kind: 'personal', price: 12 })
  const goal = await home.addPrize({ name: 'גלידה גולדה', kind: 'personal', price: 30 })
  await home.addPrize({ name: 'ערב פיצה', kind: 'family', price: 10 })
  await home.give(40, noa)
  await home.give(20)
  await noa.rpc('set_goal', { p_prize_id: goal })
  await open(page, noa, 'prizes')
  await expect(region(page, 'היעד שלי').getByRole('article')).toHaveAccessibleName('גלידה גולדה')
  await expect(page.getByRole('main').getByRole('article').first()).toHaveAccessibleName('גלידה גולדה')
  await expect(page.locator('main article .button-go')).toHaveText(['לקנות'])
  await expect(card(page, 'משקה ריבר').getByRole('button', { name: 'לקנות' })).toBeVisible()
  // Another is chosen: it takes the first place, in sight and with the focus.
  await card(page, 'משקה ריבר').getByRole('button', { name: 'לסמן כיעד' }).click()
  await expect(region(page, 'היעד שלי').getByRole('article')).toHaveAccessibleName('משקה ריבר')
  await expect(card(page, 'משקה ריבר')).toBeFocused()
  await expect(card(page, 'משקה ריבר')).toBeInViewport({ ratio: 1 })
  // Once bought it is a prize like the others, until something is chosen.
  await card(page, 'משקה ריבר').getByRole('button', { name: 'לקנות' }).click()
  await dialog(page).getByRole('button', { name: 'לקנות' }).click()
  await expect(region(page, 'היעד שלי')).toHaveCount(0)
  await expect(page.getByRole('main')).toContainText('היעד הושג')
  await card(page, 'משקה ריבר').getByRole('button', { name: 'לסמן כיעד' }).click()
  await expect(region(page, 'היעד שלי')).toContainText('משקה ריבר')
})

test('a goal that shows only much later does not take the screen with it', async ({ page, request }) => {
  const home = await makeHome(request)
  for (const [name, price] of [['משקה ריבר', 30], ['גלידה', 60]] as const) await home.addPrize({ name, kind: 'personal', price })
  await open(page, home.kids[0], 'prizes')
  await expect(card(page, 'גלידה')).toBeVisible()
  await page.waitForTimeout(500)
  await page.route('**/rpc/get_state', r => r.abort())
  await card(page, 'גלידה').getByRole('button', { name: 'לסמן כיעד' }).click()
  await expect(page.locator('.stale')).toBeVisible()
  await page.waitForTimeout(2300)
  await page.unroute('**/rpc/get_state')
  await page.evaluate(() => dispatchEvent(new Event('focus')))
  await expect(region(page, 'היעד שלי')).toBeVisible()
  await page.waitForTimeout(200)
  await expect(card(page, 'גלידה')).not.toBeFocused()
})

test('on the smallest phone the button of the first chore is in sight at once', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const home = await makeHome(request)
  const [noa] = home.kids
  const goal = await home.addPrize({ name: 'גלידה גולדה', kind: 'personal', price: 240 })
  await home.addPrize({ name: 'ערב סושי', kind: 'family', price: 220 })
  await home.addPrize({ name: 'ערב פיצה', kind: 'family', price: 100 })
  await noa.rpc('set_goal', { p_prize_id: goal })
  await home.give(144, noa)
  await home.give(144)
  await approve(home, await finished(home, noa, 'שטיפת כלים'))
  await finished(home, noa, 'פינוי מדיח')
  const id = await home.addTask({ name: 'קיפול כביסה' })
  await open(page, noa)
  const inSight = async (name: string) => {
    const button = (await card(page, 'קיפול כביסה').getByRole('button', { name }).boundingBox())!
    const tabs = (await page.getByRole('navigation', { name: 'ניווט ראשי' }).boundingBox())!
    expect(button.y + button.height, name).toBeLessThanOrEqual(tabs.y)
  }
  await expect(hero(page)).toContainText('יום אחד ברצף')
  await expect(hero(page)).toContainText('מטלה אחת מחכה לאישור')
  await noa.rpc('claim_task', { p_task_id: id })
  await expect(card(page, 'קיפול כביסה').getByRole('button', { name: 'בוצע!' })).toBeVisible()
  await inSight('בוצע!')
  // And with nothing of one's own, the free ones come right after the card.
  await home.sql(`update public.tasks set status = 'done' where status = 'submitted'`)
  await noa.rpc('release_task', { p_task_id: id })
  await expect(card(page, 'קיפול כביסה').getByRole('button', { name: 'אני על זה!' })).toBeVisible()
  await inSight('אני על זה!')
})

test('whoever has just joined is told what comes next', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  await open(page, noa)
  const main = page.getByRole('main')
  await expect(main).toContainText('עוד אין מטלות בלוח')
  await expect(main).toContainText('בינתיים אפשר לבחור תמונה')
  await page.getByRole('link', { name: 'היכל הפרסים' }).click()
  await expect(main.getByRole('heading', { name: 'עוד אין פרסים' })).toBeVisible()
  await main.getByRole('button', { name: 'ללוח המטלות' }).click()
  await home.addTask({ name: 'קיפול כביסה' })
  await expect(main).toContainText('בוחרים מטלה, עושים אותה, והורה מאשר')
  await approve(home, await finished(home, noa, 'שטיפת כלים'))
  await expect(main).not.toContainText('בוחרים מטלה')
})

// ------------------------------------------------------------------------- celebration

test('the first opening is quiet, an approval is celebrated once, also after it was undone and given again', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  for (const name of ['ישנה 1', 'ישנה 2', 'ישנה 3']) await approve(home, await finished(home, noa, name, 20))
  const task = await finished(home, noa, 'קיפול כביסה')
  await open(page, noa)
  await recorded(page, noa)
  await page.waitForTimeout(300)
  await expect(cheer(page)).toHaveText('')

  await approve(home, task)
  await expect(cheer(page).getByRole('status')).toContainText('המטלה קיפול כביסה אושרה, 10 מטבעות')
  await expect(cheer(page)).not.toContainText('בזמן שלא היית')
  await expect(page.locator('canvas')).toHaveCSS('pointer-events', 'none')
  await cheer(page).getByRole('button', { name: 'סגירה' }).click()
  await expect(cheer(page)).toHaveText('')
  await expect(page.locator('canvas')).toHaveCount(0)

  await home.owner.rpc('undo_approval', { p_task_id: task })
  await expect(balances(page)).toContainText('60 🪙')
  await noa.rpc('submit_task', { p_task_id: task })
  await approve(home, task)
  await expect(balances(page)).toContainText('70 🪙')
  await page.waitForTimeout(300)
  await expect(cheer(page)).toHaveText('')
})

test('what was approved meanwhile is told at the next opening, with a new level and badges', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  await open(page, noa)
  await recorded(page, noa)
  await page.goto('about:blank')
  for (const [name, value, kind] of [['א', 25, 'כביסה'], ['ב', 20, 'מטבח'], ['ג', 10, 'ניקיון']] as const)
    await approve(home, await finished(home, noa, name, value, kind))
  await page.goto('/')
  const said = cheer(page).getByRole('status')
  await expect(said).toContainText('בזמן שלא היית: 3 מטלות אושרו, 55 מטבעות')
  await expect(said).toContainText('עלית לרמה 2')
  await expect(said).toContainText('מטלה ראשונה')
  await expect(said).toContainText('3 סוגי מטלות')
  // It goes by itself.
  await expect(cheer(page)).toHaveText('', { timeout: 9000 })
  await page.reload()
  await recorded(page, noa)
  await page.waitForTimeout(500)
  await expect(cheer(page)).toHaveText('')
})

test('while the app is out of sight nothing is celebrated, and on return it is', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  const task = await finished(home, noa, 'קיפול כביסה')
  await open(page, noa)
  await recorded(page, noa)
  await show(page, 'hidden')
  await approve(home, task)
  await expect(balances(page)).toContainText('10 🪙')
  await page.waitForTimeout(300)
  await expect(cheer(page)).toHaveText('')
  await show(page, 'visible')
  await expect(cheer(page)).toContainText('בזמן שלא היית: המטלה קיפול כביסה אושרה, 10 מטבעות')
  await expect(page.locator('canvas')).toHaveCount(1)
  await show(page, 'hidden')
  await expect(page.locator('canvas')).toHaveCount(0)
})

test('an open dialog keeps its focus, and the celebration comes after it', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  const task = await finished(home, noa, 'קיפול כביסה')
  await open(page, noa)
  await recorded(page, noa)
  await hero(page).getByRole('button', { name: 'לבחור תמונה' }).click()
  const fox = dialog(page).getByRole('button', { name: 'שועל' })
  await fox.focus()
  await approve(home, task)
  await expect(balances(page)).toContainText('10 🪙')
  await page.waitForTimeout(300)
  await expect(cheer(page)).toHaveText('')
  await expect(fox).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(cheer(page)).toContainText('קיפול כביסה')
  // Nor does it take the focus from where the dialog left it.
  await expect(hero(page).getByRole('button', { name: 'לבחור תמונה' })).toBeFocused()
})

test('no motion for those who asked for less', async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const home = await makeHome(request)
  const [noa] = home.kids
  const task = await finished(home, noa, 'קיפול כביסה')
  await open(page, noa)
  await recorded(page, noa)
  await approve(home, task)
  await expect(cheer(page)).toContainText('קיפול כביסה')
  await expect(page.locator('canvas')).toHaveCount(0)
})

test('brothers and sisters who share a phone each have their own celebrations', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay] = home.kids
  for (const who of [noa, itay]) {
    await open(page, who)
    await recorded(page, who)
  }
  await approve(home, await finished(home, noa, 'קיפול כביסה'))
  await page.waitForTimeout(500)
  await expect(cheer(page)).toHaveText('')
  await open(page, noa)
  await expect(cheer(page)).toContainText('קיפול כביסה')
})

test('with the storage full, all works and nothing repeats while the app is open', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  const task = await finished(home, noa, 'קיפול כביסה')
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (k, v) {
      if (/^hc\.(seen|goal)/.test(k)) throw new DOMException('full', 'QuotaExceededError')
      set.call(this, k, v)
    }
  })
  await open(page, noa)
  await expect(balances(page)).toBeVisible()
  await page.waitForTimeout(500)
  await approve(home, task)
  await expect(cheer(page)).toContainText('קיפול כביסה')
  await cheer(page).getByRole('button', { name: 'סגירה' }).click()
  await finished(home, noa, 'שטיפת כלים')
  await expect(card(page, 'שטיפת כלים')).toBeVisible()
  await page.waitForTimeout(300)
  await expect(cheer(page)).toHaveText('')
})

for (const how of ['by a tap', 'by itself'] as const) {
  test(`a celebration that closed ${how} leaves what was under it alone for a moment`, async ({ page, request }) => {
    const home = await makeHome(request)
    const [noa] = home.kids
    const task = await finished(home, noa, 'קיפול כביסה')
    for (let i = 1; i <= 8; i++) await home.addTask({ name: `מטלה ${i}` })
    await open(page, noa)
    await recorded(page, noa)
    await approve(home, task)
    await expect(cheer(page)).toContainText('קיפול כביסה')
    // "אני על זה!" is brought to lie right under the ✕.
    const cross = cheer(page).getByRole('button', { name: 'סגירה' })
    await page.waitForTimeout(700)
    const at = await cross.boundingBox().then(b => ({ x: b!.x + b!.width / 2, y: b!.y + b!.height / 2 }))
    const claim = card(page, 'מטלה 3').getByRole('button', { name: 'אני על זה!' })
    await claim.evaluate((e, y) => { const b = e.getBoundingClientRect(); scrollBy(0, b.top + b.height / 2 - y) }, at.y)
    if (how === 'by a tap') await page.touchscreen.tap(at.x, at.y)
    await page.waitForFunction(() => !document.querySelector('.cheer-close'), null, { polling: 'raf', timeout: 9000 })
    if (how === 'by a tap') await page.waitForTimeout(120)
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.textContent, at)).toBe('אני על זה!')
    await page.touchscreen.tap(at.x, at.y)
    await page.waitForTimeout(500)
    const taken = () => home.sql(`select name from public.tasks where status = 'claimed'`)
    expect(await taken()).toEqual([])
    // And then it can be pressed again.
    await page.touchscreen.tap(at.x, at.y)
    await expect.poll(taken).toEqual([{ name: 'מטלה 3' }])
  })
}

test('a celebration waits for whoever left in the middle of it', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  const task = await finished(home, noa, 'קיפול כביסה')
  await open(page, noa)
  await recorded(page, noa)
  await approve(home, task)
  await expect(cheer(page)).toContainText('קיפול כביסה')
  await show(page, 'hidden')
  await page.waitForTimeout(6500)
  await show(page, 'visible')
  await page.waitForTimeout(1000)
  await expect(cheer(page)).toContainText('קיפול כביסה')
  await expect(cheer(page)).toHaveText('', { timeout: 7000 })
})

test('the first place stands out, also when it is shared', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay, mia] = home.kids
  await home.give(20, noa)
  await home.give(5, itay)
  await open(page, noa, 'champions')
  const rows = region(page, 'הדירוג').getByRole('listitem')
  const big = async (n: number) => (await rows.nth(n).locator('.avatar').boundingBox())!.width > 50
  await expect(rows.first()).toContainText('מקום 1')
  await expect(rows.first()).not.toContainText('תיקו')
  expect([await big(0), await big(1), await big(2)]).toEqual([true, false, false])
  await home.give(20, mia)
  await page.reload()
  await expect(rows.nth(1)).toContainText('תיקו')
  await expect(rows.nth(0)).toContainText('תיקו')
  expect([await big(0), await big(1), await big(2)]).toEqual([true, true, false])
})

test('one\'s own place in the ranking says so, not by colour alone', async ({ page, request }) => {
  const home = await makeHome(request)
  const [noa, itay, mia] = home.kids
  for (const kid of [noa, itay]) await home.give(20, kid)
  await home.give(5, mia)
  const rows = region(page, 'הדירוג').getByRole('listitem')
  for (const [who, name] of [[noa, 'נועה'], [mia, 'מיה']] as const) {
    await open(page, who, 'champions')
    await expect(rows).toHaveCount(3)
    await expect(rows.filter({ hasText: 'זה המקום שלך' })).toHaveCount(1)
    await expect(rows.filter({ hasText: 'זה המקום שלך' })).toContainText(name)
  }
  await open(page, home.owner, 'champions')
  await expect(rows).toHaveCount(3)
  await expect(rows.filter({ hasText: 'זה המקום שלך' })).toHaveCount(0)
})

// ------------------------------------------------------------------------- badges

test('badges: those that were won, and what is missing for the others', async ({ page, request, browser }) => {
  const home = await makeHome(request)
  const [noa] = home.kids
  await approve(home, await finished(home, noa, 'קיפול כביסה'))
  await open(page, noa, 'champions')
  const mine = region(page, 'ההישגים שלי')
  await expect(mine.getByRole('listitem')).toHaveCount(12)
  await expect(mine.getByRole('listitem').filter({ hasText: 'מטלה ראשונה' })).toContainText('הושג')
  const ten = mine.getByRole('listitem').filter({ hasText: '👏' })
  await expect(ten).toContainText('עוד 9')
  await expect(ten).not.toContainText('הושג')
  await expect(mine).toContainText('1 מתוך 12')

  const parent = await phoneOf(browser, home.owner)
  await parent.goto('/?tab=champions')
  const all = region(parent, 'ההישגים')
  await expect(all.getByRole('listitem')).toHaveCount(3)
  await expect(all.getByRole('listitem').filter({ hasText: 'נועה' })).toContainText('1 מתוך 12')
})

// ------------------------------------------------------------------------- old states, large text

test('a state kept by the version before opens', async ({ page, request, context }) => {
  const errors: Error[] = []
  page.on('pageerror', e => errors.push(e))
  const home = await makeHome(request)
  const [noa] = home.kids
  await home.addPrize({ name: 'גלידה', kind: 'personal', price: 30 })
  await finished(home, noa, 'קיפול כביסה')
  await open(page, noa)
  await recorded(page, noa)
  // Whatever is still on its way arrives first.
  await page.waitForTimeout(500)
  await page.route('**/rpc/get_state', r => r.abort())
  // As it was: without avatars, goals and statistics.
  await page.evaluate(id => {
    const kept = JSON.parse(localStorage.getItem('hc.state.v3')!)
    delete kept.state.stats
    delete kept.state.goalPrizeId
    for (const m of kept.state.members) delete m.avatar
    localStorage.setItem('hc.state.v3', JSON.stringify(kept))
    localStorage.removeItem(`hc.seen.${id}`)
  }, noa.memberId)
  await page.reload()
  await expect(hero(page)).toContainText('רמה 1')
  for (const tab of ['היכל הפרסים', 'אלופים', 'לוח']) await page.getByRole('link', { name: tab }).click()
  await expect(card(page, 'קיפול כביסה')).toBeVisible()
  expect(await page.evaluate(id => localStorage.getItem(`hc.seen.${id}`), noa.memberId)).toBeNull()
  expect(errors).toEqual([])
})

test('at 320px and with letters twice as large, nothing sticks out', async ({ page, request }) => {
  const home = await makeHome(request, ['אביגיל-שושנה בת-ציון', 'איתי'])
  const [a, b] = home.kids
  await home.give(99999, a)
  await home.give(99999)
  const goal = await home.addPrize({ name: 'יוגורט קפוא עם כל התוספות שיש בעולם', kind: 'personal', price: 100000 })
  await home.addPrize({ name: 'ערב משחקי קופסה עם כל המשפחה המורחבת', kind: 'family', price: 100000 })
  await home.addPrize({ name: 'ערב סרט', kind: 'family', price: 10 })
  await a.rpc('set_goal', { p_prize_id: goal })
  await home.addTask({ name: 'קיפול וסידור כל הכביסה של כל המשפחה', personalValue: 9999, groupValue: 9999, category: 'קיפולוסידורהכביסההגדולה' })
  const mine = await home.addTask({ name: 'שטיפת כל הכלים שנשארו מאתמול', personalValue: 9999, groupValue: 9999 })
  await a.rpc('claim_task', { p_task_id: mine })
  await approve(home, await finished(home, b, 'פינוי מדיח'))
  await page.setViewportSize({ width: 320, height: 640 })
  for (const who of [a, home.owner]) {
    await signIn(page.context(), who)
    for (const tab of ['board', 'prizes', 'champions']) {
      await page.goto(`/?tab=${tab}`)
      await page.addStyleTag({ content: 'html { font-size: 200% }' })
      await expect(page.locator('main section').first()).toBeVisible()
      const out = await page.evaluate(() => [...document.querySelectorAll('main *, nav *')].filter(e => {
        const box = e.getBoundingClientRect()
        // The window itself widens with what sticks out, by as much as that is.
        return !e.closest('.sr-only') && box.width > 0 && (box.width > 320 || box.left < -0.5 || box.right > innerWidth + 0.5 || e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0)
      }).map(e => `${e.className} ${e.textContent}`))
      expect(out, tab).toEqual([])
      expect(await page.evaluate(() => document.documentElement.scrollWidth), tab).toBe(320)
    }
  }
})
