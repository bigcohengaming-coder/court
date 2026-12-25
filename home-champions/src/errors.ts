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
  TASK_TAKEN: 'המטלה הזאת כבר תפוסה.',
  PARENT_LOCKED: 'אזור ההורים ננעל. צריך להזין שוב את הקוד.',
  BAD_STATE: 'זה כבר השתנה. רעננו ונסו שוב.',
  BAD_INPUT: 'משהו בפרטים לא תקין. בדקו ונסו שוב.',
  OFFLINE: 'אין חיבור לאינטרנט. נסו שוב.',
  SERVER_DOWN: 'השרת מושהה או עמוס. אם זה נמשך, ההורה שפתח את הבית יכול להפעיל אותו מחדש ב-Supabase.',
  BAD_CODE: 'הקוד לא נכון או שפג תוקפו.',
  TOO_MANY: 'יותר מדי ניסיונות. נסו שוב בעוד שעה.',
  BAD_PIN: 'הקוד הסודי לא נכון.',
  BLOCKED: 'יותר מדי ניסיונות. נסו שוב בעוד 5 דקות.',
  USERNAME_TAKEN: 'שם המשתמש הזה כבר תפוס. בחרו שם אחר.',
  BAD_USERNAME: 'שם משתמש הוא 2 עד 20 תווים: אותיות בעברית או באנגלית, ספרות, נקודה, מקף או קו תחתון.',
  BAD_EMAIL: 'כתובת המייל לא תקינה. בדקו ונסו שוב.',
  MAIL_DOWN: 'השרת לא הצליח לשלוח את המייל. נסו שוב בעוד כמה דקות. אם זה נמשך, מי שהקים את האפליקציה יכול לבדוק את הגדרות המייל ב-Supabase.',
  GOOGLE_OFF: 'הכניסה עם Google לא הופעלה בשרת. אפשר לקבל קוד למייל במקום.',
  PHOTO_NEEDED: 'למטלה הזאת צריך לצרף תמונה. אם אין כפתור צילום, צאו מהאפליקציה וחזרו אליה.',
  // Of the phone itself (src/photo.ts).
  BAD_PHOTO: 'לא הצלחנו לקרוא את התמונה. נסו לצלם שוב.',
  // Sign-in failures, under Supabase's own codes.
  invalid_credentials: 'שם המשתמש או הסיסמה לא נכונים.',
  weak_password: 'הסיסמה חלשה מדי. כדאי סיסמה ארוכה יותר, שקשה לנחש.',
  over_request_rate_limit: 'יותר מדי ניסיונות. נסו שוב בעוד כמה דקות.'
}))

export const messageFor = (code: string): string => MESSAGES.get(code) ?? 'משהו השתבש. נסו שוב.'

// How the browsers and supabase-js word a request that never got an answer.
const NO_NETWORK = /failed to fetch|load failed|networkerror|timed? ?out|aborted/i

/** What a free Supabase project answers while it is paused (540) or over its quota (402). */
export const isPaused = (status: number) => status === 540 || status === 402

// Those, and what the gateways in front of the server say when it does not answer them.
const isDown = (status: number) => isPaused(status) || (status >= 502 && status <= 504) || (status >= 520 && status <= 544)

/** Reads the message and HTTP status of a failed request. */
export function toAppError(message: string, status?: number): AppError {
  if (MESSAGES.has(message)) return new AppError(message)
  if (status !== undefined && isDown(status)) return new AppError('SERVER_DOWN')
  return new AppError(status === 0 || NO_NETWORK.test(message) ? 'OFFLINE' : 'UNKNOWN')
}

export const codeOf = (e: unknown): string => (e instanceof AppError ? e.code : 'UNKNOWN')
