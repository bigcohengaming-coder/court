// Keeps one tap from becoming two answers when a list moves under the finger.
import type { RefObject } from 'preact'
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'
import type { Act } from './types'

/** How long a thing that has just moved or appeared takes no taps. */
export const SETTLE = 600

/**
 * For a list of things that are answered with a tap. `shape` must change whenever its buttons may
 * have moved. While an answer from the list is on its way, and for a moment after the shape changes,
 * taps on whatever is inside the element that gets `props` do nothing, but for a <summary>. Nothing looks different:
 * it is only marked aria-disabled for that moment.
 * `replaces`: the list appears in place of something that was tapped, so it starts out guarded too.
 */
export function useListGuard(shape: string, act: Act, { replaces = false } = {}) {
  const box = useRef<HTMLDivElement>(null)
  const s = useRef({ shape, until: replaces ? performance.now() + SETTLE : 0, flying: 0, timer: undefined as ReturnType<typeof setTimeout> | undefined }).current
  // While rendering, so that no tap can come between the new list and its guard.
  if (s.shape !== shape) {
    s.shape = shape
    s.until = performance.now() + SETTLE
  }
  const busy = () => s.flying > 0 || performance.now() < s.until

  const mark = () => {
    clearTimeout(s.timer)
    if (busy()) box.current?.setAttribute('aria-disabled', 'true')
    else box.current?.removeAttribute('aria-disabled')
    const left = s.until - performance.now()
    if (left > 0) s.timer = setTimeout(mark, left + 1)
  }
  useLayoutEffect(mark, [shape])
  useEffect(() => () => clearTimeout(s.timer), [])

  const guarded: Act = async (name, args, opts) => {
    s.flying++
    mark()
    try {
      return await act(name, args, opts)
    } finally {
      s.flying--
      mark()
    }
  }

  return {
    act: guarded,
    props: {
      ref: box as RefObject<HTMLDivElement>,
      // Capturing, so that the button never hears of it.
      onClickCapture(e: Event) {
        // Opening a line to see what is in it answers nothing.
        if (!busy() || (e.target as Element).closest('summary')) return
        e.preventDefault()
        e.stopPropagation()
      }
    }
  }
}
