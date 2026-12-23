import { describe, expect, it } from 'vitest'
import { AppError, messageFor, toAppError } from '../src/errors'

const copy = {
  NOT_ALLOWED: 'אין לך הרשאה לפעולה הזאת.',
  NOT_ENOUGH_COINS: 'אין מספיק מטבעות.',
  TASK_TAKEN: 'המטלה הזאת כבר תפוסה.',
  PARENT_LOCKED: 'אזור ההורים ננעל. צריך להזין שוב את הקוד.',
  BAD_STATE: 'זה כבר השתנה. רעננו ונסו שוב.',
  BAD_INPUT: 'משהו בפרטים לא תקין. בדקו ונסו שוב.',
  OFFLINE: 'אין חיבור לאינטרנט. נסו שוב.',
  BAD_CODE: 'הקוד לא נכון או שפג תוקפו.',
  TOO_MANY: 'יותר מדי ניסיונות. נסו שוב בעוד שעה.',
  BAD_PIN: 'הקוד הסודי לא נכון.',
  SERVER_DOWN: 'השרת מושהה או עמוס. אם זה נמשך, ההורה שפתח את הבית יכול להפעיל אותו מחדש ב-Supabase.',
  BLOCKED: 'יותר מדי ניסיונות. נסו שוב בעוד 5 דקות.',
  USERNAME_TAKEN: 'שם המשתמש הזה כבר תפוס. בחרו שם אחר.',
  BAD_USERNAME: 'שם משתמש הוא 2 עד 20 תווים: אותיות בעברית או באנגלית, ספרות, נקודה, מקף או קו תחתון.',
  invalid_credentials: 'שם המשתמש, האימייל או הסיסמה לא נכונים.'
}

describe('messageFor', () => {
  it.each(Object.entries(copy))('%s has its Hebrew message', (code, text) => {
    expect(messageFor(code)).toBe(text)
  })
  it('falls back to a general message', () => {
    for (const code of ['UNKNOWN', 'whatever', '', 'toString'])
      expect(messageFor(code)).toBe('משהו השתבש. נסו שוב.')
  })
})

describe('sign-in failures', () => {
  it.each(['invalid_credentials', 'user_already_exists', 'email_exists', 'email_address_invalid', 'weak_password',
    'email_not_confirmed', 'over_request_rate_limit', 'over_email_send_rate_limit', 'email_address_not_authorized'])(
    '%s has its own Hebrew message', code => {
      expect(messageFor(code)).not.toBe(messageFor('UNKNOWN'))
      expect(messageFor(code)).toMatch(/[א-ת]/)
    })
})

it('a registered email is sent to the button that the first screen has', () => {
  for (const code of ['user_already_exists', 'email_exists']) expect(messageFor(code)).toContain('״כבר יש לי משתמש״')
})

describe('mail limits', () => {
  it('says to wait about an hour, and which address the built-in mailer can reach', () => {
    expect(messageFor('over_email_send_rate_limit')).toMatch(/מיילים.*שעה/)
    expect(messageFor('email_address_not_authorized')).toContain('Supabase')
  })
})

describe('toAppError', () => {
  it('keeps the codes the database raises', () => {
    expect(toAppError('TASK_TAKEN').code).toBe('TASK_TAKEN')
    expect(toAppError('PARENT_LOCKED', 400)).toBeInstanceOf(AppError)
  })
  it.each(['TypeError: Failed to fetch', 'TypeError: Load failed',
    'TypeError: NetworkError when attempting to fetch resource.', 'TimeoutError: signal timed out'])(
    'reads "%s" as offline', message => expect(toAppError(message).code).toBe('OFFLINE'))
  it('reads a request that got no answer as offline', () => {
    expect(toAppError('', 0).code).toBe('OFFLINE')
  })
  it.each([402, 502, 503, 504, 522, 540, 544])('reads the status %i as a server that is down', status => {
    expect(toAppError('<html>timed out</html>', status).code).toBe('SERVER_DOWN')
  })
  it('hides everything else', () => {
    expect(toAppError('duplicate key value violates unique constraint', 409).code).toBe('UNKNOWN')
  })
})
