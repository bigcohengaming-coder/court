import { expect, test } from 'vitest'
import { createRequests } from '../src/requests'
import type { ActResult } from '../src/types'

const ok: ActResult = { ok: true, value: null }
const lost: ActResult = { ok: false, code: 'OFFLINE' }

function setup() {
  let n = 0
  const requests = createRequests(() => `id${++n}`)
  const sent: string[] = []
  const send = (key: string, seen: () => unknown, result: ActResult | Promise<ActResult>) =>
    requests.send(key, seen, id => { sent.push(id); return Promise.resolve(result) })
  return { requests, sent, send }
}
const before = {}, after = {}

test('trying again in the same dialog repeats the request, and success ends it', async () => {
  const { requests, sent, send } = setup()
  requests.begin('prize', before)
  await send('prize', () => before, lost)
  await send('prize', () => before, ok)
  requests.begin('prize', after)
  await send('prize', () => after, ok)
  expect(sent).toEqual(['id1', 'id1', 'id2'])
})

test('opening the dialog anew repeats the request only while nobody knows how it ended', async () => {
  const { requests, sent, send } = setup()
  requests.begin('prize', before)
  await send('prize', () => before, lost)
  // Nothing new has come from the server since.
  requests.begin('prize', before)
  await send('prize', () => before, lost)
  // Now the screen shows whether it was bought, so this is another wish.
  requests.begin('prize', after)
  await send('prize', () => after, ok)
  expect(sent).toEqual(['id1', 'id1', 'id2'])
})

test('a failure followed at once by the news of how it ended is settled', async () => {
  const { requests, sent, send } = setup()
  requests.begin('prize', before)
  await send('prize', () => after, { ok: false, code: 'OFFLINE', seen: true })
  // The dialog may still be open, and there it is the same wish.
  await send('prize', () => after, { ok: false, code: 'OFFLINE', seen: true })
  requests.begin('prize', after)
  await send('prize', () => after, ok)
  expect(sent).toEqual(['id1', 'id1', 'id2'])
})

test('a request still on its way is repeated, whatever arrives meanwhile', async () => {
  const { requests, sent, send } = setup()
  let answer!: (r: ActResult) => void
  requests.begin('prize', before)
  const first = send('prize', () => after, new Promise(r => { answer = r }))
  requests.begin('prize', after)
  await send('prize', () => after, { ok: false, code: 'BUSY' })
  requests.begin('prize', {})
  await send('prize', () => after, { ok: false, code: 'BUSY' })
  answer(ok)
  await first
  requests.begin('prize', after)
  await send('prize', () => after, ok)
  expect(sent).toEqual(['id1', 'id1', 'id1', 'id2'])
})

test('each thing asked for has a request of its own', async () => {
  const { requests, sent, send } = setup()
  requests.begin('a', before)
  requests.begin('b', before)
  await send('a', () => before, ok)
  await send('b', () => before, ok)
  expect(sent).toEqual(['id1', 'id2'])
})
