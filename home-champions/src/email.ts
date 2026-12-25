// Signing up and in with a code by email, whichever server the app talks to (src/api.ts).
import { AppError } from './errors'

/** As typed or pasted, which may bring along marks that nobody sees. */
const visible = (text: string) => text.replace(/\p{Cf}/gu, '')

/** The address as Supabase keeps it, or null if it is not one. */
export function cleanEmail(typed: string): string | null {
  const email = visible(typed).trim().toLowerCase()
  return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email) ? email : null
}

/** The digits of a code, or null if it cannot be one. How many there are is set in Supabase. */
export function cleanCode(typed: string): string | null {
  const code = visible(typed).replace(/\s/g, '')
  return /^\d{6,10}$/.test(code) ? code : null
}

// ------------------------------------------------------------------------- refusals

/** What Supabase Auth's codes come down to. */
const SENDING = new Map(Object.entries({
  over_email_send_rate_limit: 'TOO_MANY', over_request_rate_limit: 'TOO_MANY',
  email_address_invalid: 'BAD_EMAIL', validation_failed: 'BAD_EMAIL',
  // Supabase's own mail server, in place of the family's, writes only to the project's team.
  email_address_not_authorized: 'MAIL_DOWN', unexpected_failure: 'MAIL_DOWN'
}))
const ENTERING = new Map(Object.entries({
  otp_expired: 'BAD_CODE', validation_failed: 'BAD_CODE', over_request_rate_limit: 'TOO_MANY'
}))
const worded = (codes: Map<string, string>) => (e: unknown): never => {
  const code = e instanceof AppError && codes.get(e.code)
  throw code ? new AppError(code) : e
}
/** For a `catch` around the call that sends a code, and the one that takes it. */
export const notSent = worded(SENDING), notEntered = worded(ENTERING)

// ------------------------------------------------------------------------- the account

export type User = { id: string; email?: string; email_confirmed_at?: string }
export type EmailAccount = {
  /** The user's. */
  id: string
  email: string
}

/** Only for what the screens show: the server checks for itself whose email is confirmed. */
export function accountOf(user: User | null | undefined): EmailAccount | null {
  if (!user?.email || !user.email_confirmed_at || user.email.endsWith('@user.invalid')) return null
  return { id: user.id, email: user.email }
}

// ------------------------------------------------------------------------- the code that is waited for

export type PendingCode = {
  email: string
  /** When it was asked for, by this phone's clock. */
  sentAt: number
  /** The screen it was asked for on (src/screens/Welcome.tsx). */
  view: 'new' | 'mail'
  /** The join code in the address, which a closed app forgets. */
  join: string
}

const PENDING = 'hc.code'
const HOUR = 3_600_000

/** Kept on the phone, which may close the app while the person reads the mail. */
export function noteCode(asked: Omit<PendingCode, 'sentAt'>): PendingCode {
  const pending = { ...asked, sentAt: Date.now() }
  try { localStorage.setItem(PENDING, JSON.stringify(pending)) } catch { /* then until the app is closed */ }
  return pending
}

export function pendingCode(): PendingCode | null {
  try {
    const pending: PendingCode | null = JSON.parse(localStorage.getItem(PENDING) ?? 'null')
    const age = Date.now() - pending!.sentAt
    if (pending!.email && age >= 0 && age < HOUR) return pending
  } catch { /* nothing there, or not to be read */ }
  // An address is not left on the phone for nothing.
  forgetCode()
  return null
}

export function forgetCode() {
  try { localStorage.removeItem(PENDING) } catch { /* nothing was kept */ }
}

// ------------------------------------------------------------------------- links

/** The app sends codes and never links. What an old link brought, a session even, is dropped from
 * the address, and so is what a trip to Google left on the phone, from when there were any. */
export function cleanAddress() {
  try { localStorage.removeItem('hc.google') } catch { /* nothing was kept */ }
  const query = new URLSearchParams(location.search)
  const brought = ['code', 'error', 'error_code', 'error_description'].filter(name => query.has(name))
  if (!brought.length && !/[#&](access_token|error)=/.test(location.hash)) return
  brought.forEach(name => query.delete(name))
  history.replaceState(history.state, '', location.pathname + (query.size ? `?${query}` : ''))
}
