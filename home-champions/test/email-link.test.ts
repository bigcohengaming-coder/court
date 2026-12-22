import { expect, test } from 'vitest'
import { readEmailLink } from '../src/email-link'

test.each([
  ['#access_token=a&expires_in=3600&refresh_token=b&token_type=bearer&type=signup', 'confirmed'],
  ['#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired&sb=', 'expired'],
  ['#error=server_error&error_code=unexpected_failure&error_description=x', 'failed'],
  ['', null], ['#', null], ['#section', null]
])('%j reads as %j', (hash, expected) => {
  expect(readEmailLink(hash)).toBe(expected)
})
