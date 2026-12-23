// The SQL that README.md tells parents to paste, run as it is written there.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db } from './db'

const read = (file: string) => readFileSync(join(import.meta.dirname, '..', file), 'utf8')
const readme = read('README.md')
const snippets = [...readme.matchAll(/```sql\n([\s\S]*?)```/g)].map(m => m[1])
const forTable = (table: string) => {
  const found = snippets.filter(s => s.includes(table))
  expect(found, table).toHaveLength(1)
  return found[0]
}
/** Fills in what is between angle brackets, each of which is there once. */
function fill(sql: string, ...values: string[]) {
  expect(sql.match(/<[^>\n]+>/g)).toHaveLength(values.length)
  return values.reduce((s, v) => s.replace(/<[^>\n]+>/, v), sql)
}

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

test('every snippet is one of the two that are tested here', () => { expect(snippets).toHaveLength(2) })

/** Two members with passwords, as Supabase keeps them, and a parent who has not opened a home yet. */
async function passwords() {
  await db.sql('alter table auth.users add column encrypted_password text, add column email text')
  for (const username of ['mom', 'אבא']) await db.member(username)
  await db.register(DAD)
  await db.sql(`update auth.users set email = 'dad@home.example' where id = $1`, [DAD])
  await db.sql(`update auth.users set encrypted_password = 'old'`)
  return () => db.sql(`select coalesce(a.username, u.email) as login, u.encrypted_password = extensions.crypt('new-password', u.encrypted_password) as fits
    from auth.users u left join public.accounts a on a.user_id = u.id where u.encrypted_password <> 'old'`)
}

const DAD = randomUUID()
test.each([['mom', 'mom'], [' Mom ', 'mom'], ['אבא', 'אבא'], [' Dad@Home.example ', 'dad@home.example']])(
  'the password snippet, for ״%s״, changes the password of that user only', async (typed, login) => {
    const changed = await passwords()
    expect(await db.sql(fill(forTable('auth.users'), typed, 'new-password'))).toEqual([{ login }])
    expect(await changed()).toEqual([{ login, fits: true }])
  })

test('the password snippet changes nothing for an unknown user or a short password', async () => {
  const changed = await passwords()
  expect(await db.sql(fill(forTable('auth.users'), 'dad', 'new-password'))).toEqual([])
  expect(await db.sql(fill(forTable('auth.users'), 'mom', '1234567'))).toEqual([])
  expect(await changed()).toEqual([])
})

test('the guide names only what the app still has', () => {
  for (const gone of ['קוד כניסה', 'כניסה להורה שפתח את הבית', 'מצטרפים לבית״']) expect(readme).not.toContain(gone)
  const app = ['Welcome', 'Enter', 'Email', 'Account'].map(f => read(`src/screens/${f}.tsx`)).join() +
    read('src/parents/Members.tsx') + read('src/ui.tsx')
  for (const name of ['יצירת משתמש חדש', 'כבר יש לי משתמש', 'פותחים בית חדש', 'מצטרפים עם קוד', 'לבקש להצטרף', 'להמשיך',
    // TODO(google): the guide still tells of the confirmation email.
    'לפתוח את הבית', 'לשתף את הקוד', 'להצטרף שוב', 'המשתמש שלי',
    'התנתקות', 'בני הבית', 'סיסמה חדשה', 'להחליף סיסמה', 'הוסרו מהבית']) {
    expect(readme, name).toContain(name)
    expect(app, name).toContain(name)
  }
})

test('the PIN snippet sets a new PIN and clears the block', async () => {
  const { owner } = await makeHome(db, [])
  const unlock = (p_pin: string) => owner.rpc('parent_unlock', { p_pin })
  for (let i = 0; i < 5; i++) await unlock('0000')
  expect(await unlock('1234')).toEqual({ ok: false, reason: 'BLOCKED' })
  expect(await db.sql(fill(forTable('public.households'), '56789'))).toEqual([{ name: 'הבית' }])
  expect(await unlock('1234')).toEqual({ ok: false, reason: 'BAD_PIN' })
  expect(await unlock('56789')).toEqual({ ok: true })
})

test('the PIN snippet refuses what the app would refuse, and to guess between homes', async () => {
  const { owner } = await makeHome(db, [])
  for (const bad of ['123', '1234567', '12a4', ''])
    expect(await db.sql(fill(forTable('public.households'), bad)), bad).toEqual([])
  await makeHome(db, [])
  expect(await db.sql(fill(forTable('public.households'), '5678'))).toEqual([])
  expect(await owner.rpc('parent_unlock', { p_pin: '1234' })).toEqual({ ok: true })
})
