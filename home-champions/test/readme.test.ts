// The SQL that README.md tells parents to paste, run as it is written there.
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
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

/** Two members with passwords, as Supabase keeps them, and somebody who has no username yet. */
async function passwords() {
  await db.sql('alter table auth.users add column encrypted_password text')
  for (const username of ['mom', 'אבא']) await db.member(username)
  await db.register(randomUUID())
  await db.sql(`update auth.users set encrypted_password = 'old'`)
  return () => db.sql(`select a.username as login, u.encrypted_password = extensions.crypt('new-password', u.encrypted_password) as fits
    from auth.users u left join public.accounts a on a.user_id = u.id where u.encrypted_password <> 'old'`)
}

test.each([['mom', 'mom'], [' Mom ', 'mom'], ['אבא', 'אבא']])(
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
  for (const gone of ['בדקו את המייל', 'אישרתי', 'עם האימייל', 'קוד כניסה', 'כניסה להורה שפתח את הבית', 'מצטרפים לבית״']) expect(readme).not.toContain(gone)
  const app = ['Welcome', 'Enter', 'Account', 'Install', 'Parents', 'Board', 'PhotoSubmit'].map(f => read(`src/screens/${f}.tsx`)).join() +
    ['Approvals', 'Chores', 'Members', 'Settings', 'Starter'].map(f => read(`src/parents/${f}.tsx`)).join() + read('src/ui.tsx')
  for (const name of ['יצירת משתמש חדש', 'כבר יש לי משתמש', 'פותחים בית חדש', 'מצטרפים עם קוד', 'לבקש להצטרף', 'לשלוח לי קוד', 'קוד למייל', 'לשלוח קוד חדש', 'כתובת אחרת', 'כבר הגיע אליי קוד', 'להמשיך עם Google', 'ליצור משתמש',
    'לפתוח את הבית', 'לשתף את הקוד', 'להצטרף שוב', 'המשתמש שלי',
    'התנתקות', 'בני הבית', 'סיסמה חדשה', 'להחליף סיסמה', 'הוסרו מהבית',
    'להעתיק את הקוד', 'אישורים', 'מתחילים כאן', 'רשימה מוכנה', 'אושרו בשבוע האחרון', 'לבטל אישור', 'פרטים ותזכורות', 'הקוד הסודי', 'להוריד גיבוי',
    'בוצע, עם תמונה', 'לצלם שוב', 'לבקש תמונה', 'לראות']) {
    expect(readme, name).toContain(name)
    expect(app, name).toContain(name)
  }
})

test('the guide says how mail is set up, with a code and no link, before the site goes up', () => {
  const mail = readme.slice(readme.indexOf('**מיילים עם קוד:**')).split('**בדיקה:**')[0]
  for (const said of ['smtp.gmail.com', '465', 'Confirm sign up', 'Magic link', '{{ .Token }}', '{{ .ConfirmationURL }}', 'לא לכבות את Confirm email',
    'Allow new users to sign up', 'App password', '2.198.0']) expect(mail, said).toContain(said)
  // What is to be pasted into both templates.
  const html = [...mail.matchAll(/```html\n([\s\S]*?)```/g)].map(m => m[1])
  expect(html).toHaveLength(1)
  expect(html[0]).toContain('{{ .Token }}')
  expect(html[0]).not.toMatch(/URL|href|TokenHash/)
  const update = readme.slice(readme.indexOf('**בעדכון של פרויקט קיים:**')).split('\n')[0]
  const order = ['המיגרציות', 'המייל', 'קוד אחד אמיתי', 'האתר'].map(step => update.indexOf(step))
  expect(order).toEqual([...order].sort((a, b) => a - b))
  expect(order).not.toContain(-1)
})

test('the guide says how Google is set up', () => {
  const google = readme.slice(readme.indexOf('**כניסה עם Google:**')).split('**בדיקה:**')[0]
  for (const said of ['/auth/v1/callback', 'Client Secret', 'Test users', 'Redirect URLs']) expect(google, said).toContain(said)
  expect(readme).toContain('https://console.cloud.google.com/auth/audience')
})

test('the guide says that every migration is run', () => {
  const last = readdirSync(join(import.meta.dirname, '../supabase/migrations')).sort().at(-1)!
  expect(readme).toContain(`עד \`${last}\``)
})

test('the guide says what happens to the photos', () => {
  const photos = readme.slice(readme.indexOf('### תמונה של מטלה שהסתיימה')).split('\n## ')[0]
  for (const said of ['רק הורים', '14 יום', 'מיקום', 'לא נכנסת לגיבוי', 'לא אנשים',
    'בחלק מהטלפונים המצלמה עצמה שומרת עותק בגלריה']) expect(photos).toContain(said)
})

test('the guide says to back up before an update, and how a phone gets the new version', () => {
  const update = readme.slice(readme.indexOf('**בעדכון של פרויקט קיים:**')).split('\n')[0]
  expect(update).toContain('גיבוי')
  expect(update.indexOf('גיבוי')).toBeLessThan(update.indexOf('המיגרציות'))
  expect(readme).toMatch(/גרסה חדשה.*״לוח״.*יוצאים מהאפליקציה/s)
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
