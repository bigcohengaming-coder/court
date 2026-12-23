import { afterEach, beforeEach, expect, test } from 'vitest'
import { freshDb, makeHome, type Db } from '../db'

let db: Db
beforeEach(async () => { db = await freshDb() })
afterEach(() => db.close())

const member = async (of: { rpc(n: string): Promise<any> }, id: string) =>
  (await of.rpc('get_state')).members.find((m: any) => m.id === id)

async function pending() {
  const home = await makeHome(db, [])
  const u = await db.member()
  await u.rpc('join_household', { p_code: home.join_code, p_name: 'נועה' })
  const id = (await home.owner.rpc('get_state')).members.find((m: any) => m.status === 'pending').id as string
  return { ...home, id }
}

test('a child is approved as a boy or a girl, and nobody else has a gender', async () => {
  const { owner, id } = await pending()
  for (const p_gender of [null, 'other'])
    await expect(owner.rpc('decide_member', { p_member_id: id, p_approve: true, p_role: 'child', p_gender })).rejects.toThrow('BAD_INPUT')
  await expect(owner.rpc('decide_member', { p_member_id: id, p_approve: true, p_role: 'child' })).rejects.toThrow('BAD_INPUT')
  expect((await member(owner, id)).gender).toBeNull()
  await owner.rpc('decide_member', { p_member_id: id, p_approve: true, p_role: 'child', p_gender: 'female' })
  expect(await member(owner, id)).toMatchObject({ role: 'child', gender: 'female' })
  expect((await member(owner, owner.memberId)).gender).toBeNull()
})

test('a parent is approved without a gender, even if one is sent', async () => {
  const { owner, id } = await pending()
  await owner.rpc('decide_member', { p_member_id: id, p_approve: true, p_role: 'parent', p_gender: 'female' })
  expect(await member(owner, id)).toMatchObject({ role: 'parent', gender: null })
})

test('changing role or gender', async () => {
  const { owner, kids } = await makeHome(db, ['נועה'])
  const p_member_id = kids[0].memberId
  await expect(owner.rpc('set_member_role', { p_member_id, p_role: 'child' })).rejects.toThrow('BAD_INPUT')
  await owner.rpc('set_member_role', { p_member_id, p_role: 'child', p_gender: 'male' })
  expect((await member(owner, p_member_id)).gender).toBe('male')
  await owner.rpc('set_member_role', { p_member_id, p_role: 'parent' })
  expect(await member(owner, p_member_id)).toMatchObject({ role: 'parent', gender: null })
  await expect(owner.rpc('set_member_role', { p_member_id, p_role: 'child', p_gender: 'x' })).rejects.toThrow('BAD_INPUT')
})

test('a girl who became a parent is still the champion she was', async () => {
  const { owner, kids: [noa] } = await makeHome(db, ['נועה'])
  await db.sql(`update public.households set created_at = '2020-01-01'`)
  const chore = await owner.rpc('save_chore', { p: {
    name: 'כלים', icon: '🍽️', category: 'מטבח', personalValue: 1, groupValue: 1, recurrence: 'once' } })
  const [{ id: task }] = await db.sql('select id from public.tasks where chore_id = $1', [chore])
  await noa.rpc('claim_task', { p_task_id: task })
  await noa.rpc('submit_task', { p_task_id: task })
  await db.sql(`update public.tasks set submitted_at = '2026-03-03 12:00 Asia/Jerusalem'`)
  await owner.rpc('approve_task', { p_task_id: task })
  await db.service('run_schedule', { p_now: '2026-03-08 19:00 Asia/Jerusalem' })
  await owner.rpc('set_member_role', { p_member_id: noa.memberId, p_role: 'parent' })
  const { titles } = await owner.rpc('get_state')
  expect(titles.items).toContainEqual({ category: null, memberId: noa.memberId, gender: 'female' })
})

test('the old signatures are gone', async () => {
  const rows = await db.sql(`select proname, pronargs from pg_proc
    where proname in ('decide_member', 'set_member_role') order by proname`)
  expect(rows).toEqual([{ proname: 'decide_member', pronargs: 4 }, { proname: 'set_member_role', pronargs: 3 }])
})
