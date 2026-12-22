// One id for each thing asked for once. The server carries out an id once, however many times it
// arrives, so tapping again after a lost answer cannot buy twice.
import { useRef } from 'preact/hooks'
import type { ActResult } from './types'

type Request = {
  id: string
  /** How many sendings are still on their way. */
  flying: number
  /** The state that was showing when a sending failed, if it was not loaded since: until another
   * arrives, nobody knows how it ended. */
  unsure?: unknown
}

export function createRequests(newId: () => string = () => crypto.randomUUID()) {
  const requests = new Map<string, Request>()
  const make = (key: string) => {
    const r: Request = { id: newId(), flying: 0 }
    requests.set(key, r)
    return r
  }
  return {
    /** A new wish, as when a dialog opens, unless it may be the last one over again. */
    begin(key: string, state: unknown) {
      const r = requests.get(key)
      if (!r || (!r.flying && (r.unsure === undefined || r.unsure !== state))) make(key)
    },
    /** Sends the wish, again and again if need be, until it succeeds. */
    async send(key: string, state: () => unknown, call: (id: string) => Promise<ActResult>) {
      const r = requests.get(key) ?? make(key)
      r.flying++
      try {
        const result = await call(r.id)
        if (result.ok) requests.delete(key)
        else r.unsure = result.seen ? undefined : state()
        return result
      } finally {
        r.flying--
      }
    }
  }
}

/** The same, for a screen: `state` is what the screen shows. */
export function useRequests(state: unknown) {
  const showing = useRef(state)
  showing.current = state
  const requests = useRef<ReturnType<typeof createRequests>>(null)
  requests.current ??= createRequests()
  return {
    begin: (key: string) => requests.current!.begin(key, showing.current),
    send: (key: string, call: (id: string) => Promise<ActResult>) => requests.current!.send(key, () => showing.current, call)
  }
}
