// What public/privacy.html says, against the code. A page that is wrong is worse than none.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const root = join(import.meta.dirname, '..')
const read = (file: string) => readFileSync(join(root, file), 'utf8')
const migrations = readdirSync(join(root, 'supabase/migrations')).sort()
  .map(file => read(`supabase/migrations/${file}`)).join('\n')
const page = read('public/privacy.html')
const text = page.replace(/<(style|script)[\s\S]*?<\/\1>|<[^>]+>/g, ' ').replace(/\s+/g, ' ')

/** For each table, what the page calls the things in it. */
const KEPT: Record<string, string[]> = {
  households: ['שם הבית', 'שעות התזכורות', 'קוד ההצטרפות', 'הקוד הסודי של ההורים'],
  members: ['השם', 'הורה או ילד', 'לשון הפנייה', 'הדמות'],
  accounts: ['שם המשתמש'],
  chores: ['המטלות'], tasks: ['מי עשה כל מטלה ומתי', 'הערות של הורים'],
  ledger: ['המטבעות'], prizes: ['הפרסים'], purchases: ['הקניות'], purchase_votes: ['ההצבעות'],
  week_results: ['תוצאות של כל שבוע'], titles: ['התארים'],
  task_photos: ['תמונות'],
  notifications: ['נוסח ההתראות'], push_subscriptions: ['הכתובת של הטלפון בשירות ההתראות'],
  sign_in_attempts: ['ניסיונות כניסה'], code_attempts: ['קוד הצטרפות שגוי'], address_attempts: ['כתובת הרשת'],
  parent_sessions: ['עד מתי אזור ההורים פתוח'],
  // The server's own keys, and nobody's.
  push_config: []
}

test('everything that the database keeps is on the page', () => {
  const made = [...migrations.matchAll(/^create table (?:public|app)\.(\w+)/gm)].map(m => m[1])
  const gone = [...migrations.matchAll(/^drop table (?:public|app)\.(\w+)/gm)].map(m => m[1])
  expect(Object.keys(KEPT).sort()).toEqual(made.filter(name => !gone.includes(name)).sort())
  for (const said of Object.values(KEPT).flat()) expect(text).toContain(said)
})

test('the times are those of the code', () => {
  const within = (what: RegExp) => migrations.match(what)?.[1]
  expect(within(/f\.created_at < now\(\) - interval '(\d+) days'/)).toBe('14')
  expect(text).toContain('אחרי 14 יום')
  expect(within(/public\.notifications where created_at < now\(\) - interval '(\d+) days'/)).toBe('30')
  expect(text).toContain('נמחק אחרי 30 יום')
})

test('it says who is behind it, who carries what, how to ask, and since when', () => {
  for (const said of ['Supabase', 'Render', 'Gmail', 'Google', 'Apple', 'באיחוד האירופי', 'אין פרסומות', 'עודכן ב-25 בדצמבר 2026'])
    expect(text).toContain(said)
  expect(page).toContain('<a href="mailto:housechamiponsgame@gmail.com"><bdi dir="ltr">housechamiponsgame@gmail.com</bdi></a>')
  // It tells what is done, and does not judge it by any law.
  expect(text).not.toMatch(/GDPR|COPPA|תקנות|בהתאם לחוק|על פי חוק/)
})

test('it brings nothing from anywhere, and keeps nothing', () => {
  expect(page).not.toMatch(/https?:|\ssrc=|@import|url\(|<link|localStorage|cookie|fetch\(/i)
})
