// The notification half of public/sw.js, run with a stand-in for the worker's globals.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest'

const ORIGIN = 'https://app.example'

function worker(windows: object[] = []) {
  const on: Record<string, (e: any) => void> = {}
  const self = {
    addEventListener: (type: string, f: (e: any) => void) => { on[type] = f },
    registration: { showNotification: vi.fn(async () => {}) },
    clients: { matchAll: vi.fn(async () => windows), openWindow: vi.fn(async () => {}) }
  }
  runInNewContext(readFileSync(join(import.meta.dirname, '../public/sw.js'), 'utf8'),
    { self, location: new URL(ORIGIN + '/sw.js'), URL })
  async function fire(type: string, event: object) {
    let done: Promise<unknown> | undefined
    on[type]({ ...event, waitUntil: (p: Promise<unknown>) => { done = p } })
    expect(done).toBeDefined()
    await done
  }
  return {
    self,
    push: (data: unknown) => fire('push', {
      data: data === null ? null : { json: () => typeof data === 'string' ? JSON.parse(data) : data }
    }),
    async click(url: unknown) {
      const notification = { data: { url }, close: vi.fn() }
      await fire('notificationclick', { notification })
      expect(notification.close).toHaveBeenCalled()
    }
  }
}

const shown = (w: ReturnType<typeof worker>) => (w.self.registration.showNotification.mock.calls as any[])[0]

test('a push shows a Hebrew notification that remembers where it leads', async () => {
  const w = worker()
  await w.push({ title: 'כותרת', body: 'תוכן', url: '/?tab=prizes', tag: 'n1' })
  expect(shown(w)).toEqual(['כותרת', {
    body: 'תוכן', dir: 'rtl', lang: 'he', icon: '/icons/icon-192.png', tag: 'n1', data: { url: '/?tab=prizes' }
  }])
})

test.each([null, 'not json', 'null', {}])('a push with the data %j still shows something', async data => {
  const w = worker()
  await w.push(data)
  expect(shown(w)[0]).toBe('אלופי הבית')
  expect(shown(w)[1].data).toEqual({ url: '/' })
})

const open = () => ({ url: ORIGIN + '/', focus: vi.fn(async function (this: unknown) { return this }), postMessage: vi.fn() })

test('a tap brings an open window forward and moves it to the tab', async () => {
  const window = open()
  const w = worker([window])
  await w.click('/?tab=champions')
  expect(window.focus).toHaveBeenCalled()
  expect(window.postMessage).toHaveBeenCalledWith({ type: 'open', url: '/?tab=champions' })
  expect(w.self.clients.openWindow).not.toHaveBeenCalled()
})

test('with no window, or one that cannot be focused, a tap opens one', async () => {
  const none = worker()
  await none.click('/?tab=parents')
  expect(none.self.clients.openWindow).toHaveBeenCalledWith('/?tab=parents')
  const stuck = worker([{ ...open(), focus: vi.fn(async () => { throw new Error('no') }) }])
  await stuck.click('/?tab=parents')
  expect(stuck.self.clients.openWindow).toHaveBeenCalledWith('/?tab=parents')
})

test.each(['https://evil.example/x', '//evil.example/x', '/\\evil.example', 'javascript:alert(1)', ORIGIN + '/x', 'prizes', undefined, 5])(
  'a tap never leads to %j', async url => {
    const w = worker()
    await w.click(url)
    expect(w.self.clients.openWindow).toHaveBeenCalledWith('/')
  })
