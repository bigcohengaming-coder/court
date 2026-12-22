// The SQL that README.md tells parents to paste, run as it is written there.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db } from './db'

const readme = readFileSync(join(import.meta.dirname, '../README.md'), 'utf8')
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

test('the password snippet changes that account\'s password only', async () => {
  await db.sql('alter table auth.users add column email text, add column encrypted_password text')
  await db.sql(`insert into auth.users values (gen_random_uuid(), 'mom@example.com', 'old'), (gen_random_uuid(), 'other@example.com', 'old')`)
  await db.sql(fill(forTable('auth.users'), 'new-password', 'mom@example.com'))
  const rows = await db.sql(`select email, encrypted_password = extensions.crypt('new-password', encrypted_password) as fits
    from auth.users where encrypted_password <> 'old'`)
  expect(rows).toEqual([{ email: 'mom@example.com', fits: true }])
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
