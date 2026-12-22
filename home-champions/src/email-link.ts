// The link in the confirmation email opens this site, perhaps in a browser rather than the
// installed app, with the answer in the address. The address is read once, here, and cleaned.
// The tokens in it are not used: the parent goes back to where they were and signs in there.

export type EmailLink = 'confirmed' | 'expired' | 'failed'

export function readEmailLink(hash: string): EmailLink | null {
  const p = new URLSearchParams(hash.slice(1))
  if (p.has('error') || p.has('error_code')) return p.get('error_code') === 'otp_expired' ? 'expired' : 'failed'
  return p.has('access_token') ? 'confirmed' : null
}

/** What this page was opened with, if by such a link. */
export const emailLink = typeof location === 'undefined' ? null : readEmailLink(location.hash)

if (emailLink) history.replaceState(history.state, '', location.pathname + location.search)
