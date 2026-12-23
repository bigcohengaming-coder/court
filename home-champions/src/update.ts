// A phone keeps the app open for days, so a new version is looked for, and loaded, whenever the
// app comes back to the foreground. Not over something the person is in the middle of.

/** Starts watching. `controller` is null in the first visit, whose worker is no update. */
export function keepUpToDate(worker: ServiceWorkerContainer, page: Document, reload: () => void) {
  let running = worker.controller
  let changed = false
  worker.addEventListener('controllerchange', () => {
    if (running) changed = true
    running = worker.controller
  })
  page.addEventListener('visibilitychange', () => {
    if (page.visibilityState !== 'visible') return
    // A hidden form counts too: what was typed in it is kept for when it shows again. data-typed
    // marks a screen with no form that holds what was typed in an earlier one.
    if (changed && !page.querySelector('form, dialog[open], [data-typed]')) return reload()
    // Browsers look by themselves only when a page is loaded.
    void worker.getRegistration().then(r => r?.update()).catch(() => { /* no connection: next time */ })
  })
}
