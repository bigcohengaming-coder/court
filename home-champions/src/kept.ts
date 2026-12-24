// Small things that this phone remembers by itself. Storage may be full or blocked: they then last
// until the app is closed.
const instead = new Map<string, string>()

/** Whatever was kept under that name, or null. It may be from another version: check it. */
export function recall(name: string): unknown {
  try {
    return JSON.parse(instead.get(name) ?? localStorage.getItem(name) ?? 'null')
  } catch {
    return null
  }
}

export function keep(name: string, value: unknown) {
  const text = JSON.stringify(value)
  try {
    localStorage.setItem(name, text)
    instead.delete(name)
  } catch {
    instead.set(name, text)
    // An old record would be believed the next time.
    try { localStorage.removeItem(name) } catch { /* then there is none to read either */ }
  }
}
