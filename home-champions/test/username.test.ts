import { afterAll, beforeAll, expect, test } from 'vitest'
import { cleanUsername } from '../src/username'
import { freshDb, type Db } from './db'

let db: Db
beforeAll(async () => { db = await freshDb() })
afterAll(() => db.close())

/** What the database, which decides, makes of it. */
const byDatabase = async (typed: string) => {
  try {
    return (await db.sql('select app.clean_username($1) as kept', [typed]))[0].kept
  } catch (e) {
    expect((e as Error).message).toBe('BAD_USERNAME')
    return null
  }
}

test.each([
  ['Noa', 'noa'], ['  נועה ', 'נועה'], ['\u00a0NOA.K-1_\n', 'noa.k-1_'], ['ｎｏａ１', 'noa1'], ['a'.repeat(20), 'a'.repeat(20)],
  ['', null], [' a ', null], ['a'.repeat(21), null], ['no a', null], ['noa@home', null], ['é1', null], ['שׁיר', null],
  ['נועה\u200f', null], ['noa\nb', null], ['noa\n', 'noa']
])('%j is read as the database reads it', async (typed, kept) => {
  expect(cleanUsername(typed)).toBe(kept)
  expect(await byDatabase(typed)).toBe(kept)
})
