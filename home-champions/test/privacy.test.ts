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

test('it says what stays longer than one would think', () => {
  // Supabase makes the user when the code is asked for.
  expect(read('src/api.ts')).toContain('create_user: true')
  expect(text).toContain('הכתובת נשמרת כבר כשמבקשים קוד, גם אם לא מקלידים אותו ולא יוצרים משתמש')
  // Cleared by app.bad_code alone, and only its caller's.
  expect(migrations.match(/delete from public\.code_attempts/g)).toHaveLength(1)
  expect(text).toContain('נמחק רק אם אותו משתמש טועה שוב, ולכן הוא יכול להישאר תמיד')
})

/** For each thing that the app keeps on the phone, what the page calls it. */
const ON_PHONE: Record<string, string> = {
  'hc.auth': 'החיבור לאפליקציה', 'hc.state.v3': 'המידע האחרון שהוצג', 'hc.username': 'שם המשתמש האחרון',
  'hc.code': 'הכתובת שאליה נשלח', 'hc.seen.': 'מה כבר נחגג', 'hc.goal.': 'הפרס שחוסכים אליו',
  'hc.push.off': 'העדפות קטנות', 'hc.push.dismissed': 'העדפות קטנות', 'hc.push.serves': 'העדפות קטנות',
  'hc.showCode': 'העדפות קטנות', 'hc.google': 'באמצע כניסה עם Google', 'hc.outside': 'העדפות קטנות',
  // Against the pretended server only.
  'hc.devUser': '', 'hc.dev-verifier.': ''
}

test('everything that the phone keeps is on the page', () => {
  const src = readdirSync(join(root, 'src'), { recursive: true }).map(String).filter(f => /\.tsx?$/.test(f))
    .map(f => read(`src/${f}`)).join('\n')
  const names = new Set([...src.matchAll(/['`](hc\.[\w.-]+)/g)].map(m => m[1]))
  expect([...names].sort()).toEqual(Object.keys(ON_PHONE).sort())
  for (const said of Object.values(ON_PHONE)) expect(text).toContain(said)
  expect(text).toContain('נשארים בטלפון גם אחרי ההתנתקות')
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
