/** A failure with a stable code: one the database raises, or OFFLINE, or UNKNOWN. */
export class AppError extends Error {
  code: string
  constructor(code: string) {
    super(code)
    this.name = 'AppError'
    this.code = code
  }
}

const MESSAGES = new Map(Object.entries({
  NOT_ALLOWED: 'אין לך הרשאה לפעולה הזאת.',
  NOT_ENOUGH_COINS: 'אין מספיק מטבעות.',
  TASK_TAKEN: 'מישהו כבר לקח את המטלה הזאת.',
  PARENT_LOCKED: 'אזור ההורים ננעל. צריך להזין שוב את הקוד.',
  BAD_STATE: 'זה כבר השתנה. רעננו ונסו שוב.',
  BAD_INPUT: 'משהו בפרטים לא תקין. בדקו ונסו שוב.',
  OFFLINE: 'אין חיבור לאינטרנט. נסו שוב.',
  BAD_CODE: 'הקוד לא נכון או שפג תוקפו.',
  TOO_MANY: 'יותר מדי ניסיונות. נסו שוב בעוד שעה.',
  BAD_PIN: 'הקוד הסודי לא נכון.',
  BLOCKED: 'יותר מדי ניסיונות. נסו שוב בעוד 5 דקות.'
}))

export const messageFor = (code: string): string => MESSAGES.get(code) ?? 'משהו השתבש. נסו שוב.'

// How the browsers and supabase-js word a request that never got an answer.
const NO_NETWORK = /failed to fetch|load failed|networkerror|timed? ?out|aborted/i

/** Reads the message and HTTP status of a failed request. */
export function toAppError(message: string, status?: number): AppError {
  if (MESSAGES.has(message)) return new AppError(message)
  return new AppError(status === 0 || NO_NETWORK.test(message) ? 'OFFLINE' : 'UNKNOWN')
}

export const codeOf = (e: unknown): string => (e instanceof AppError ? e.code : 'UNKNOWN')
