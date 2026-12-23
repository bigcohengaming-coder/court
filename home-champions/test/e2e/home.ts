// Builds a home through the dev server, so that a test can start on any of its phones.
import { randomUUID } from 'node:crypto'
import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test'

const api = () => process.env.HC_API_URL!
const GIRLS = ['נועה', 'מיה', 'אביגיל-שושנה בת-ציון']

export type Person = {
  userId: string
  memberId: string
  rpc<T = any>(name: string, args?: Record<string, unknown>): Promise<T>
}

export type Chore = { name: string; icon?: string; category?: string; personalValue?: number; groupValue?: number; buyoutPrice?: number }
export type Prize = { name: string; icon?: string; kind: 'personal' | 'family'; price: number }

/** An empty database, then a home with its owner (אמא, PIN 1234) and the named children. */
export async function makeHome(request: APIRequestContext, children = ['נועה', 'איתי', 'מיה']) {
  const post = async (path: string, data: unknown, headers: Record<string, string> = {}) => {
    const res = await request.post(api() + path, { data: data as object, headers })
    const body = await res.json()
    if (!res.ok()) throw new Error(`${path}: ${body.message}`)
    return body
  }
  const person = (): Person => {
    const userId = randomUUID()
    return { userId, memberId: '', rpc: (name, args = {}) => post(`/rpc/${name}`, args, { 'x-dev-user': userId }) }
  }
  const sql = <T = any>(text: string, params: unknown[] = []): Promise<T[]> => post('/test/sql', { sql: text, params })
  /** Someone with a username, which joining takes. */
  const member = async (username = `user-${randomUUID().slice(0, 13)}`) => {
    const who = person()
    await sql('insert into auth.users (id) values ($1)', [who.userId])
    await sql('insert into public.accounts (user_id, username) values ($1, $2)', [who.userId, username])
    return who
  }

  await post('/test/reset', {})
  const owner = person()
  const { join_code } = await owner.rpc('create_household', { p_name: 'משפחת כהן', p_owner_name: 'אמא', p_pin: '1234', p_username: 'mom' })
  await owner.rpc('parent_unlock', { p_pin: '1234' })
  owner.memberId = (await owner.rpc('get_state')).me.id

  const kids: Person[] = []
  for (const name of children) {
    const kid = await member()
    await kid.rpc('join_household', { p_code: join_code, p_name: name })
    kid.memberId = (await sql('select id from public.members where user_id = $1', [kid.userId]))[0].id
    await owner.rpc('decide_member', { p_member_id: kid.memberId, p_approve: true, p_role: 'child', p_gender: GIRLS.includes(name) ? 'female' : 'male' })
    kids.push(kid)
  }

  /** Puts a one-off task on the board and returns its id. */
  async function addTask({ name, icon = '🧺', category = 'כביסה', personalValue = 10, groupValue = 5, buyoutPrice }: Chore) {
    const id = await owner.rpc<string>('save_chore', {
      p: { name, icon, category, personalValue, groupValue, buyoutPrice, recurrence: 'once' }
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

  return { owner, kids, member, sql, addTask, addPrize, give }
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

// ------------------------------------------------------------------------- the opening screens

export const PASSWORD = 'password-123'

/** Fills in the new user's form, from wherever it is offered, and goes on to the choice. */
export async function newUser(page: Page, { name = 'נועה', username = 'noa', password = PASSWORD } = {}) {
  await page.getByRole('button', { name: 'יצירת משתמש חדש' }).click()
  await page.getByLabel('השם שלך').fill(name)
  await page.getByLabel('שם משתמש').fill(username)
  await page.getByLabel('סיסמה').fill(password)
  await page.getByRole('button', { name: 'להמשיך' }).click()
}

export async function enter(page: Page, login: string, password = PASSWORD) {
  await page.getByLabel('שם משתמש או אימייל').fill(login)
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
