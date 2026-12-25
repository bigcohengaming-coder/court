// The way to Google and back, whichever server the app talks to (src/api.ts). The page is left for
// Google's, and opened anew with ?code=..., or with ?error=... if nothing came of it.
import { AppError, toAppError } from './errors'

export type GoogleReturn = 'ok' | 'cancelled' | 'failed'

const TRIP = 'hc.google'

type Trip = {
  /** Names the secret that this trip's code works with: each tab may be on one of its own. */
  flow: string
  /** Who was signed in on the phone when it began. */
  user: string | null
  /** The address that was left, which may have a join code in it. */
  from: string
  /** The screen that was left (src/screens/Welcome.tsx). */
  view?: string
}

/** Kept with the tab, and on the phone in case it is another window that comes back. */
export function noteTrip(flow: string, user: string | null) {
  const trip = JSON.stringify({ flow, user, from: location.pathname + location.search, view: history.state?.view } satisfies Trip)
  localStorage.setItem(TRIP, trip)
  try { sessionStorage.setItem(TRIP, trip) } catch { /* then the phone's will do */ }
}

/** The trip that ends here, which can end only once. */
function takeTrip(): Trip | null {
  try {
    const own = sessionStorage.getItem(TRIP), last = localStorage.getItem(TRIP)
    sessionStorage.removeItem(TRIP)
    if (!own || own === last) localStorage.removeItem(TRIP)
    return JSON.parse(own ?? last ?? 'null')
  } catch {
    return null
  }
}

export type Arrival = { trip: Trip } & ({ code: string } | { code: null; outcome: GoogleReturn })

/** What this page was opened with, if from Google. The address is cleaned, so that neither a reload
 * nor the back button brings it here again. A link that nobody here asked for is only cleaned: the
 * codes by email come without one. */
export function readArrival(): Arrival | null {
  const query = new URLSearchParams(location.search), hash = new URLSearchParams(location.hash.slice(1))
  const said = (name: string) => query.get(name) ?? hash.get(name)
  const code = query.get('code'), error = said('error') ?? said('error_code')
  // A session in the address is never the app's doing: it asks for a code.
  if (!code && !error && !hash.has('access_token')) return null
  const trip = code || error ? takeTrip() : null
  if (!trip) {
    for (const name of ['code', 'error', 'error_code', 'error_description']) query.delete(name)
    history.replaceState(history.state, '', location.pathname + (query.size ? `?${query}` : ''))
    return null
  }
  history.replaceState(trip.view ? { view: trip.view, returned: true } : history.state, '', trip.from)
  if (code) return { trip, code }
  // Supabase says access_denied of its own refusals too, but then with a code of its own.
  return { trip, code: null, outcome: said('error') === 'access_denied' && !said('error_code') ? 'cancelled' : 'failed' }
}

/** Throws if the way to Google leads nowhere now. The page that would say so is not the app's, and
 * an installed app has no button to leave it with. */
export async function checkGoogle(base: string, headers: Record<string, string>, timeout: number) {
  const answer = await fetch(`${base}/auth/v1/settings`, { headers, signal: AbortSignal.timeout(timeout) })
    .catch(() => { throw new AppError('OFFLINE') })
  if (!answer.ok) throw toAppError('', answer.status)
  const { external } = await answer.json()
  if (!external?.google) throw new AppError('GOOGLE_OFF')
}
