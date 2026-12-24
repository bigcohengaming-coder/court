import { describe, expect, it } from 'vitest'
import { AppError, messageFor } from '../src/errors'
import { createStore, followUser } from '../src/state'
import type { State } from '../src/types'

function deferred<T = unknown>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}

const pending: State = { me: { status: 'pending' } }
const rejected: State = { me: { status: 'rejected' } }

/** A store whose calls and loads stay open until the test answers them. */
function setup(cached: State | null = null, { user = 'A' as string | null, taggedFor = 'A' } = {}) {
  const calls: (ReturnType<typeof deferred> & { name: string })[] = []
  const loads: ReturnType<typeof deferred<State>>[] = []
  const saved: State[] = []
  let entry = cached && { user: taggedFor, state: cached }
  const store = createStore({
    call: (name: string) => { const d = { name, ...deferred() }; calls.push(d); return d.promise },
    load: () => { const d = deferred<State>(); loads.push(d); return d.promise },
    user: () => user,
    cache: {
      load: () => entry,
      save: e => { entry = e; saved.push(e.state) },
      clear: () => { entry = null }
    }
  })
  return { store, calls, loads, saved, cache: () => entry }
}
const tick = () => new Promise(r => setTimeout(r))

describe('act', () => {
  it('ignores a second identical call while the first is running', async () => {
    const { store, calls, loads } = setup()
    const first = store.act('claim_task', { p_task_id: 'a' })
    expect(await store.act('claim_task', { p_task_id: 'a' })).toEqual({ ok: false, code: 'BUSY' })
    expect(calls).toHaveLength(1)
    expect(store.get().toast).toBeNull()

    calls[0].resolve(null)
    await tick()
    // Still running until the new state is in.
    expect(await store.act('claim_task', { p_task_id: 'a' })).toEqual({ ok: false, code: 'BUSY' })
    loads[0].resolve(pending)
    expect(await first).toEqual({ ok: true, value: null })

    void store.act('claim_task', { p_task_id: 'a' })
    expect(calls).toHaveLength(2)
  })

  it('lets different calls run together', () => {
    const { store, calls } = setup()
    void store.act('claim_task', { p_task_id: 'a' })
    void store.act('claim_task', { p_task_id: 'b' })
    void store.act('submit_task', { p_task_id: 'a' })
    expect(calls).toHaveLength(3)
  })

  it('treats the same arguments in another order as identical', () => {
    const { store, calls } = setup()
    void store.act('reject_task', { p_task_id: 'a', p_note: 'x' })
    void store.act('reject_task', { p_note: 'x', p_task_id: 'a' })
    expect(calls).toHaveLength(1)
  })

  it('shows a toast and refreshes when the call fails', async () => {
    const { store, calls, loads } = setup()
    const result = store.act('claim_task', { p_task_id: 'a' })
    calls[0].reject(new AppError('TASK_TAKEN'))
    await tick()
    expect(store.get().toast?.text).toBe(messageFor('TASK_TAKEN'))
    loads[0].resolve(pending)
    expect(await result).toEqual({ ok: false, code: 'TASK_TAKEN', seen: true })
    expect(store.get().state).toEqual(pending)
  })

  it('treats {ok:false, reason} as a failure', async () => {
    const { store, calls, loads } = setup()
    const result = store.act('parent_unlock', { p_pin: '0000' })
    calls[0].resolve({ ok: false, reason: 'BAD_PIN' })
    await tick()
    loads[0].resolve(pending)
    expect(await result).toEqual({ ok: false, code: 'BAD_PIN', seen: true })
    expect(store.get().toast?.text).toBe(messageFor('BAD_PIN'))
  })

  it('frees the call again after a failure', async () => {
    const { store, calls, loads } = setup()
    const first = store.act('claim_task')
    calls[0].reject(new AppError('OFFLINE'))
    await tick()
    loads[0].reject(new AppError('OFFLINE'))
    // The state was not loaded either, so nobody knows what the call did.
    expect(await first).toEqual({ ok: false, code: 'OFFLINE' })
    void store.act('claim_task')
    expect(calls).toHaveLength(2)
  })
})

describe('refresh', () => {
  it('never paints an older state over a newer one', async () => {
    const { store, loads, saved } = setup()
    const old = store.refresh(), recent = store.refresh()
    loads[1].resolve(rejected)
    await recent
    loads[0].resolve(pending)
    await old
    expect(store.get().state).toEqual(rejected)
    expect(saved).toEqual([rejected])
  })

  it('counts what came from the server, not what was cached', async () => {
    const { store, loads } = setup(pending)
    expect(store.get()).toMatchObject({ state: pending, loaded: 0 })
    const failed = store.refresh()
    loads[0].reject(new AppError('OFFLINE'))
    await failed
    expect(store.get().loaded).toBe(0)
    const worked = store.refresh()
    loads[1].resolve(pending)
    await worked
    expect(store.get().loaded).toBe(1)
  })

  it('ignores an older failure after a newer success', async () => {
    const { store, loads } = setup()
    const old = store.refresh(), recent = store.refresh()
    loads[1].resolve(pending)
    await recent
    loads[0].reject(new AppError('OFFLINE'))
    await old
    expect(store.get()).toMatchObject({ stale: false, error: null })
  })

  it('shows the cached state at once and keeps it, marked stale, when offline', async () => {
    const { store, loads } = setup(pending)
    expect(store.get()).toMatchObject({ state: pending, stale: false })
    const r = store.refresh()
    loads[0].reject(new AppError('OFFLINE'))
    await r
    expect(store.get()).toMatchObject({ state: pending, stale: true, error: 'OFFLINE' })
  })
})

describe('a change of user', () => {
  it('drops the previous user\'s state and cache, even if the next load fails', async () => {
    const { store, loads, cache } = setup(pending)
    store.userChanged('B')
    expect(store.get().state).toBeNull()
    expect(cache()).toBeNull()
    loads[0].reject(new AppError('OFFLINE'))
    await tick()
    expect(store.get()).toMatchObject({ state: null, stale: true, error: 'OFFLINE' })
    expect(cache()).toBeNull()
  })

  it('does the same on signing out', () => {
    const { store, cache } = setup(pending)
    store.userChanged(null)
    expect(store.get().state).toBeNull()
    expect(cache()).toBeNull()
  })

  it('ignores an answer to the previous user that arrives after the switch', async () => {
    const { store, loads, cache } = setup()
    const old = store.refresh()
    store.userChanged('B')
    loads[0].resolve(pending)
    await old
    expect(store.get().state).toBeNull()
    expect(cache()).toBeNull()
    loads[1].resolve(rejected)
    await tick()
    expect(store.get().state).toEqual(rejected)
    expect(cache()).toEqual({ user: 'B', state: rejected })
  })

  it('keeps the state on an auth event for the same user', () => {
    const { store, loads, cache } = setup(pending)
    store.userChanged('A')
    expect(store.get().state).toEqual(pending)
    expect(cache()).not.toBeNull()
    expect(loads).toHaveLength(0)
  })

  it.each([['another user', 'B'], ['nobody', null]])('never shows at start a cache left for %s', (_, user) => {
    const { store } = setup(pending, { user })
    expect(store.get().state).toBeNull()
  })

  it('keeps "no home" on screen, which holds nothing of anyone\'s', () => {
    const { store } = setup({ me: null })
    store.userChanged('B')
    expect(store.get().state).toEqual({ me: null })
  })

  it('but not the username of whoever left', () => {
    const { store } = setup({ me: null, username: 'noa' })
    store.userChanged(null)
    expect(store.get().state).toEqual({ me: null })
  })

  it('loads for someone who signs in, without clearing the screen first', async () => {
    const { store, loads } = setup(null, { user: null })
    const first = store.refresh()
    loads[0].resolve({ me: null })
    await first
    store.userChanged('A')
    expect(store.get().state).toEqual({ me: null })
    expect(loads).toHaveLength(2)
  })

  it('sees the sign-out of someone who had signed in before the app began to listen', async () => {
    const { store, loads, cache } = setup(null, { user: null })
    let who: string | null = 'A', tell = () => {}
    followUser(store, {
      storedUserId: () => who,
      onAuthChange: cb => { tell = () => cb(who); return () => {} }
    })
    void store.refresh()
    loads.at(-1)!.resolve(pending)
    await tick()
    expect(store.get().state).toEqual(pending)

    who = null
    tell()
    expect(store.get().state).toBeNull()
    expect(cache()).toBeNull()
  })
})

describe('the parent area countdown', () => {
  const open: State = { me: { status: 'active', parentSecondsLeft: 600 } } as State

  it('is stamped when the state arrives, and the stamp is cached with it', async () => {
    const { store, loads, cache } = setup()
    const before = Date.now()
    void store.refresh()
    loads[0].resolve(open)
    await tick()
    const me = store.get().state!.me as { receivedAt: number }
    expect(me.receivedAt).toBeGreaterThanOrEqual(before)
    expect(me.receivedAt).toBeLessThanOrEqual(Date.now())
    expect(cache()!.state.me).toMatchObject({ receivedAt: me.receivedAt })
  })

  it('keeps the old stamp when a reopened app cannot load', async () => {
    const stamped = { me: { ...open.me, receivedAt: 1000 } } as State
    const { store, loads } = setup(stamped)
    void store.refresh()
    loads[0].reject(new AppError('OFFLINE'))
    await tick()
    expect(store.get().state!.me).toMatchObject({ receivedAt: 1000 })
  })
})
