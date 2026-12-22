import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

const config = async () => (await db.sql('select * from app.push_config'))[0]
const check = (p_secret: unknown) => db.service('check_send_secret', { p_secret })
const keys = () => db.service('get_vapid_keys')
const store = (p_public: string, p_private: string) => db.service('store_vapid_keys', { p_public, p_private })

test('there is one row, with a long secret of its own that only it matches', async () => {
  expect(await db.sql('select * from app.push_config')).toHaveLength(1)
  const { send_secret } = await config()
  expect(send_secret).toMatch(/^[0-9a-f]{64}$/)
  expect(await check(send_secret)).toBe(true)
  for (const wrong of [send_secret.slice(1), send_secret + '0', '', null]) expect(await check(wrong)).toBe(false)
  await expect(db.sql('insert into app.push_config default values')).rejects.toThrow()
})

test('the first VAPID pair stored is the one everybody gets', async () => {
  expect(await keys()).toBeNull()
  expect(await store('pub-1', 'priv-1')).toEqual({ publicKey: 'pub-1', privateKey: 'priv-1' })
  expect(await store('pub-2', 'priv-2')).toEqual({ publicKey: 'pub-1', privateKey: 'priv-1' })
  expect(await keys()).toEqual({ publicKey: 'pub-1', privateKey: 'priv-1' })
})

test('two runs storing at once agree', async () => {
  const both = await Promise.all([store('a', 'a-private'), store('b', 'b-private')])
  expect(both[0]).toEqual(both[1])
  expect(await keys()).toEqual(both[0])
})

test('half a pair is refused', async () => {
  await expect(store('', 'x')).rejects.toThrow('BAD_INPUT')
  await expect(store('x', null as any)).rejects.toThrow('BAD_INPUT')
  expect(await keys()).toBeNull()
})

test('the state carries the public key, and nothing else of the config', async () => {
  const { owner, kids: [a] } = await makeHome(db, ['נועה'])
  expect((await a.rpc('get_state')).vapidPublicKey).toBeNull()
  await store('the-public-key', 'the-private-key')
  const { send_secret } = await config()
  for (const who of [owner, a]) {
    const state = await who.rpc('get_state')
    expect(state.vapidPublicKey).toBe('the-public-key')
    for (const hidden of ['the-private-key', send_secret]) expect(JSON.stringify(state)).not.toContain(hidden)
  }
  const backup = JSON.stringify(await owner.rpc('export_household'))
  for (const hidden of ['the-public-key', 'the-private-key', send_secret]) expect(backup).not.toContain(hidden)
})

test('the config and its functions are closed to users', async () => {
  const { owner } = await makeHome(db, [])
  for (const [fn, args, sql] of [
    ['check_send_secret', { p_secret: 'x' }, `'x'`],
    ['get_vapid_keys', {}, ''],
    ['store_vapid_keys', { p_public: 'x', p_private: 'y' }, `'x', 'y'`]
  ] as const) {
    await expect(owner.rpc(fn, args)).rejects.toThrow('permission denied')
    await expect(db.sqlAs('anon', `select public.${fn}(${sql})`)).rejects.toThrow('permission denied')
  }
  for (const role of ['anon', 'authenticated', 'service_role'])
    await expect(db.sqlAs(role, 'select * from app.push_config')).rejects.toThrow('permission denied')
})

// ------------------------------------------------------------------------- cron.sql

// pg_cron and pg_net are not installed here, so their functions are stood in for.
const CRON_STUBS = `
  create schema cron;
  create table cron.job (jobname text primary key, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns void language sql as
    $$ insert into cron.job values (n, s, c) on conflict (jobname) do update set schedule = s, command = c $$;
  create schema net;
  create table net.posted (url text, headers jsonb);
  create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns bigint
    language sql as $$ insert into net.posted values (url, headers); select 1::bigint $$;`

const cronSql = () => readFileSync(join(import.meta.dirname, '../../supabase/cron.sql'), 'utf8')
  .replace(/^create extension .*$/gm, '')

async function scheduled() {
  await db.sql(CRON_STUBS)
  await db.sql(cronSql())
  await db.sql(cronSql())  // safe to run again
  const jobs = await db.sql('select * from cron.job order by jobname')
  const send = jobs.find(j => j.jobname === 'home-champions-send-push')!.command
  return {
    jobs,
    async posted() {
      await db.sql('delete from net.posted')
      await db.sql(send)
      return db.sql('select * from net.posted')
    }
  }
}

test('cron.sql schedules both jobs, and calls the function until it has made its keys', async () => {
  const { jobs, posted } = await scheduled()
  expect(jobs.map(j => [j.jobname, j.schedule])).toEqual([
    ['home-champions-schedule', '*/5 * * * *'], ['home-champions-send-push', '* * * * *']])
  const { function_url, send_secret } = await config()
  expect(function_url).toMatch(/^https:\/\/[a-z]+\.supabase\.co\/functions\/v1\/send-push$/)
  const [call, ...more] = await posted()
  expect(more).toEqual([])
  expect(call.url).toBe(function_url)
  expect(call.headers).toEqual({ 'Content-Type': 'application/json', 'x-send-secret': send_secret })
  expect(await check(call.headers['x-send-secret'])).toBe(true)
})

test('with keys in place, the function is called only when something waits', async () => {
  const { kids: [a] } = await makeHome(db, ['נועה'])
  const { posted } = await scheduled()
  await store('pub', 'priv')
  await db.sql('delete from public.notifications')
  expect(await posted()).toEqual([])
  await db.sql(`select app.notify(array[$1::uuid], 'good_news', 'שלום', 'תוכן')`, [a.memberId])
  expect(await posted()).toHaveLength(1)
  for (const done of [`sent_at = now()`, `sent_at = null, attempts = 5`, `attempts = 0, created_at = now() - interval '13 hours'`]) {
    await db.sql(`update public.notifications set ${done}`)
    expect(await posted()).toEqual([])
  }
})
