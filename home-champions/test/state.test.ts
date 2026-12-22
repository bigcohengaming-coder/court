import { describe, expect, it } from 'vitest'
import { AppError, messageFor } from '../src/errors'
import { createStore } from '../src/state'
import type { State } from '../src/types'

function deferred<T = unknown>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}

const pending: State = { me: { status: 'pending' } }
const rejected: State = { me: { status: 'rejected' } }

/** A store whose calls and loads stay open until the test answers them. */
function setup(cached: State | null = null) {
  const calls: (ReturnType<typeof deferred> & { name: string })[] = []
  const loads: ReturnType<typeof deferred<State>>[] = []
  const saved: State[] = []
  const store = createStore({
    call: (name: string) => { const d = { name, ...deferred() }; calls.push(d); return d.promise },
    load: () => { const d = deferred<State>(); loads.push(d); return d.promise },
    cache: { load: () => cached, save: s => { saved.push(s) } }
  })
  return { store, calls, loads, saved }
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
    expect(await result).toEqual({ ok: false, code: 'TASK_TAKEN' })
    expect(store.get().state).toEqual(pending)
  })

  it('treats {ok:false, reason} as a failure', async () => {
    const { store, calls, loads } = setup()
    const result = store.act('parent_unlock', { p_pin: '0000' })
    calls[0].resolve({ ok: false, reason: 'BAD_PIN' })
    await tick()
    loads[0].resolve(pending)
    expect(await result).toEqual({ ok: false, code: 'BAD_PIN' })
    expect(store.get().toast?.text).toBe(messageFor('BAD_PIN'))
  })

  it('frees the call again after a failure', async () => {
    const { store, calls, loads } = setup()
    const first = store.act('claim_task')
    calls[0].reject(new AppError('OFFLINE'))
    await tick()
    loads[0].reject(new AppError('OFFLINE'))
    await first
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
