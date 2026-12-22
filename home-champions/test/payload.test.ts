import { expect, test } from 'vitest'
import { toPayload } from '../supabase/functions/send-push/payload'

const url = (kind: string, role: string) => toPayload({ kind, role, title: 'כותרת', body: 'תוכן' }).url

test('a payload keeps the title and body', () => {
  expect(toPayload({ kind: 'assigned', role: 'child', title: 'כותרת', body: 'תוכן' }))
    .toEqual({ title: 'כותרת', body: 'תוכן', url: '/?tab=board' })
})

test('each notification opens the right tab', () => {
  expect(url('approval', 'parent')).toBe('/?tab=parents')
  expect(url('approval', 'child')).toBe('/?tab=prizes')
  expect(url('titles', 'child')).toBe('/?tab=champions')
  expect(url('titles', 'parent')).toBe('/?tab=champions')
  for (const kind of ['reminder', 'good_news', 'rejected', 'assigned']) expect(url(kind, 'parent')).toBe('/?tab=board')
})

test('a payload is tagged with its notification, so that sending it again replaces it', () => {
  expect(toPayload({ id: 'n1', kind: 'assigned', role: 'child', title: 'כ', body: 'ת' }).tag).toBe('n1')
})
