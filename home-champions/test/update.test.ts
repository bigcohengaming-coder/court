import { expect, test, vi } from 'vitest'
import { keepUpToDate } from '../src/update'

function setup(controller: object | null) {
  const update = vi.fn(async () => {})
  const worker = Object.assign(new EventTarget(), { controller, getRegistration: async () => ({ update }) })
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible', busy: false,
    querySelector: (what: string) => (page.busy && /dialog\[open\].*\[data-open\]/.test(what) ? {} : null) })
  const reload = vi.fn()
  keepUpToDate(worker as any, page as any, reload)
  return {
    page, reload, update,
    newWorker() { worker.controller = {}; worker.dispatchEvent(new Event('controllerchange')) },
    show(visibilityState: string) { page.visibilityState = visibilityState; page.dispatchEvent(new Event('visibilitychange')) }
  }
}

test('a new version is loaded when the app comes back, not before', () => {
  const app = setup({})
  app.show('hidden')
  app.show('visible')
  expect(app.reload).not.toHaveBeenCalled()
  app.newWorker()
  app.show('hidden')
  expect(app.reload).not.toHaveBeenCalled()
  app.show('visible')
  expect(app.reload).toHaveBeenCalledTimes(1)
})

test('never while a form, a dialog or the camera is open, but the next time', () => {
  const app = setup({})
  app.newWorker()
  app.page.busy = true
  app.show('visible')
  expect(app.reload).not.toHaveBeenCalled()
  app.page.busy = false
  app.show('visible')
  expect(app.reload).toHaveBeenCalledTimes(1)
})

test('the first worker of a first visit is not a new version, the second is', () => {
  const app = setup(null)
  app.newWorker()
  app.show('visible')
  expect(app.reload).not.toHaveBeenCalled()
  app.newWorker()
  app.show('visible')
  expect(app.reload).toHaveBeenCalledTimes(1)
})

test('coming back looks for a new version', async () => {
  const app = setup({})
  app.show('hidden')
  app.show('visible')
  await vi.waitFor(() => expect(app.update).toHaveBeenCalledTimes(1))
})
