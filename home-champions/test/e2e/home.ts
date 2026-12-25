// Builds a home through the dev server, so that a test can start on any of its phones.
import { randomUUID } from 'node:crypto'
import { expect, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'

const api = () => process.env.HC_API_URL!
const GIRLS = ['נועה', 'מיה', 'אביגיל-שושנה בת-ציון']

export type Person = {
  userId: string
  memberId: string
  rpc<T = any>(name: string, args?: Record<string, unknown>): Promise<T>
}

export type Chore = { name: string; icon?: string; category?: string; personalValue?: number; groupValue?: number; buyoutPrice?: number; needsPhoto?: boolean }
export type Prize = { name: string; icon?: string; kind: 'personal' | 'family'; price: number }

/** An empty database, then a home with its owner (אמא, PIN 1234) and the named children. */
export async function makeHome(request: APIRequestContext, children = ['נועה', 'איתי', 'מיה']) {
  const post = async (path: string, data: unknown, headers: Record<string, string> = {}) => {
    const res = await request.post(api() + path, { data: data as object, headers })
    const body = await res.json()
    if (!res.ok()) throw new Error(`${path}: ${body.message}`)
    return body
  }
  const person = (userId: string): Person => {
    return { userId, memberId: '', rpc: (name, args = {}) => post(`/rpc/${name}`, args, { 'x-dev-user': userId }) }
  }
  const sql = <T = any>(text: string, params: unknown[] = []): Promise<T[]> => post('/test/sql', { sql: text, params })
  /** Someone with an account, which joining and opening take. With a password they can also sign in. */
  const member = async (username = `user-${randomUUID().slice(0, 13)}`, password?: string) =>
    person((await post('/test/user', { username, password })).userId)

  await post('/test/reset', {})
  const owner = await member('mom')
  const { join_code } = await owner.rpc('create_household', { p_name: 'משפחת כהן', p_owner_name: 'אמא', p_pin: '1234' })
  await owner.rpc('parent_unlock', { p_pin: '1234' })
  owner.memberId = (await owner.rpc('get_state')).me.id

  /** Lets someone into the home. */
  async function admit(who: Person, name: string, role: 'child' | 'parent' = 'child') {
    await who.rpc('join_household', { p_code: join_code, p_name: name })
    who.memberId = (await sql('select id from public.members where user_id = $1', [who.userId]))[0].id
    await owner.rpc('decide_member', { p_member_id: who.memberId, p_approve: true, p_role: role,
      p_gender: role === 'parent' ? null : GIRLS.includes(name) ? 'female' : 'male' })
    return who
  }
  const kids: Person[] = []
  for (const name of children) kids.push(await admit(await member(), name))

  /** Puts a one-off task on the board and returns its id. */
  async function addTask({ name, icon = '🧺', category = 'כביסה', personalValue = 10, groupValue = 5, buyoutPrice, needsPhoto }: Chore) {
    const id = await owner.rpc<string>('save_chore', {
      p: { name, icon, category, personalValue, groupValue, buyoutPrice, needsPhoto, recurrence: 'once' }
    })
    return (await sql<{ id: string }>('select id from public.tasks where chore_id = $1', [id]))[0].id
  }

  const addPrize = ({ name, icon = '🎁', kind, price }: Prize) =>
    owner.rpc<string>('save_prize', { p: { name, icon, kind, price } })

  /** Coins straight into the ledger. With no child they go to the family pot. */
  const give = (amount: number, kid?: Person) => sql(`insert into public.ledger
      (household_id, wallet, member_id, amount, kind, week_start)
    select household_id, $2, $3, $1, 'earn', app.week_of(now()) from public.members where id = $4`,
    [amount, kid ? 'personal' : 'group', kid?.memberId ?? null, owner.memberId])

  /** As a parent gives a task to a child. */
  const assign = (task: string, kid: Person) => owner.rpc('assign_task', { p_task_id: task, p_member_id: kid.memberId })
  return { owner, kids, member, admit, joinCode: join_code as string, sql, addTask, assign, addPrize, give }
}

/** Makes the context that person's phone. */
export const signIn = (context: BrowserContext, who: Person) => context.addInitScript(user => {
  localStorage.setItem('hc.devUser', user)
}, JSON.stringify({ id: who.userId }))

export async function phoneOf(browser: Browser, who: Person) {
  const context = await browser.newContext()
  await signIn(context, who)
  return context.newPage()
}

// ------------------------------------------------------------------------- the parents' area

/** To one of the four parts: אישורים, מטלות, פרסים, בית. */
export const toPart = (page: Page, name: string) =>
  page.getByRole('group', { name: 'חלקי האזור' }).getByRole('button', { name }).click()

/** Opens a chore, a prize or a member in its list, for the buttons in it. */
export async function unfold(entry: Locator) {
  await expect(entry).toBeVisible()
  const details = entry.locator('details')
  if (await details.getAttribute('open') === null) await entry.locator('summary').click()
  return entry
}

// ------------------------------------------------------------------------- the opening screens

export const PASSWORD = 'password-123'

/** What a person would read in the mail (test/dev-server.ts). */
export async function mailed(page: Page, email = 'noa@example.com'): Promise<string> {
  return (await (await page.request.post(`${api()}/test/code`, { data: { email } })).json()).code
}
/** Moves the time that codes go by, on the server only. */
export const later = (page: Page, seconds: number) => page.request.post(`${api()}/test/later`, { data: { seconds } })

/** Asks for a code, and stops where it is typed. */
export async function askCode(page: Page, email = 'noa@example.com') {
  // Somebody may have asked just now.
  await later(page, 60)
  await page.getByLabel('כתובת מייל').fill(email)
  await page.getByRole('button', { name: 'לשלוח לי קוד' }).click()
  await expect(page.getByLabel('הקוד מהמייל')).toBeVisible()
}
export async function typeCode(page: Page, code: string) {
  await page.getByLabel('הקוד מהמייל').fill(code)
  await page.getByRole('button', { name: 'להמשיך', exact: true }).click()
}
/** From the screen that asks for the address, as that person. */
export async function withCode(page: Page, email = 'noa@example.com') {
  await askCode(page, email)
  await typeCode(page, await mailed(page, email))
}

/** To the pretended Google (test/dev-server.ts) and back, as that person. */
export async function withGoogle(page: Page, email = 'noa@example.com', name = 'נועה כהן') {
  await page.getByRole('button', { name: 'להמשיך עם Google' }).click()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Name').fill(name)
  await page.getByRole('button', { name: 'Continue' }).click()
}

/** Makes a new user, from the first screen, and goes on to the choice. */
export async function newUser(page: Page, { name = 'נועה', username = 'noa', password = PASSWORD, email = 'noa@example.com' } = {}) {
  await page.getByRole('button', { name: 'יצירת משתמש חדש' }).click()
  await withCode(page, email)
  await fillUser(page, { name, username, password })
}

export async function fillUser(page: Page, { name = 'נועה', username = 'noa', password = PASSWORD } = {}) {
  await page.getByLabel('השם שלך').fill(name)
  await page.getByLabel('שם משתמש').fill(username)
  await page.getByLabel('סיסמה').fill(password)
  await page.getByRole('button', { name: 'ליצור משתמש' }).click()
}

/** Signs out from the board, which every member has. */
export async function leave(page: Page) {
  await page.getByRole('button', { name: 'התנתקות' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'להתנתק' }).click()
}

export async function enter(page: Page, login: string, password = PASSWORD) {
  await page.getByLabel('שם משתמש').fill(login)
  await page.getByLabel('סיסמה').fill(password)
  await page.getByRole('button', { name: 'כניסה', exact: true }).click()
}

/** The next such call to the account function reaches the server, and its answer is dropped. */
export async function dropAccountAnswer(page: Page, action: string) {
  let dropped = false
  await page.route('**/functions/v1/account', async route => {
    if (dropped || route.request().postDataJSON().action !== action) return route.fallback()
    dropped = true
    await route.fetch()
    await route.abort('internetdisconnected')
  })
}
