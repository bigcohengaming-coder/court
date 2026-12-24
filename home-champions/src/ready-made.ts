// Chores and prizes to pick from, so that nobody has to type them. The values are meant for each
// other: see test/ready-made.test.ts for how long a prize takes.
import type { Chore, Prize } from './types'

/** Those that kindColor (progress.ts) knows, in the order of the lists. */
export const KINDS = ['מטבח', 'ניקיון', 'סדר', 'כביסה', 'חיות', 'גינה', 'קניות']

/** `start`: ticked already for a home that has none. The price for a parent to do it is left to the
 * server, which doubles the value. */
export type ReadyChore = Omit<Chore, 'id' | 'buyoutPrice'> & { start: boolean }
export type ReadyPrize = Omit<Prize, 'id'> & { start: boolean }

export const DAYS = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש']
export const DAY_NAMES = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת']

export const whenOf = ({ recurrence, weekdays }: Pick<Chore, 'recurrence' | 'weekdays'>) =>
  recurrence === 'once' ? 'חד-פעמית'
    : recurrence === 'daily' ? 'כל יום'
      : weekdays.length === 1 ? `ביום ${DAY_NAMES[weekdays[0]]}`
        : `בימים ${weekdays.map(d => DAYS[d]).join(', ')}`

const START = true
const DAILY: number[] = []

/** Values by effort: 3 for two minutes, 5 or 6 for ten, 8 to 10 for a quarter of an hour, more for
 * what nobody likes. */
const chore = (kind: number, icon: string, name: string, personalValue: number, groupValue: number, weekdays = DAILY, start = false): ReadyChore =>
  ({ name, icon, category: KINDS[kind], personalValue, groupValue, recurrence: weekdays.length ? 'weekdays' : 'daily', weekdays, start })

export const READY_CHORES = [
  chore(0, '🍽️', 'פינוי מדיח', 6, 3, DAILY, START),
  chore(0, '🥄', 'עריכת שולחן', 3, 2, DAILY, START),
  chore(0, '🧽', 'ניקוי השולחן אחרי האוכל', 4, 2, DAILY, START),
  chore(0, '🥣', 'שטיפת כלים', 8, 4),
  chore(0, '🥗', 'הכנת סלט לארוחת ערב', 8, 4, [0, 2, 4]),
  chore(0, '🥪', 'הכנת כריכים לבית הספר', 8, 4, [0, 1, 2, 3, 4]),
  chore(1, '🗑️', 'הוצאת זבל', 5, 3, DAILY, START),
  chore(1, '🧹', 'טאטוא או שאיבת אבק', 12, 6, [1, 4], START),
  chore(1, '💦', 'שטיפת רצפה', 15, 8, [5], START),
  chore(1, '🚿', 'ניקוי הכיור והמראה באמבטיה', 8, 4, [2]),
  chore(1, '🚽', 'ניקוי שירותים', 12, 6, [4]),
  chore(2, '🛋️', 'סידור הסלון', 6, 3, DAILY, START),
  chore(2, '🛏️', 'סידור המיטות', 4, 2),
  chore(2, '👟', 'סידור הנעליים בכניסה', 3, 2),
  chore(2, '🧸', 'סידור חדר הילדים', 10, 5, [2, 5]),
  chore(2, '📚', 'סידור שולחן הכתיבה', 6, 3, [4]),
  chore(3, '🧺', 'קיפול כביסה', 10, 5, [0, 2, 4], START),
  chore(3, '👕', 'תליית כביסה', 8, 4, [0, 2, 4]),
  chore(3, '🧦', 'חלוקת הכביסה לארונות', 6, 3, [1, 3, 5]),
  chore(4, '🐾', 'האכלת חיית המחמד', 4, 2),
  chore(4, '🐶', 'טיול עם הכלב', 8, 4),
  chore(4, '🐱', 'ניקוי ארגז החול של החתול', 8, 4, [0, 2, 4]),
  chore(5, '🌱', 'השקיית עציצים', 5, 3, [1, 4], START),
  chore(5, '🍂', 'טאטוא המרפסת או החצר', 8, 4, [5]),
  chore(5, '🌿', 'ניכוש עשבים', 12, 6, [5]),
  chore(6, '🛒', 'קניות במכולת', 10, 5, [3]),
  chore(6, '🛍️', 'סידור הקניות במקום', 6, 3, [4]),
  chore(6, '♻️', 'לקחת בקבוקים למיחזור', 8, 4, [5])
]

const prize = (kind: Prize['kind'], icon: string, name: string, price: number, start = false): ReadyPrize =>
  ({ name, icon, kind, price, start })

/** What costs a parent money is about 5 coins for a shekel, so that nobody buys the cheaper way
 * round. Those that cost nothing go by how special they are. Family prizes are in the pot's gems. */
export const READY_PRIZES = [
  prize('personal', '🍫', 'חטיף לבחירה', 25, START),
  prize('personal', '🎮', 'עוד חצי שעה מסך', 30, START),
  prize('personal', '🍝', 'לבחור מה אוכלים בערב', 30, START),
  prize('personal', '🌙', 'לישון מאוחר בסוף השבוע', 40, START),
  prize('personal', '🏕️', 'לארח חברים ללילה', 80),
  prize('personal', '🍦', 'גלידה גולדה', 90),
  prize('personal', '🍨', 'יוגורט', 100),
  prize('personal', '💵', '20 שקלים לבזבוז', 100),
  prize('personal', '🚲', 'זמן מיוחד עם הורה אחד', 100),
  prize('personal', '🥤', 'משקה ריבר', 130),
  prize('personal', '📖', 'ספר או משחק חדש', 300),
  prize('family', '🎲', 'משחק קופסה', 40, START),
  prize('family', '🥞', 'פנקייקים בבוקר', 60),
  prize('family', '🎬', 'ערב סרט', 80, START),
  prize('family', '🧺', 'פיקניק', 100),
  prize('family', '🍕', 'ערב פיצה', 150, START),
  prize('family', '🍣', 'ערב סושי', 180),
  prize('family', '🎳', 'באולינג', 250),
  prize('family', '🏊', 'יום בבריכה או בים', 250),
  prize('family', '🎡', 'יום כיף בלונה פארק', 500)
]
